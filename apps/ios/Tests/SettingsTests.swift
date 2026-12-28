import SwiftUI
import XCTest

@testable import Terminus

final class SettingsProfileTests: XCTestCase {
    private func doc(_ json: String) -> ProfileDoc {
        ProfileDoc(data: Data(json.utf8))!
    }

    func testUnknownFieldsSurviveAnEdit() {
        var p = doc(#"{"home":{"stops":["PGP"]},"walkPace":"normal","future":{"a":1}}"#)
        p.walkPace = "fast"
        let back = try! JSONSerialization.jsonObject(with: p.data) as! [String: Any]
        XCTAssertEqual(back["walkPace"] as? String, "fast")
        XCTAssertEqual((back["future"] as? [String: Any])?["a"] as? Int, 1)
    }

    func testDefaultsAndLimits() {
        var p = doc(#"{"limits":{"places":2,"homeWalkMin":{"min":1,"max":10}}}"#)
        XCTAssertEqual(p.homeWalkMin, 5)
        XCTAssertEqual(p.walkPace, "normal")
        XCTAssertTrue(p.fullBusMargin)
        XCTAssertTrue(p.preferBus)
        XCTAssertFalse(p.publicBuses)
        XCTAssertEqual(p.gapHours, 2)
        XCTAssertEqual(p.limits.places, 2)
        p.homeWalkMin = 40
        XCTAssertEqual(p.homeWalkMin, 10)
        p.homeWalkMin = 0
        XCTAssertEqual(p.homeWalkMin, 1)
        p.gapHours = 0
        XCTAssertEqual(p.gapHours, 0.5)
        p.gapHours = 20
        XCTAssertEqual(p.gapHours, 12)
    }

    func testHomeStopsAreUniqueAndAtMostThree() {
        var p = doc("{}")
        p.setHomeStops(["A", "B", "A", "C", "D"])
        XCTAssertEqual(p.homeStops, ["A", "B", "C"])
        p.setHomeStops([])
        XCTAssertEqual(p.homeStops, [])
        XCTAssertTrue(p.json["home"] is NSNull)
    }

    func testRemovePlaceTakesItsUsualTimesAndUndoPutsThemBack() {
        var p = doc(
            #"{"places":[{"key":"mrt","label":"KR MRT","to":"KR-MRT"},{"key":"gym","label":"Gym","to":"UHALL"}],"usual":[{"place":"gym","day":2,"atMin":1080},{"place":"mrt","day":3,"atMin":600}]}"#
        )
        let r = p.removePlace(key: "mrt")
        XCTAssertEqual(r?.label, "KR MRT")
        XCTAssertEqual(p.places.map(\.key), ["gym"])
        XCTAssertEqual(p.usual, [UsualTime(place: "gym", day: 2, atMin: 1080)])
        p.restorePlace(r!)
        XCTAssertEqual(p.places.map(\.key), ["mrt", "gym"])
        XCTAssertEqual(Set(p.usual.map(\.place)), ["gym", "mrt"])
    }

    func testUndoDoesNothingWhenTheStopIsAFavouriteAgain() {
        var p = doc(#"{"places":[{"key":"mrt","label":"KR MRT","to":"KR-MRT"}]}"#)
        let r = p.removePlace(key: "mrt")!
        p.addPlace(label: "MRT", to: "KR-MRT")
        p.restorePlace(r)
        XCTAssertEqual(p.places.map(\.label), ["MRT"])
    }

    func testUndoSaysSoWhenTheFavouritesFilledUpMeanwhile() {
        var p = doc(#"{"limits":{"places":1},"places":[{"key":"mrt","label":"KR MRT","to":"KR-MRT"}]}"#)
        let r = p.removePlace(key: "mrt")!
        var again = p
        again.addPlace(label: "MRT", to: "KR-MRT")
        again.restorePlace(r)
        XCTAssertFalse(again.foundFull, "the stop is a favourite again")
        p.addPlace(label: "Gym", to: "UHALL")
        p.restorePlace(r)
        XCTAssertEqual(p.places.map(\.label), ["Gym"])
        XCTAssertTrue(p.foundFull)
    }

    func testLabelsAreCutAsTheServerCountsThem() {
        var p = doc(#"{"limits":{"placeLabel":24}}"#)
        p.addPlace(label: String(repeating: "b", count: 23) + "🚌", to: "KR-MRT")
        XCTAssertEqual(p.places.map(\.label), [String(repeating: "b", count: 23)])

        XCTAssertEqual(clippedUTF16(String(repeating: "a", count: 59) + "🚌", 60), String(repeating: "a", count: 59))
        XCTAssertEqual(clippedUTF16("ab🚌", 4), "ab🚌")
        XCTAssertEqual(clippedUTF16("Gym", 60), "Gym")
        XCTAssertEqual(clippedUTF16("SG 🇸🇬", 5), "SG ")
    }

    func testClassesAreMondayFirstThenByTime() {
        var p = doc(
            #"{"trips":[{"day":0,"arriveByMin":600,"to":"A","label":"Sun"},{"day":1,"arriveByMin":700,"to":"B","label":"Mon late"}],"manual":[{"day":1,"arriveByMin":500,"to":"C","label":"Mon early"}]}"#
        )
        XCTAssertEqual(p.classes.map(\.trip.label), ["Mon early", "Mon late", "Sun"])
        let sunday = p.classes[2]
        XCTAssertTrue(sunday.imported)
        p.setClassStop(sunday, to: "Z")
        XCTAssertEqual(p.trips[0].to, "Z")
        p.removeClass(p.classes[0])
        XCTAssertEqual(p.classes.map(\.trip.label), ["Mon late", "Sun"])
        XCTAssertFalse(p.missed)
    }

    func testClassChangesFollowTheClassNotItsPlace() {
        let seen = doc(
            #"{"trips":[{"day":1,"arriveByMin":500,"to":"A","label":"First"},{"day":1,"arriveByMin":600,"to":"B","label":"Second"},{"day":1,"arriveByMin":700,"to":"C","label":"Third"}]}"#
        )
        let second = seen.classes[1]
        var newer = doc(
            #"{"trips":[{"day":1,"arriveByMin":600,"to":"B","label":"Second"},{"day":1,"arriveByMin":700,"to":"C","label":"Third"}]}"#)
        newer.setClassStop(second, to: "Z")
        XCTAssertEqual(newer.trips.map(\.to), ["Z", "C"])
        newer.removeClass(second)
        XCTAssertEqual(newer.trips.map(\.label), ["Third"])
        XCTAssertFalse(newer.missed)
    }

    func testAChangeToAClassThatIsGoneChangesNothing() {
        let seen = doc(
            #"{"trips":[{"day":1,"arriveByMin":500,"to":"A","label":"First"},{"day":1,"arriveByMin":600,"to":"B","label":"Second"}]}"#)
        let first = seen.classes[0]
        var newer = doc(#"{"trips":[{"day":1,"arriveByMin":600,"to":"B","label":"Second"}]}"#)
        newer.setClassStop(first, to: "Z")
        newer.removeClass(first)
        XCTAssertEqual(newer.trips.map(\.to), ["B"])
        XCTAssertTrue(newer.missed)
    }

    func testAddManualKeepsTheEndOnlyWhenThere() {
        var p = doc("{}")
        p.addManual(ProfileTrip(day: 2, arriveByMin: 540, endMin: nil, to: "UTOWN", label: "Gym", venue: ""))
        let o = (p.json["manual"] as? [[String: Any]])?.first
        XCTAssertNil(o?["endMin"])
        XCTAssertEqual(o?["label"] as? String, "Gym")
    }

    func testNusmodsLinkInASharedSentence() {
        XCTAssertEqual(
            settingsNusmodsLink(in: "My timetable: https://nusmods.com/timetable/sem-1/share?CS2030=LEC:1."),
            "https://nusmods.com/timetable/sem-1/share?CS2030=LEC:1")
        XCTAssertNil(settingsNusmodsLink(in: "no link here"))
    }

    @MainActor func testFeedbackCountsAsTheServerDoes() {
        XCTAssertEqual(SettingsFeedbackPane.length("😀"), 2)
        let long = String(repeating: "😀", count: 600)
        let clipped = SettingsFeedbackPane.clipped(long)
        XCTAssertEqual(SettingsFeedbackPane.length(clipped), 1000)
        XCTAssertEqual(clipped.count, 500)
    }

    func testPairingQRIsMade() {
        XCTAssertNotNil(pairingQR("https://backup.terminus.run/pair?code=ABC123"))
    }
}

final class WherePickerTests: XCTestCase {
    func testAStopAndABuildingWithOneCodeAreTwoResults() {
        let stop = WhereItem(code: "COM3", label: "COM3", kind: "stop", detail: nil, goesTo: "COM3")
        let building = WhereItem(code: "COM3", label: "COM3", kind: "building", detail: nil, goesTo: "COM3")
        XCTAssertNotEqual(stop.id, building.id)
        let row = WhereItem(code: "COM3", label: "COM3", kind: "timetable", detail: "CS2030", goesTo: "COM3")
        XCTAssertTrue(stop.isPlace(of: row))
        XCTAssertFalse(building.isPlace(of: row))
    }
}

final class SettingsDevicesTests: XCTestCase {
    private func device(_ json: String) -> Device {
        try! JSONDecoder().decode(Device.self, from: Data(json.utf8))
    }

    func testAWatchIsNamedAWatch() {
        XCTAssertEqual(settingsPlatformName(device(#"{"id":"a","platform":"ios","watch":true}"#)), "Apple Watch")
        XCTAssertEqual(settingsPlatformName(device(#"{"id":"b","platform":"ios","watch":false}"#)), "iPhone")
        XCTAssertEqual(settingsPlatformName(device(#"{"id":"c","platform":"ios"}"#)), "iPhone")
        XCTAssertEqual(settingsPlatformName(device(#"{"id":"d","platform":"android","watch":false}"#)), "Android")
    }

    func testAnIPadIsNamedAnIPad() {
        XCTAssertEqual(settingsPlatformName(device(#"{"id":"a","name":"iPad","platform":"ios"}"#)), "iPad")
        XCTAssertEqual(settingsPlatformName(device(#"{"id":"b","name":"iPhone 17 Pro","platform":"ios"}"#)), "iPhone")
        XCTAssertEqual(settingsPlatformName(device(#"{"id":"c","name":"iPad","platform":"ios","watch":true}"#)), "Apple Watch")
    }
}

final class SettingsStopHintTests: XCTestCase {
    func testAPlaceNamesTheStopsThatServeIt() throws {
        let was = Lang.pref
        defer { Lang.pref = was }
        Lang.pref = "en"
        let json = """
            {"stops":[{"code":"LT13","name":"LT 13","services":[]},{"code":"VENTUS","name":"Ventus","services":[]}],
             "residences":[],"routes":{},"destinations":[
              {"code":"DECK","label":"The Deck","stopCode":"LT13","kind":"landmark","stops":["LT13","VENTUS"]},
              {"code":"POOL","label":"The Pool","stopCode":"LT13","kind":"landmark"}]}
            """
        let campus = try JSONDecoder().decode(Campus.self, from: Data(json.utf8))
        XCTAssertEqual(settingsStopHint(campus, "LT13"), "LT 13 stop")
        XCTAssertEqual(settingsStopHint(campus, "DECK"), "LT 13 or Ventus stop")
        XCTAssertEqual(settingsStopHint(campus, "POOL"), "The Pool")
        XCTAssertEqual(settingsStopHint(campus, "GONE"), "GONE stop")
        Lang.pref = "zh"
        XCTAssertFalse(settingsStopHint(campus, "DECK").contains("Deck"))
    }
}

@MainActor final class ProfileSaverTests: XCTestCase {
    private func saver(_ wire: ProfileWire, wait: Duration = .milliseconds(20), slowAfter: Duration = .seconds(1)) -> ProfileSaver {
        let s = ProfileSaver(wire: wire, wait: wait, slowAfter: slowAfter)
        s.token = { "t" }
        s.loaded(ProfileDoc(["walkPace": "normal", "homeWalkMin": 5]), tag: "1")
        return s
    }

    private func saver(_ server: DoubtfulServer) -> ProfileSaver { saver(server.wire) }

    func testAnEditWhileSavingIsSavedNextOnWhatWasSaved() async {
        let server = DoubtfulServer(["walkPace": "normal", "homeWalkMin": 5])
        let s = saver(server)
        s.edit { $0.walkPace = "fast" }
        s.sendNow()
        s.edit { $0.homeWalkMin = 9 }
        XCTAssertEqual(s.doc?.walkPace, "fast")
        XCTAssertEqual(s.doc?.homeWalkMin, 9)
        try? await Task.sleep(for: .milliseconds(60))
        await s.flush()
        XCTAssertEqual(server.kept.count, 2)
        XCTAssertEqual(server.kept.last?["walkPace"] as? String, "fast")
        XCTAssertEqual(server.kept.last?["homeWalkMin"] as? Int, 9)
    }

    func testAProfileAskedForBeforeAnEditDoesNotUndoIt() async {
        let server = DoubtfulServer(["walkPace": "normal", "homeWalkMin": 5])
        let s = saver(server)
        let old = ProfileDoc(["walkPace": "normal", "homeWalkMin": 5])
        let beforeTheEdit = s.revision
        s.edit(as: .whole) { $0.walkPace = "fast" }
        let beforeTheReply = s.revision
        await s.flush()
        XCTAssertFalse(s.saving)
        XCTAssertFalse(s.loaded(old, tag: "1", askedAt: beforeTheEdit))
        XCTAssertFalse(s.loaded(old, tag: "1", askedAt: beforeTheReply))
        XCTAssertEqual(s.doc?.walkPace, "fast")
        let beforeTheImport = s.revision
        s.adopt(ProfileDoc(["walkPace": "slow"]), tag: "9")
        XCTAssertFalse(s.loaded(old, tag: "1", askedAt: beforeTheImport))
        XCTAssertEqual(s.doc?.walkPace, "slow")
        XCTAssertTrue(s.loaded(old, tag: "10", askedAt: s.revision))
    }

    private let full = L("That's the most favourites you can have. Remove one to add another.")

    private func favourites(_ n: Int) -> [[String: Any]] { (0..<n).map { ["key": "p\($0)", "label": "P\($0)", "to": "S\($0)"] } }

    func testAFavouriteTooManyIsRefusedBeforeItIsSent() async {
        let server = DoubtfulServer(["places": favourites(12)])
        let s = saver(server)
        s.loaded(ProfileDoc(["places": favourites(12)]), tag: "1")
        var said: [String] = []
        s.say = { said.append($0) }
        s.edit(as: .whole) { $0.addPlace(label: "Gym", to: "COM3") }
        await s.flush()
        XCTAssertEqual(said, [full])
        XCTAssertEqual(server.puts.count, 0)
        XCTAssertEqual(s.doc?.places.count, 12)
        s.edit(as: .whole) { _ = $0.removePlace(key: "p0") }
        s.edit(as: .whole) { $0.addPlace(label: "Gym", to: "COM3") }
        await s.flush()
        XCTAssertEqual(said, [full], "there is room again")
        XCTAssertEqual(server.kept.last.map { ProfileDoc($0).places.last?.to }, "COM3")
    }

    func testAFavouriteTooManyForWhatAnotherDeviceSavedIsRefused() async {
        let server = DoubtfulServer(["places": favourites(11)])
        let s = saver(server)
        s.loaded(ProfileDoc(["places": favourites(11)]), tag: "1")
        var said: [String] = []
        s.say = { said.append($0) }
        server.changeElsewhere("places", favourites(12))
        s.edit(as: .whole) { $0.addPlace(label: "Gym", to: "COM3") }
        await s.flush()
        XCTAssertEqual(said, [full])
        XCTAssertEqual(server.kept.compactMap { ($0["places"] as? [Any])?.count }.max(), 12)
        XCTAssertEqual(s.doc?.places.map(\.to), (0..<12).map { "S\($0)" })
    }

    func testTwoChangesElsewhereInARowStillSave() async {
        let server = DoubtfulServer(["walkPace": "normal", "homeWalkMin": 5])
        let base = server.wire
        let racing = Conflicts(1)
        let wire = ProfileWire(
            fetch: { t in
                let r = try await base.fetch(t)
                if racing.take() { server.changeElsewhere("clock", "24") }
                return r
            },
            save: base.save)
        let s = saver(wire)
        var said: [String] = []
        s.say = { said.append($0) }
        server.changeElsewhere("dayStartMin", 420)
        s.edit { $0.walkPace = "slow" }
        await s.flush()
        XCTAssertEqual(server.kept.count, 1)
        XCTAssertEqual(s.doc?.walkPace, "slow")
        XCTAssertEqual(s.doc?.clock, "24")
        XCTAssertTrue(said.isEmpty)
    }

    private func slowSaver(_ server: DoubtfulServer, _ gate: SaveGate, slowAfter: Duration = .seconds(1)) -> ProfileSaver {
        let base = server.wire
        let wire = ProfileWire(
            fetch: base.fetch,
            save: { t, d, m in
                try await gate.pass()
                return try await base.save(t, d, m)
            })
        return saver(wire, wait: .milliseconds(80), slowAfter: slowAfter)
    }

    private func losingReplies(_ server: DoubtfulServer, _ lost: Conflicts, fetches: Conflicts = Conflicts(0)) -> ProfileSaver {
        let base = server.wire
        let wire = ProfileWire(
            fetch: { t in
                if fetches.take() { throw URLError(.networkConnectionLost) }
                return try await base.fetch(t)
            },
            save: { t, d, m in
                let reply = try await base.save(t, d, m)
                if lost.take() { throw URLError(.networkConnectionLost) }
                return reply
            })
        return saver(wire)
    }

    func testASaveWhoseReplyIsLostIsSaved() async {
        let server = DoubtfulServer(["walkPace": "normal", "homeWalkMin": 5])
        let s = losingReplies(server, Conflicts(1))
        var said: [ProfileSaver.Progress] = []
        s.progress = { said.append($0) }
        s.edit { $0.homeWalkMin += 1 }
        await s.flush()
        XCTAssertEqual(s.doc?.homeWalkMin, 6)
        XCTAssertEqual(said, [.saved])
        XCTAssertEqual(server.kept.count, 1)
    }

    func testASaveWhoseReplyIsCutPartwayIsSaved() async {
        let server = DoubtfulServer(["walkPace": "normal", "homeWalkMin": 5])
        let base = server.wire
        let s = saver(ProfileWire(fetch: base.fetch, save: { (try await base.save($0, $1, $2).0.prefix(5), nil) }))
        var said: [ProfileSaver.Progress] = []
        s.progress = { said.append($0) }
        s.edit { $0.homeWalkMin += 1 }
        await s.flush()
        XCTAssertEqual(said, [.saved])
        XCTAssertEqual(s.doc?.homeWalkMin, 6)
    }

    func testATapAfterALostReplyCountsOnce() async {
        let server = DoubtfulServer(["walkPace": "normal", "homeWalkMin": 5])
        let s = losingReplies(server, Conflicts(1), fetches: Conflicts(1))
        var said: [String] = []
        s.say = { said.append($0) }
        s.edit { $0.homeWalkMin += 1 }
        await s.flush()
        XCTAssertEqual(said.count, 1, "nobody can tell yet")
        XCTAssertEqual(s.doc?.homeWalkMin, 5)
        s.edit { $0.homeWalkMin += 1 }
        await s.flush()
        XCTAssertEqual(server.kept.compactMap { $0["homeWalkMin"] as? Int }, [6])
        XCTAssertEqual(s.doc?.homeWalkMin, 6)
    }

    func testAnUnsentSaveIsStillNotSaved() async {
        let server = DoubtfulServer(["walkPace": "normal", "homeWalkMin": 5])
        server.fail(URLError(.networkConnectionLost), saves: false)
        let s = saver(server)
        var said: [String] = []
        s.say = { said.append($0) }
        s.edit { $0.walkPace = "fast" }
        await s.flush()
        XCTAssertEqual(said.count, 1)
        XCTAssertEqual(s.doc?.walkPace, "normal")
    }

    func testTheServersOrderAndTrimmingAreTheSameProfile() {
        func trip(_ day: Int, _ label: String, _ venue: String = "") -> [String: Any] {
            ["day": day, "arriveByMin": 600, "to": "PGP", "label": label, "venue": venue]
        }
        let sent = ProfileDoc(["home": NSNull(), "manual": [trip(3, " CS2030  lab "), trip(1, "GEA1000")], "limits": ["label": 60]])
        let kept = ProfileDoc(["home": NSNull(), "manual": [trip(1, "GEA1000"), trip(3, "CS2030 lab")], "gapHours": 2])
        XCTAssertTrue(kept.holds(sent))
        XCTAssertFalse(ProfileDoc(["home": NSNull(), "manual": [trip(1, "GEA1000")]]).holds(sent), "one is missing")
        XCTAssertFalse(
            ProfileDoc(["home": NSNull(), "manual": [trip(1, "GEA1000"), trip(4, "CS2030 lab")]]).holds(sent), "on another day")
        let twice = ProfileDoc(["home": NSNull(), "manual": [trip(1, "GEA1000"), trip(1, "GEA1000"), trip(3, "CS2030 lab")]])
        XCTAssertFalse(kept.holds(twice), "added twice")
        XCTAssertFalse(
            ProfileDoc(["pinnedStops": ["PGP", "COM3"]]).holds(ProfileDoc(["pinnedStops": ["COM3", "PGP"]])), "their order is the user's")
    }

    func testChangesWaitingAreNotSentWithAnotherToken() async {
        let server = DoubtfulServer(["walkPace": "normal", "homeWalkMin": 5])
        let s = saver(server)
        s.edit { $0.walkPace = "fast" }
        s.token = { "someone-else" }
        await s.flush()
        XCTAssertEqual(server.kept.count, 0)
        XCTAssertEqual(s.doc?.walkPace, "normal")
        XCTAssertFalse(s.saving)
    }

    func testTenTapsMakeTwoSavesAndTheLastWins() async {
        let server = DoubtfulServer(["walkPace": "normal", "homeWalkMin": 5])
        let gate = SaveGate(open: false)
        let s = slowSaver(server, gate)
        var said: [ProfileSaver.Progress] = []
        s.progress = { said.append($0) }
        for i in 1...10 { s.edit(as: .whole) { $0.homeWalkMin = i } }
        await gate.open()
        await s.flush()
        XCTAssertEqual(server.kept.compactMap { $0["homeWalkMin"] as? Int }, [1, 10])
        XCTAssertEqual(said, [.saved], "once, after the last")
    }

    func testATapIsSentAtOnceAndAStepperWaits() async {
        let server = DoubtfulServer(["walkPace": "normal", "homeWalkMin": 5])
        let gate = SaveGate()
        let s = slowSaver(server, gate)
        s.edit(as: .partOfRun) { $0.homeWalkMin = 6 }
        s.edit(as: .partOfRun) { $0.homeWalkMin = 7 }
        try? await Task.sleep(for: .milliseconds(30))
        XCTAssertEqual(server.kept.count, 0)
        s.edit(as: .whole) { $0.walkPace = "fast" }
        await FakeServer.until("it takes what was waiting") { server.kept.count == 1 }
        XCTAssertEqual(server.kept.first?["homeWalkMin"] as? Int, 7)
        try? await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(server.kept.count, 1)
    }

    func testAFailurePutsBackOnlyWhatFailed() async {
        let server = DoubtfulServer(["walkPace": "normal", "homeWalkMin": 5])
        let gate = SaveGate(open: false, failFirst: true)
        let s = slowSaver(server, gate)
        var said: [String] = []
        s.say = { said.append($0) }
        s.edit(as: .whole) { $0.walkPace = "fast" }
        s.edit(as: .whole) { $0.homeWalkMin = 9 }
        await gate.open()
        await s.flush()
        XCTAssertEqual(said.count, 1)
        XCTAssertEqual(s.doc?.walkPace, "normal")
        XCTAssertEqual(s.doc?.homeWalkMin, 9)
        XCTAssertEqual(server.kept.count, 1)
        XCTAssertEqual(server.kept.last?["homeWalkMin"] as? Int, 9)
    }

    func testASlowSaveSaysSoAndTheAppsOwnEditsSayNothing() async {
        let server = DoubtfulServer(["walkPace": "normal", "homeWalkMin": 5])
        let gate = SaveGate(open: false)
        let s = slowSaver(server, gate, slowAfter: .milliseconds(40))
        var said: [ProfileSaver.Progress] = []
        s.progress = { said.append($0) }
        s.edit(as: .whole) { $0.walkPace = "fast" }
        await FakeServer.until("it says it is slow") { !said.isEmpty }
        XCTAssertEqual(said, [.slow])
        await gate.open()
        await s.flush()
        XCTAssertEqual(said, [.slow, .saved])
        s.edit(by: .app, as: .whole) { $0.walkPace = "slow" }
        await s.flush()
        XCTAssertEqual(said, [.slow, .saved])
    }
}

private actor SaveGate {
    private var isOpen: Bool
    private var failFirst: Bool
    private var held: [CheckedContinuation<Void, Never>] = []

    init(open: Bool = true, failFirst: Bool = false) { (isOpen, self.failFirst) = (open, failFirst) }

    func pass() async throws {
        if !isOpen { await withCheckedContinuation { held.append($0) } }
        if failFirst {
            failFirst = false
            throw URLError(.timedOut)
        }
    }

    func open() {
        isOpen = true
        held.forEach { $0.resume() }
        held = []
    }
}

@MainActor final class SaveMessageTests: XCTestCase {
    private let model = SettingsModel.shared

    override func setUp() async throws {
        var replies = FakeServer.account
        replies["PUT /api/me/profile"] = replies[FakeServer.profile]
        await FakeServer.signIn(replies)
        await model.refresh()
        model.dismissMessage()
    }

    override func tearDown() async throws { await FakeServer.signOut() }

    func testASavedChangeSaysNothing() async {
        model.edit { $0.walkPace = "fast" }
        await FakeServer.until("sent") { FakeServer.asked.contains("PUT /api/me/profile") }
        await FakeServer.quiet()
        XCTAssertNil(model.message)
    }

    func testAProfileAskedForBeforeAChangeDoesNotUndoIt() async {
        let save = "PUT /api/me/profile"
        FakeServer.reply(save, .init(body: #"{"walkPace":"fast"}"#, headers: ["etag": "\"p2\""]))
        FakeServer.hold(FakeServer.profile)
        let refresh = Task { await model.refresh() }
        await FakeServer.until("asked") { FakeServer.waiting(FakeServer.profile) == 1 }
        model.edit { $0.walkPace = "fast" }
        await FakeServer.until("sent") { FakeServer.asked.contains(save) }
        await FakeServer.quiet()
        FakeServer.release(FakeServer.profile)
        await refresh.value
        XCTAssertEqual(model.profile?.walkPace, "fast")
    }

    func testSavingGoesOnceSaved() async {
        let save = "PUT /api/me/profile"
        FakeServer.hold(save)
        model.edit { $0.walkPace = "fast" }
        await FakeServer.until("slow") { model.message == L("Saving…") }
        FakeServer.release(save)
        await FakeServer.until("saved") { model.message == nil }
    }

    func testAMessageWithUndoStays() async {
        model.edit { $0.addPlace(label: "Gym", to: "COM3") }
        await FakeServer.until("sent") { FakeServer.asked.contains("PUT /api/me/profile") }
        await FakeServer.quiet()
        model.say("Gym removed", undo: {})
        FakeServer.forget()
        model.edit { $0.walkPace = "fast" }
        await FakeServer.until("sent") { FakeServer.asked.contains("PUT /api/me/profile") }
        await FakeServer.quiet()
        XCTAssertEqual(model.message, "Gym removed")
        XCTAssertNotNil(model.undo)
    }

    func testALanguageThatCouldNotBeSavedIsKeptAndSentAgain() async throws {
        let save = "PUT /api/me/profile"
        let was = Prefs.shared.lang
        defer { Prefs.shared.lang = was }
        let new = was == "zh" ? "en" : "zh"
        FakeServer.fail(save, .notConnectedToInternet)
        model.setLang(new)
        await FakeServer.until("said") { model.message != nil }
        await FakeServer.quiet()
        XCTAssertEqual(model.profile?.lang, was)
        FakeServer.fail(save, nil)
        FakeServer.reply(save, .init(body: #"{"lang":"\#(new)","clock":"\#(Prefs.shared.clock)"}"#, headers: ["etag": "\"p2\""]))
        FakeServer.forget()
        await model.refresh()
        XCTAssertEqual(Prefs.shared.lang, new)
        await FakeServer.until("it is sent again") { !FakeServer.asked(save).isEmpty }
        await FakeServer.quiet()
        let sent = try XCTUnwrap(FakeServer.asked(save).first?.body)
        XCTAssertEqual(ProfileDoc(data: Data(sent.utf8))?.lang, new)
        XCTAssertEqual(model.profile?.lang, new)
        await model.refresh()
        XCTAssertEqual(Prefs.shared.lang, was, "a language chosen on another device since then is followed")
    }

    func testTheLastOfTwoLanguagesIsKeptWhenOnlyTheFirstWasSaved() async {
        let save = "PUT /api/me/profile"
        let was = Prefs.shared.lang
        defer { Prefs.shared.lang = was }
        let new = ["auto", "en", "zh"].filter { $0 != was }
        let saved = FakeServer.Reply(
            body: #"{"lang":"\#(new[0])","clock":"\#(Prefs.shared.clock)"}"#, headers: ["etag": "\"p2\""])
        FakeServer.reply(save, saved)
        FakeServer.hold(save)
        model.setLang(new[0])
        model.setLang(new[1])
        await FakeServer.until("the first is sent") { FakeServer.waiting(save) == 1 }
        FakeServer.release(save, nth: 0)
        await FakeServer.until("the second is sent") { FakeServer.asked(save).count == 2 && FakeServer.waiting(save) == 1 }
        FakeServer.reply(FakeServer.profile, saved)
        FakeServer.fail(save, .notConnectedToInternet)
        FakeServer.release(save)
        await FakeServer.until("said") { model.message != nil }
        await model.refresh()
        XCTAssertEqual(Prefs.shared.lang, new[1])
    }

    private func account(in lang: String) -> FakeServer.Reply {
        .init(body: #"{"lang":"\#(lang)","clock":"\#(Prefs.shared.clock)"}"#, headers: ["etag": "\"p3\""])
    }

    func testALanguageChosenOnAnotherDeviceIsTakenFromTheReplyToASave() async {
        let save = "PUT /api/me/profile"
        let was = Prefs.shared.lang
        defer { Prefs.shared.lang = was }
        let new = was == "zh" ? "en" : "zh"
        FakeServer.reply(save, account(in: new))
        model.setLang(new)
        await FakeServer.quiet()
        FakeServer.reply(FakeServer.profile, account(in: was))
        await model.refresh()
        XCTAssertEqual(Prefs.shared.lang, was)
        FakeServer.forget()
        model.edit { $0.walkPace = "fast" }
        await FakeServer.until("sent") { !FakeServer.asked(save).isEmpty }
        await FakeServer.quiet()
        XCTAssertEqual(Prefs.shared.lang, new)
        FakeServer.reply(FakeServer.profile, account(in: new))
        await model.refresh()
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(save).count, 1, "nothing is sent back")
    }

    func testAnUnsavedLanguageIsNotSentToTheNextAccount() async {
        let save = "PUT /api/me/profile"
        let was = Prefs.shared.lang
        defer { Prefs.shared.lang = was }
        FakeServer.fail(save, .notConnectedToInternet)
        model.setLang(was == "zh" ? "en" : "zh")
        await FakeServer.until("said") { model.message != nil }
        FakeServer.fail(save, nil)
        FakeServer.reply(FakeServer.profile, account(in: was))
        FakeServer.forget()
        AppModel.shared.signedIn(token: "next-token", anonymous: false, email: "b@u.nus.edu")
        await model.refresh()
        await FakeServer.quiet()
        XCTAssertEqual(Prefs.shared.lang, was)
        XCTAssertEqual(FakeServer.asked(save), [])
    }

    private func failThePace(meanwhile: () -> Void = {}) async {
        let save = "PUT /api/me/profile"
        FakeServer.reply(save, .init(status: 500, body: #"{"error":"no luck"}"#))
        FakeServer.hold(save)
        model.edit { $0.walkPace = "fast" }
        await FakeServer.until("sent") { FakeServer.asked.contains(save) }
        meanwhile()
        FakeServer.release(save)
        FakeServer.hold(save)
        await FakeServer.until("said") { model.message != nil }
        FakeServer.reply(save, .init(body: #"{"walkPace":"normal","preferBus":false}"#))
    }

    private func assertStillNotSaved(line: UInt = #line) async {
        let save = "PUT /api/me/profile"
        await FakeServer.until("the other is sent") { FakeServer.asked(save).count == 2 }
        try? await Task.sleep(for: .milliseconds(1_200))
        XCTAssertEqual(model.message?.hasPrefix(L("Not saved. %@", "No luck")), true, "while the other saves", line: line)
        FakeServer.release(save)
        await FakeServer.quiet()
        XCTAssertEqual(model.profile?.preferBus, false, line: line)
        XCTAssertEqual(model.message?.hasPrefix(L("Not saved. %@", "No luck")), true, "after the other is saved", line: line)
        XCTAssertEqual(model.messageS, 4, line: line)
    }

    func testSavedDoesNotHideThatSomethingElseWasNot() async {
        await failThePace { model.edit { $0.preferBus = false } }
        await assertStillNotSaved()
    }

    func testAnotherChoiceMadeAfterTheFailureDoesNotHideIt() async {
        await failThePace()
        model.edit { $0.preferBus = false }
        await assertStillNotSaved()
    }

    func testAnotherFavouriteSavedDoesNotHideTheOneThatWasNot() async {
        let save = "PUT /api/me/profile"
        FakeServer.reply(save, .init(status: 500, body: #"{"error":"no luck"}"#))
        model.edit { $0.addPlace(label: "Gym", to: "COM3") }
        await FakeServer.until("said") { model.message != nil }
        FakeServer.reply(save, .init(body: #"{"places":[{"key":"pool","label":"Pool","to":"UTOWN"}]}"#))
        model.edit { $0.addPlace(label: "Pool", to: "UTOWN") }
        await FakeServer.quiet()
        XCTAssertEqual(model.message?.hasPrefix(L("Not saved. %@", "No luck")), true, model.message ?? "")
    }

    func testTheSameChoiceSavedClearsTheFailure() async {
        FakeServer.reply("PUT /api/me/profile", .init(status: 500, body: #"{"error":"no luck"}"#))
        model.edit { $0.walkPace = "fast" }
        await FakeServer.until("said") { model.message != nil }
        FakeServer.reply("PUT /api/me/profile", .init(body: #"{"walkPace":"slow"}"#))
        model.edit { $0.walkPace = "slow" }
        await FakeServer.until("saved") { model.message == nil }
    }
}

@MainActor final class SettingsFeedbackTests: XCTestCase {
    private let send = "POST /api/me/feedback"
    private var note = ""

    override func setUp() async throws { await FakeServer.signIn() }

    override func tearDown() async throws { await FakeServer.signOut() }

    private func begin(_ typed: String) async -> Task<String?, Never> {
        note = typed
        FakeServer.hold(send)
        let box = Binding {
            self.note
        } set: {
            self.note = $0
        }
        let sending = Task { await SettingsFeedbackPane.send(box, with: SettingsModel.shared) }
        await FakeServer.until("the feedback is on its way") { FakeServer.waiting(send) == 1 }
        return sending
    }

    func testFeedbackThatWasSentLeavesTheBox() async {
        let sending = await begin("The map is slow ")
        FakeServer.release(send)
        let failure = await sending.value
        XCTAssertNil(failure)
        XCTAssertEqual(note, "")
        XCTAssertEqual(FakeServer.bodies.count, 1)
        XCTAssertTrue(FakeServer.bodies[0].contains(#""note":"The map is slow""#), FakeServer.bodies[0])
    }

    func testFeedbackTypedWhileTheLastIsSendingStays() async {
        let sending = await begin("The map is slow")
        note += "\nAnd COM3 is missing"
        FakeServer.release(send)
        let failure = await sending.value
        XCTAssertNil(failure)
        XCTAssertEqual(note, "And COM3 is missing", "only the first line was sent")
    }

    func testFeedbackChangedWhileItIsSendingStaysAsTyped() async {
        let sending = await begin("The map is slow")
        note = "The map is quick"
        FakeServer.release(send)
        let failure = await sending.value
        XCTAssertNil(failure)
        XCTAssertEqual(note, "The map is quick")
    }

    func testFeedbackThatCouldNotBeSentStays() async {
        let sending = await begin("The map is slow")
        FakeServer.fail(send, .notConnectedToInternet)
        FakeServer.release(send)
        let failure = await sending.value
        XCTAssertEqual(failure, L("Couldn't send. Try again."))
        XCTAssertEqual(note, "The map is slow")
    }
}

private final class Conflicts: @unchecked Sendable {
    private let lock = NSLock()
    private var left: Int

    init(_ n: Int) { left = n }

    func take() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard left > 0 else { return false }
        left -= 1
        return true
    }
}
