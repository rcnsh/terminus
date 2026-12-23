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
    private var held: [CheckedContinuation<Void, Never>] = []
    private var holding = false

    init(refusing: Set<Int> = [], holding: Bool = false) {
        refuse = refusing
        self.holding = holding
    }

    func read() throws -> (Data, String?) {
        gets += 1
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
        if losing == .halfAndMissing { return (body.prefix(body.count / 2), nil) }
        profile = try JSONSerialization.jsonObject(with: body) as? [String: Any] ?? [:]
        tidyClasses()
        version += 1
        if losing == .half { return (body.prefix(body.count / 2), "\"\(version)\"") }
        if losing != nil { throw URLError(.networkConnectionLost) }
        return (body, "\"\(version)\"")
    }

    func lose(_ what: Loss) { losing = what }

    func start(_ key: String, _ value: [[String: any Sendable]]) { profile[key] = value }

    private func tidyClasses() {
        guard let list = profile["manual"] as? [[String: Any]] else { return }
        let at = { (c: [String: Any]) in (c["day"] as? Int ?? 0) * 1_440 + (c["arriveByMin"] as? Int ?? 0) }
        profile["manual"] = list.sorted { at($0) < at($1) }.map { c in
            let words = (c["label"] as? String ?? "").split(whereSeparator: \.isWhitespace)
            return c.merging(["label": words.joined(separator: " ")]) { $1 }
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

@MainActor private func settings(_ account: Account, announces: Bool = true, version: String? = "\"1\"") throws -> SetupModel {
    let campus = try JSONDecoder().decode(Campus.self, from: Data(#"{"stops":[],"residences":[]}"#.utf8))
    return SetupModel(
        profile: ["walkPace": "normal", "homeWalkMin": 5, "fullBusMargin": false], campus: campus, announces: announces, version: version,
        server: { .init(read: { try await account.read() }, save: { try await account.save($0, $1) }) })
}

@MainActor @Suite(.serialized) struct SaveTests {
    @Test func aTapIsSentAtOnceInOneRequestAndSaysSaved() async throws {
        let account = Account()
        let setup = try settings(account)
        setup.setPace("fast")
        #expect(setup.walkPace == "fast" && setup.saveState == nil)
        await setup.flush()
        #expect(await account.puts == ["\"1\""])
        #expect(await account.gets == 0)
        #expect(setup.saveState == .saved)
        try await Task.sleep(for: .milliseconds(2_200))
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
        await until { setup.saveState == .saved }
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

    @Test func aChangeDuringASaveIsSentAfterItAndSavedIsSaidOnce() async throws {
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
        #expect(setup.saveState == .saved)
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
        #expect(setup.saveState == .saved)
        #expect(await account.value("walkPace") == "fast")
    }

    @Test func aSlowSaveSaysSo() async throws {
        let account = Account(holding: true)
        let setup = try settings(account)
        setup.setPace("fast")
        try await Task.sleep(for: .milliseconds(600))
        #expect(setup.saveState == nil)
        await until { setup.saveState == .saving }
        #expect(setup.saveState == .saving)
        await account.release()
        await until { setup.saveState == .saved }
        #expect(setup.saveState == .saved)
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
        #expect(setup.walkPace == "fast" && setup.saveState == .saved)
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
        #expect(setup.saveState == .saved)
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
        #expect(setup.saveState == .saved)
        #expect(setup.classes.map(\.label) == ["Lab two", "GEA1000"])
        #expect(await account.puts.count == 1)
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

    @Test func setupSaysNothingWhenItSaves() async throws {
        let account = Account()
        let setup = try settings(account, announces: false)
        setup.setPace("fast")
        await setup.flush()
        #expect(setup.saveState == nil)
        #expect(await account.value("walkPace") == "fast")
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
