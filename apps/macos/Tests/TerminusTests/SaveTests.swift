import Foundation
import Testing

@testable import Terminus

private enum Loss { case reply, request, read, half, halfAndMissing }

private actor Account {
    var profile: [String: Any] = ["walkPace": "normal", "homeWalkMin": 5, "fullBusMargin": false]
    var version = 1
    var puts: [String?] = []
    var gets = 0
    var refuse: Set<Int> = []
    var losing: Loss?
    var saveFails: (error: any Error & Sendable, kept: Bool, from: Int)?
    var readFails: (any Error & Sendable)?
    private var reads: [CheckedContinuation<Void, Never>] = []
    private var holdingReads = false
    private var held: [CheckedContinuation<Void, Never>] = []
    private var holding = false

    init(refusing: Set<Int> = [], holding: Bool = false) {
        refuse = refusing
        self.holding = holding
    }

    func read() async throws -> (Data, String?) {
        gets += 1
        if holdingReads { await withCheckedContinuation { reads.append($0) } }
        if let readFails { throw readFails }
        if losing == .read, !puts.isEmpty { throw URLError(.timedOut) }
        return (try JSONSerialization.data(withJSONObject: profile), "\"\(version)\"")
    }

    func save(_ body: Data, _ tag: String?) async throws -> (Data, String?) {
        puts.append(tag)
        let n = puts.count
        if holding { await withCheckedContinuation { held.append($0) } }
        try? await Task.sleep(for: .milliseconds(20))
        if refuse.contains(n) { throw ApiError(status: 500, message: "Broken.") }
        guard tag == "\"\(version)\"" else { throw ApiError(status: 412, message: "changed") }
        if losing == .request { throw URLError(.timedOut) }
        if let saveFails, n >= saveFails.from, !saveFails.kept { throw saveFails.error }
        if losing == .halfAndMissing { return (body.prefix(body.count / 2), nil) }
        profile = try JSONSerialization.jsonObject(with: body) as? [String: Any] ?? [:]
        tidy()
        version += 1
        if let saveFails, n >= saveFails.from { throw saveFails.error }
        if losing == .half { return (body.prefix(body.count / 2), "\"\(version)\"") }
        if losing != nil { throw URLError(.networkConnectionLost) }
        return (body, "\"\(version)\"")
    }

    func lose(_ what: Loss) { losing = what }
    func failSaves(_ error: any Error & Sendable, kept: Bool, from n: Int = 1) { saveFails = (error, kept, n) }
    func mend() { (saveFails, readFails) = (nil, nil) }
    func failReads(_ error: any Error & Sendable) { readFails = error }
    func holdReads() { holdingReads = true }
    func readBegins() async {
        for _ in 0..<300 where reads.isEmpty { try? await Task.sleep(for: .milliseconds(10)) }
    }
    func releaseReads() {
        holdingReads = false
        reads.forEach { $0.resume() }
        reads = []
    }

    func start(_ key: String, _ value: [[String: any Sendable]]) { profile[key] = value }

    private func tidy() {
        if let list = profile["places"] as? [[String: Any]] {
            profile["places"] = list.map { $0.merging(["label": oneLine($0["label"])]) { $1 } }
        }
        guard let list = profile["manual"] as? [[String: Any]] else { return }
        let at = { (c: [String: Any]) in (c["day"] as? Int ?? 0) * 1_440 + (c["arriveByMin"] as? Int ?? 0) }
        profile["manual"] = list.sorted { at($0) < at($1) }.map { c in
            let venue = String((c["venue"] as? String ?? "").prefix(40))
            return c.merging(["label": oneLine(c["label"]), "venue": oneLine(venue)]) { $1 }
        }
    }

    func changedElsewhere() {
        profile["clock"] = "24"
        version += 1
    }

    func release() {
        holding = false
        held.forEach { $0.resume() }
        held = []
    }

    func releaseFirst() { held.removeFirst().resume() }

    func value(_ key: String) -> String { "\(profile[key] ?? "nothing")" }
}

private func oneLine(_ text: Any?) -> String {
    let text = (text as? String ?? "").replacingOccurrences(of: #"[\s\uFEFF\x00-\x1f\x7f]+"#, with: " ", options: .regularExpression)
    return text.trimmingCharacters(in: CharacterSet(charactersIn: " "))
}

private func broken(_ status: Int) -> ApiError { ApiError(status: status, message: "Broken.", retryAfter: status == 503 ? 30 : nil) }

@MainActor private func settings(
    _ account: Account, announces: Bool = true, version: String? = "\"1\"", session: @escaping @MainActor () -> Int = { 0 }
) throws -> SetupModel {
    let campus = try JSONDecoder().decode(Campus.self, from: Data(#"{"stops":[],"residences":[]}"#.utf8))
    return SetupModel(
        profile: ["walkPace": "normal", "homeWalkMin": 5, "fullBusMargin": false], campus: campus, session: session, announces: announces,
        version: version,
        server: { .init(read: { try await account.read() }, save: { try await account.save($0, $1) }) })
}

@MainActor @Suite(.serialized) struct SaveTests {
    @Test func aTapIsSentAtOnceInOneRequestAndSaysNothing() async throws {
        let account = Account()
        let setup = try settings(account)
        setup.setPace("fast")
        #expect(setup.walkPace == "fast" && setup.saveState == nil)
        await setup.flush()
        #expect(await account.puts == ["\"1\""])
        #expect(await account.gets == 0)
        #expect(setup.saveState == nil)
    }

    @Test func tenQuickTapsMakeTwoSavesAndTheLastOneWins() async throws {
        let account = Account(holding: true)
        let setup = try settings(account)
        for i in 0..<10 {
            setup.setPace(i % 2 == 0 ? "fast" : "slow")
            await Task.yield()
        }
        await account.release()
        await setup.flush()
        #expect(await account.puts == ["\"1\"", "\"2\""])
        #expect(await account.value("walkPace") == "slow")
        #expect(setup.walkPace == "slow")
    }

    @Test func aStepperWaitsForTheNextStepAndMakesOneSave() async throws {
        let account = Account()
        let setup = try settings(account)
        for min in 6...9 { setup.setHomeWalk(min) }
        try await Task.sleep(for: .milliseconds(150))
        #expect(await account.puts.isEmpty)
        await until { !setup.saving }
        #expect(await account.puts.count == 1)
        #expect(await account.value("homeWalkMin") == "9")
    }

    @Test func leavingThePageSendsAStepAtOnce() async throws {
        let account = Account()
        let setup = try settings(account)
        setup.setHomeWalk(9)
        setup.sendNow()
        try await Task.sleep(for: .milliseconds(50))
        #expect(await account.puts.count == 1)
    }

    @Test func aChangeDuringASaveIsSentAfterIt() async throws {
        let account = Account(holding: true)
        let setup = try settings(account)
        setup.setPace("fast")
        try await Task.sleep(for: .milliseconds(50))
        setup.setFullBusMargin(true)
        try await Task.sleep(for: .milliseconds(50))
        #expect(await account.puts.count == 1)
        #expect(setup.saveState == nil)
        await account.release()
        await setup.flush()
        #expect(await account.puts == ["\"1\"", "\"2\""])
        #expect(await account.value("walkPace") == "fast")
        #expect(await account.value("fullBusMargin") == "1")
        #expect(setup.saveState == nil)
    }

    @Test func aFailureGivesBackOnlyWhatFailedAndSendsTheRest() async throws {
        let account = Account(refusing: [1], holding: true)
        let setup = try settings(account)
        setup.setPace("fast")
        try await Task.sleep(for: .milliseconds(50))
        setup.setFullBusMargin(true)
        await account.release()
        await until { setup.saveState?.failed == true }
        #expect(setup.saveState == .failed("Broken."))
        #expect(setup.saveState?.text == "Not saved. Broken.")
        #expect(setup.walkPace == "normal" && setup.fullBusMargin)
        await setup.flush()
        #expect(await account.value("fullBusMargin") == "1")
        #expect(await account.value("walkPace") == "normal")
    }

    @Test(arguments: [false, true]) func notSavedStaysWhenSomethingElseSaves(_ slowly: Bool) async throws {
        let account = Account(refusing: [1], holding: true)
        let setup = try settings(account)
        setup.setPace("fast")
        try await Task.sleep(for: .milliseconds(50))
        setup.setFullBusMargin(true)
        await account.releaseFirst()
        await until { setup.saveState?.failed == true }
        if slowly { try await Task.sleep(for: .milliseconds(1_200)) }
        #expect(setup.saveState == .failed("Broken."))
        await account.release()
        await setup.flush()
        #expect(await account.value("fullBusMargin") == "1")
        #expect(setup.saveState == .failed("Broken."))
        setup.setPace("fast")
        await setup.flush()
        #expect(setup.saveState == nil)
        #expect(await account.value("walkPace") == "fast")
    }

    @Test func aSlowSaveSaysSo() async throws {
        let account = Account(holding: true)
        let setup = try settings(account)
        setup.setPace("fast")
        try await Task.sleep(for: .milliseconds(600))
        #expect(setup.saveState == nil)
        await until { setup.saveState == .saving }
        await account.release()
        await until { setup.saveState == nil }
    }

    @Test func anotherDevicesChangeIsReadOnceAndKept() async throws {
        let account = Account()
        await account.changedElsewhere()
        let setup = try settings(account)
        setup.setPace("fast")
        await setup.flush()
        #expect(await account.puts == ["\"1\"", "\"2\""])
        #expect(await account.gets == 1)
        #expect(setup.clock == "24" && setup.walkPace == "fast")
    }

    @Test func aSaveWhoseReplyWasLostIsSavedWhenTheServerHasIt() async throws {
        let account = Account()
        await account.lose(.reply)
        let setup = try settings(account)
        setup.setPace("fast")
        await setup.flush()
        #expect(setup.walkPace == "fast" && setup.saveState == nil)
        #expect(await account.puts.count == 1)
        #expect(await account.gets == 1)
    }

    @Test func aSaveWhoseReplyIsCutPartwayIsSavedOnce() async throws {
        let account = Account()
        await account.start("manual", [["day": 3, "arriveByMin": 650, "to": "UTOWN", "label": "GEA1000", "venue": ""]])
        await account.lose(.half)
        let setup = try settings(account, version: nil)
        setup.addManual(day: 2, at: 600, end: nil, to: "UTOWN", label: "Lab")
        await setup.flush()
        #expect(setup.saveState == nil)
        #expect(setup.classes.map(\.label) == ["Lab", "GEA1000"])
        #expect(await account.puts.count == 1)
        #expect(await account.gets == 2)
    }

    @Test(arguments: [Loss.request, .read, .halfAndMissing]) private func aSaveTheServerDoesNotShowIsNotSaved(_ loss: Loss) async throws {
        let account = Account()
        await account.lose(loss)
        let setup = try settings(account)
        setup.setPace("fast")
        await setup.flush()
        #expect(setup.walkPace == "normal" && setup.saveState?.failed == true)
        #expect(await account.puts.count == 1)
        #expect(await account.gets == 1)
    }

    @Test func aClassTheServerSortedAndTrimmedIsSavedThoughTheReplyWasLost() async throws {
        let account = Account()
        await account.start("manual", [["day": 3, "arriveByMin": 650, "to": "UTOWN", "label": "GEA1000", "venue": ""]])
        await account.lose(.reply)
        let setup = try settings(account, version: nil)
        setup.addManual(day: 2, at: 600, end: nil, to: "UTOWN", label: "  Lab \n two ")
        await setup.flush()
        #expect(setup.saveState == nil)
        #expect(setup.classes.map(\.label) == ["Lab two", "GEA1000"])
        #expect(await account.puts.count == 1)
    }

    @Test(arguments: [
        ("  CS2030  Lab ", " LT  15 "), ("CS2030\tLab\r\n", "LT\u{a0}\u{a0}15"), ("CS2030", String(repeating: "LT  1 ", count: 9)),
        ("CS2030", String(repeating: "x", count: 39) + " LT 15"),
    ])
    func aClassNamedWithSpacesToSpareIsSavedThoughTheReplyWasLost(_ label: String, _ venue: String) async throws {
        let account = Account()
        await account.lose(.reply)
        let setup = try settings(account)
        setup.addManual(day: 2, at: 600, end: nil, to: "UTOWN", label: label, venue: venue)
        await setup.flush()
        #expect(setup.saveState == nil)
        #expect(setup.classes.first?.label.contains("  ") == false && setup.classes.count == 1)
    }

    @Test(arguments: ["Kent Ridge  MRT", " Hall 4 ", "Kent Ridge Vale Library Annexe", "Block\u{a0}\u{3000}E4"])
    func aFavouriteNamedWithSpacesToSpareIsSavedThoughTheReplyWasLost(_ name: String) async throws {
        let account = Account()
        await account.lose(.reply)
        let setup = try settings(account)
        let place = try JSONDecoder().decode(
            Destination.self, from: JSONEncoder().encode(["code": "UTOWN", "label": name, "stopCode": "UTOWN", "kind": "stop"]))
        #expect(setup.addPlace(place) == nil)
        await setup.flush()
        #expect(setup.saveState == nil)
        #expect(setup.places.map(\.label) == [oneLine(String(name.prefix(24)))])
    }

    private func place(_ code: String) throws -> Destination {
        try JSONDecoder().decode(
            Destination.self, from: JSONEncoder().encode(["code": code, "label": code, "stopCode": code, "kind": "stop"]))
    }

    private func favourites(_ n: Int) -> [[String: any Sendable]] {
        (0..<n).map { ["key": "p\($0)", "label": "P\($0)", "to": "STOP\($0)"] }
    }

    @Test func aFavouriteAddedToAListThatFilledUpElsewhereIsTurnedAway() async throws {
        let account = Account()
        let setup = try settings(account, version: "\"0\"")
        await account.start("places", favourites(12))
        #expect(setup.addPlace(try place("UTOWN")) == nil)
        await setup.flush()
        #expect(setup.places.map(\.key) == (0..<12).map { "p\($0)" })
        #expect(setup.saveState == .failed("Favourites are full. Remove one first."))
        #expect(setup.addPlace(try place("COM3")) == "Favourites are full. Remove one first.")
        #expect(setup.places.count == 12 && !setup.saving)
        #expect(setup.addPlace(try place("STOP3")) == "Already a favourite: P3")
    }

    @Test func aFavouritePutBackIntoAFullListIsTurnedAway() async throws {
        let account = Account()
        await account.start("places", favourites(1))
        let setup = try settings(account, version: nil)
        setup.setPace("fast")
        await setup.flush()
        let removed = try #require(setup.removePlace("p0"))
        await setup.flush()
        await account.start("places", Array(favourites(13).dropFirst()))
        await account.changedElsewhere()
        setup.restorePlace(removed)
        await setup.flush()
        #expect(setup.places.count == 12 && !setup.places.contains { $0.key == "p0" })
        #expect(setup.saveState?.failed == true)
    }

    private func lab(_ to: String) -> [String: any Sendable] {
        ["day": 2, "arriveByMin": 600, "to": to, "label": "Lab", "venue": ""]
    }

    private static let classChanged = SetupModel.SaveState.failed("A class was changed on another device. Check it and try again.")

    private func withALab(_ account: Account) async throws -> (SetupModel, SetupModel.Class) {
        await account.start("manual", [lab("UTOWN")])
        let setup = try settings(account, version: nil)
        setup.setPace("fast")
        await setup.flush()
        return (setup, try #require(setup.classes.first))
    }

    @Test func aStopChosenForAClassMovedElsewhereIsSaved() async throws {
        let account = Account()
        let (setup, seen) = try await withALab(account)
        await account.start("manual", [lab("COM3")])
        await account.changedElsewhere()
        setup.setClassStop(seen, to: "PGP")
        await setup.flush()
        #expect(setup.classes.map(\.to) == ["PGP"] && setup.saveState == nil)
        #expect(await account.value("manual").contains("PGP"))
    }

    @Test func aStopChosenForAClassRemovedElsewhereIsSaidToBeLost() async throws {
        let account = Account()
        let (setup, seen) = try await withALab(account)
        await account.start("manual", [])
        await account.changedElsewhere()
        setup.setClassStop(seen, to: "PGP")
        await setup.flush()
        #expect(setup.classes.isEmpty && setup.saveState == Self.classChanged)
    }

    @Test func removingAClassMovedElsewhereKeepsItAndSaysSo() async throws {
        let account = Account()
        let (setup, seen) = try await withALab(account)
        await account.start("manual", [lab("COM3")])
        await account.changedElsewhere()
        setup.removeClass(seen)
        await setup.flush()
        #expect(setup.classes.map(\.to) == ["COM3"] && setup.saveState == Self.classChanged)
    }

    @Test(arguments: [["endMin": 720], ["weeks": [1, 3, 5]]] as [[String: any Sendable]])
    func removingAClassWhoseEndOrWeeksChangedElsewhereKeepsItAndSaysSo(_ change: [String: any Sendable]) async throws {
        let account = Account()
        let (setup, seen) = try await withALab(account)
        await account.start("manual", [lab("UTOWN").merging(change) { $1 }])
        await account.changedElsewhere()
        setup.removeClass(seen)
        await setup.flush()
        #expect(setup.classes.map(\.to) == ["UTOWN"] && setup.saveState == Self.classChanged)
    }

    @Test(arguments: [["endMin": 720], ["weeks": [1, 3, 5]], ["to": "COM3"]] as [[String: any Sendable]])
    func removingAClassAlreadyRemovedElsewhereIsNotConfusedWithItsTwin(_ apart: [String: any Sendable]) async throws {
        for removed in [true, false] {
            let account = Account()
            let twin = lab("UTOWN").merging(apart) { $1 }
            await account.start("manual", [lab("UTOWN"), twin])
            let setup = try settings(account, version: nil)
            setup.setPace("fast")
            await setup.flush()
            let seen = try #require(setup.classes.first)
            await account.start("manual", removed ? [twin] : [lab("UTOWN").merging(["endMin": 730]) { $1 }, twin])
            await account.changedElsewhere()
            setup.removeClass(seen)
            await setup.flush()
            #expect(setup.classes.count == (removed ? 1 : 2) && setup.saveState == (removed ? nil : Self.classChanged))
        }
    }

    @Test func removingAClassAlreadyRemovedElsewhereSaysNothing() async throws {
        let account = Account()
        let (setup, seen) = try await withALab(account)
        await account.start("manual", [])
        await account.changedElsewhere()
        setup.removeClass(seen)
        await setup.flush()
        #expect(setup.classes.isEmpty && setup.saveState == nil)
    }

    @Test func aFavouriteThatFillsTheListIsSaved() async throws {
        let account = Account()
        await account.start("places", favourites(11))
        let setup = try settings(account, version: nil)
        #expect(setup.addPlace(try place("UTOWN")) == nil)
        await setup.flush()
        #expect(setup.places.count == 12 && setup.places.last?.to == "UTOWN" && setup.saveState == nil)
    }

    @Test func namesAreComparedAsTheServerTidiesThem() {
        let landed = { (key: String, sent: [[String: Any]], held: [[String: Any]]) in ProfileLists.landed([key: sent], [key: held]) }
        let place = { (key: String, label: String) in ["key": key, "label": label, "to": "COM3"] as [String: Any] }
        #expect(landed("places", [place("a", "Kent  Ridge\u{feff} ")], [place("a", "Kent Ridge")]))
        #expect(!landed("places", [place("a", "Kent Ridge")], [place("a", "KentRidge")]))
        #expect(!landed("places", [place("a", "A"), place("b", "B")], [place("b", "B"), place("a", "A")]))
        let long = String(repeating: "a", count: 40)
        #expect(landed("manual", [["label": "Lab", "venue": long + "b"]], [["label": "Lab", "venue": long]]))
        #expect(landed("manual", [["label": "Lab"]], [["label": "Lab", "venue": ""]]))
        let (cut, tram) = (String(long.dropLast()), "\u{1f68b}")
        #expect(landed("manual", [["label": "Lab", "venue": cut + tram]], [["label": "Lab", "venue": cut]]))
        #expect(
            landed("manual", [["label": "Lab", "venue": cut.dropLast() + tram + "Y"]], [["label": "Lab", "venue": cut.dropLast() + tram]]))
        #expect(
            !landed("manual", [["label": "Lab", "venue": cut.dropLast() + tram]], [["label": "Lab", "venue": String(cut.dropLast())]]))
        #expect(!landed("manual", [["label": "Lab", "venue": "LT1"]], [["label": "Lab", "venue": ""]]))
        #expect(!landed("once", [["label": "Lab", "venue": long + "b"]], [["label": "Lab", "venue": long]]))
    }

    @Test func aClassThatIsNotQuiteWhatWasSentIsNotSaved() {
        let a = ["day": 1, "arriveByMin": 600, "to": "UTOWN", "label": "Lab", "venue": ""] as [String: Any]
        let same = { (sent: [[String: Any]], held: [[String: Any]]) in ProfileLists.landed(["manual": sent], ["manual": held]) }
        let b = a.merging(["day": 2]) { $1 }
        #expect(same([a, b], [b, a]))
        #expect(!same([a, a], [a]) && !same([a], [a, a]) && !same([a, a, b], [a, b, b]))
        #expect(!same([a], []) && !same([a], [b]))
        for (key, value) in [("arriveByMin", 601), ("to", "COM3"), ("label", "lab"), ("venue", "LT1"), ("endMin", 700)] as [(String, Any)] {
            #expect(!same([a], [a.merging([key: value]) { $1 }]))
        }
        #expect(!ProfileLists.landed(["walkPace": "fast"], ["walkPace": "normal"]))
        #expect(!ProfileLists.landed(["walkPace": "fast"], ["walkPace": "fast", "clock": "24"]))
        #expect(!ProfileLists.landed(["home": ["stops": ["PGP", "UTOWN"]]], ["home": ["stops": ["UTOWN", "PGP"]]]))
    }

    @Test(arguments: [500, 502, 503]) func aSaveTheServerKeptThoughItFailedIsSaved(_ status: Int) async throws {
        let account = Account()
        await account.failSaves(broken(status), kept: true)
        let setup = try settings(account)
        setup.setHomeWalk(6)
        await setup.flush()
        #expect(setup.homeWalkMin == 6 && setup.saveState == nil)
        #expect(await account.puts == ["\"1\""])
        #expect(await account.gets == 1)
    }

    @Test(arguments: [500, 502, 503]) func aSaveTheServerDroppedShowsWhatItHasAfterOneRead(_ status: Int) async throws {
        let account = Account()
        await account.changedElsewhere()
        await account.failSaves(broken(status), kept: false)
        let setup = try settings(account, version: "\"2\"")
        setup.setHomeWalk(6)
        await setup.flush()
        #expect(setup.homeWalkMin == 5 && setup.clock == "24" && setup.saveState == .failed("Broken."))
        #expect(await account.puts.count == 1)
        #expect(await account.gets == 1)
        await account.mend()
        setup.setHomeWalk(7)
        await setup.flush()
        #expect(await account.puts == ["\"2\"", "\"2\""])
        #expect(await account.gets == 1)
    }

    @Test(arguments: [URLError(.notConnectedToInternet), ApiError(status: 500, message: "The read broke.")] as [any Error & Sendable])
    func aReadThatFailsLeavesTheSavesOwnWords(_ why: any Error & Sendable) async throws {
        let account = Account()
        await account.failSaves(broken(502), kept: true)
        await account.failReads(why)
        let setup = try settings(account)
        setup.setHomeWalk(6)
        await setup.flush()
        #expect(setup.homeWalkMin == 5 && setup.saveState == .failed("Broken."))
        #expect(await account.puts.count == 1)
        #expect(await account.gets == 1)
        await account.mend()
        setup.setPace("fast")
        await setup.flush()
        #expect(setup.homeWalkMin == 6 && setup.walkPace == "fast")
        #expect(await account.puts == ["\"1\"", "\"2\""])
        #expect(await account.gets == 2)
    }

    @Test(
        arguments: [
            broken(400), broken(413), broken(429), URLError(.notConnectedToInternet), URLError(.cannotFindHost),
            URLError(.cannotConnectToHost),
        ] as [any Error & Sendable])
    func aSaveRefusedOrNeverSentIsNotReadAfter(_ why: any Error & Sendable) async throws {
        let account = Account()
        await account.failSaves(why, kept: false)
        let setup = try settings(account)
        setup.setHomeWalk(6)
        await setup.flush()
        #expect(setup.homeWalkMin == 5 && setup.saveState?.failed == true)
        #expect(await account.puts.count == 1)
        #expect(await account.gets == 0)
    }

    @Test func aSaveMadeAgainAfterAnotherDevicesAndThenBrokenIsReadOnce() async throws {
        let account = Account()
        await account.changedElsewhere()
        await account.failSaves(broken(502), kept: true, from: 2)
        let setup = try settings(account)
        setup.setHomeWalk(6)
        await setup.flush()
        #expect(setup.homeWalkMin == 6 && setup.clock == "24" && setup.saveState == nil)
        #expect(await account.puts.count == 2)
        #expect(await account.gets == 2)
    }

    @Test func aChangeMadeDuringTheReadIsKeptAndSentOnceAfterIt() async throws {
        let account = Account()
        await account.failSaves(broken(502), kept: true)
        await account.holdReads()
        let setup = try settings(account)
        setup.setHomeWalk(6)
        setup.sendNow()
        await account.readBegins()
        await account.mend()
        setup.setPace("fast")
        await account.releaseReads()
        await setup.flush()
        #expect(setup.homeWalkMin == 6 && setup.walkPace == "fast" && setup.saveState == nil)
        #expect(await account.puts == ["\"1\"", "\"2\""])
        #expect(await account.gets == 1)
    }

    @Test(arguments: [true, false]) func nothingIsKeptOrSaidOnceTheAccountHasChanged(_ readFails: Bool) async throws {
        let account = Account()
        await account.changedElsewhere()
        await account.failSaves(broken(502), kept: false)
        await account.holdReads()
        var session = 0
        let setup = try settings(account, version: "\"2\"", session: { session })
        setup.setHomeWalk(6)
        setup.sendNow()
        await account.readBegins()
        if readFails { await account.failReads(URLError(.timedOut)) }
        session = 1
        await account.releaseReads()
        try await Task.sleep(for: .milliseconds(100))
        #expect(setup.clock != "24" && setup.saveState == nil)
        #expect(await account.puts.count == 1)
    }

    @Test(arguments: [true, false]) func aSlowSaveSaysNothingOnceTheAccountHasChanged(_ saidSaving: Bool) async throws {
        let account = Account(holding: true)
        var session = 0
        let setup = try settings(account, session: { session })
        setup.setPace("fast")
        if saidSaving { await until(within: 5) { setup.saveState == .saving } }
        session = 1
        await account.release()
        try await Task.sleep(for: .milliseconds(1_500))
        #expect(setup.saveState == nil)
    }

    @Test func aTripThatIsOverAndTheServersLimitsDoNotMakeASaveLookLost() {
        let trip = { (date: String) in ["date": date, "arriveByMin": 600, "to": "UTOWN", "label": "Talk"] as [String: Any] }
        let (past, today, later) = (trip("2026-08-26"), trip("2026-08-27"), trip("2026-08-28"))
        let same = { (sent: [[String: Any]], held: [[String: Any]]) in
            ProfileLists.landed(["once": sent], ["once": held], today: "2026-08-27")
        }
        #expect(same([past, today, later], [later, today]))
        #expect(!same([today], []) && !same([today, later], [today]) && !same([today], [today, today]))
        #expect(ProfileLists.landed(["walkPace": "fast"], ["walkPace": "fast", "limits": ["once": 10]]))
        #expect(!ProfileLists.landed(["walkPace": "fast"], ["walkPace": "normal", "limits": ["once": 10]]))
    }
}

extension TokenStoreTests {
    @MainActor private func finished(_ setup: SetupModel) async -> String? {
        let app = AppModel(snapshot: true)
        await setup.finish(with: app)
        return app.notSaved
    }

    @MainActor @Test func aChoiceThatSavesTheSecondTimeIsNotSaidToHaveFailed() async throws {
        let setup = try settings(Account(refusing: [1]), announces: false)
        setup.setPace("fast")
        await setup.flush()
        #expect(setup.saveState?.failed == true)
        setup.setPace("fast")
        await setup.flush()
        #expect(setup.saveState == nil)
        #expect(await finished(setup) == nil)
    }

    @MainActor @Test func aChoiceMadeAgainWhileTheFirstIsFailingIsNotSaidToHaveFailed() async throws {
        let account = Account(refusing: [1], holding: true)
        let setup = try settings(account, announces: false)
        setup.addManual(day: 1, at: 600, end: nil, to: "UTOWN", label: "Lab")
        try await Task.sleep(for: .milliseconds(50))
        setup.addManual(day: 1, at: 600, end: nil, to: "UTOWN", label: "Lab")
        let said = Task { await finished(setup) }
        await account.release()
        #expect(await said.value == nil)
        #expect(setup.classes.count == 1)
    }

    @MainActor @Test func aLostChoiceIsStillSaidWhenAnotherSaves() async throws {
        let account = Account(refusing: [1], holding: true)
        let setup = try settings(account, announces: false)
        setup.setPace("fast")
        try await Task.sleep(for: .milliseconds(50))
        setup.setFullBusMargin(true)
        let said = Task { await finished(setup) }
        await account.release()
        #expect(await said.value == "Not saved. Broken.")
        #expect(setup.walkPace == "normal" && setup.fullBusMargin)
    }
}
