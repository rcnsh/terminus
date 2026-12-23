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

    func testPlaceKeys() {
        XCTAssertEqual(placeKey("Gym", taken: []), "gym")
        XCTAssertEqual(placeKey("Gym", taken: ["gym"]), "gym-2")
        XCTAssertEqual(placeKey("Gym", taken: ["gym", "gym-2"]), "gym-3")
        XCTAssertEqual(placeKey("KR MRT!", taken: []), "kr-mrt")
        XCTAssertEqual(placeKey("咖啡", taken: []), "place")
        XCTAssertEqual(placeKey(String(repeating: "a", count: 40), taken: []).count, 24)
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
        XCTAssertNotNil(pairingQR("https://terminus.rcn.sh/pair?code=ABC123"))
    }

    @MainActor func testCardStyleSampleIsATripByBus() throws {
        let now = Date()
        let a = try XCTUnwrap(SettingsCardSample.answer(now))
        let j = try XCTUnwrap(a.card?.journey)
        XCTAssertEqual(j.bus?.svc, "D2")
        XCTAssertEqual(j.backup?.svc, "A1")
        XCTAssertTrue(j.live)
        XCTAssertEqual(JourneyText.leaveTime(a, j, now: now), L("%@ min", "4"))
        XCTAssertEqual(JourneyText.backup(a, j), L("Or %@ at %@ from %@", "A1", j.backup!.board, "PGP"))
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
}

private final class FakeProfileServer: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: [String: Any]
    private var tag = 1
    private(set) var puts: [[String: Any]] = []
    var refuse: (any Error)?

    init(_ profile: [String: Any]) { stored = profile }

    var wire: ProfileWire {
        ProfileWire(
            fetch: { _ in self.locked { (try! JSONSerialization.data(withJSONObject: self.stored), "\(self.tag)") } },
            save: { _, body, ifMatch in
                try self.locked {
                    if let e = self.refuse { throw e }
                    if let ifMatch, ifMatch != "\(self.tag)" { throw ApiError(status: 412, message: "changed") }
                    let p = try JSONSerialization.jsonObject(with: body) as! [String: Any]
                    self.puts.append(p)
                    self.stored = p
                    self.tag += 1
                    return (body, "\(self.tag)")
                }
            })
    }

    func changeElsewhere(_ key: String, _ value: Any) {
        locked {
            stored[key] = value
            tag += 1
        }
    }

    private func locked<T>(_ f: () throws -> T) rethrows -> T {
        lock.lock()
        defer { lock.unlock() }
        return try f()
    }
}

@MainActor final class ProfileSaverTests: XCTestCase {
    private func saver(_ server: FakeProfileServer) -> ProfileSaver {
        let s = ProfileSaver(wire: server.wire, wait: .milliseconds(20))
        s.token = { "t" }
        s.loaded(ProfileDoc(["walkPace": "normal", "homeWalkMin": 5]), tag: "1")
        return s
    }

    func testARunOfEditsIsOneSave() async {
        let server = FakeProfileServer(["walkPace": "normal", "homeWalkMin": 5])
        let s = saver(server)
        s.edit { $0.walkPace = "fast" }
        s.edit { $0.homeWalkMin = 8 }
        XCTAssertEqual(s.doc?.walkPace, "fast")
        try? await Task.sleep(for: .milliseconds(60))
        await s.flush()
        XCTAssertEqual(server.puts.count, 1)
        XCTAssertEqual(server.puts.first?["homeWalkMin"] as? Int, 8)
        XCTAssertFalse(s.saving)
    }

    func testAChangeElsewhereIsKeptAndTheEditsRedoneOnIt() async {
        let server = FakeProfileServer(["walkPace": "normal", "homeWalkMin": 5])
        let s = saver(server)
        server.changeElsewhere("clock", "24")
        s.edit { $0.walkPace = "slow" }
        await s.flush()
        XCTAssertEqual(server.puts.count, 1)
        XCTAssertEqual(server.puts.first?["clock"] as? String, "24")
        XCTAssertEqual(s.doc?.walkPace, "slow")
        XCTAssertEqual(s.doc?.clock, "24")
    }

    func testARefusalPutsBackTheSavedProfileAndSaysWhy() async {
        let server = FakeProfileServer(["walkPace": "normal", "homeWalkMin": 5])
        server.refuse = ApiError(status: 400, message: "walkPace is not allowed")
        let s = saver(server)
        var said: [String] = []
        s.say = { said.append($0) }
        s.edit { $0.walkPace = "fast" }
        await s.flush()
        XCTAssertEqual(s.doc?.walkPace, "normal")
        XCTAssertEqual(said.count, 1)
        XCTAssertTrue(said.first?.contains("walkPace is not allowed") == true)
    }

    func testAnEditWhileSavingIsSavedNextOnWhatWasSaved() async {
        let server = FakeProfileServer(["walkPace": "normal", "homeWalkMin": 5])
        let s = saver(server)
        s.edit { $0.walkPace = "fast" }
        s.sendNow()
        s.edit { $0.homeWalkMin = 9 }
        XCTAssertEqual(s.doc?.walkPace, "fast")
        XCTAssertEqual(s.doc?.homeWalkMin, 9)
        try? await Task.sleep(for: .milliseconds(60))
        await s.flush()
        XCTAssertEqual(server.puts.count, 2)
        XCTAssertEqual(server.puts.last?["walkPace"] as? String, "fast")
        XCTAssertEqual(server.puts.last?["homeWalkMin"] as? Int, 9)
    }

    func testTwoChangesElsewhereInARowStillSave() async {
        let server = FakeProfileServer(["walkPace": "normal", "homeWalkMin": 5])
        let base = server.wire
        let racing = Conflicts(1)
        let wire = ProfileWire(
            fetch: { t in
                let r = try await base.fetch(t)
                if racing.take() { server.changeElsewhere("clock", "24") }
                return r
            },
            save: base.save)
        let s = ProfileSaver(wire: wire, wait: .milliseconds(20))
        s.token = { "t" }
        s.loaded(ProfileDoc(["walkPace": "normal", "homeWalkMin": 5]), tag: "1")
        var said: [String] = []
        s.say = { said.append($0) }
        server.changeElsewhere("dayStartMin", 420)
        s.edit { $0.walkPace = "slow" }
        await s.flush()
        XCTAssertEqual(server.puts.count, 1)
        XCTAssertEqual(s.doc?.walkPace, "slow")
        XCTAssertEqual(s.doc?.clock, "24")
        XCTAssertTrue(said.isEmpty)
    }

    private func slowSaver(_ server: FakeProfileServer, _ gate: SaveGate, slowAfter: Duration = .seconds(1)) -> ProfileSaver {
        let base = server.wire
        let wire = ProfileWire(
            fetch: base.fetch,
            save: { t, d, m in
                try await gate.pass()
                return try await base.save(t, d, m)
            })
        let s = ProfileSaver(wire: wire, wait: .milliseconds(80), slowAfter: slowAfter)
        s.token = { "t" }
        s.loaded(ProfileDoc(["walkPace": "normal", "homeWalkMin": 5]), tag: "1")
        return s
    }

    private func losingReplies(_ server: FakeProfileServer, _ lost: Conflicts, fetches: Conflicts = Conflicts(0)) -> ProfileSaver {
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
        let s = ProfileSaver(wire: wire, wait: .milliseconds(20))
        s.token = { "t" }
        s.loaded(ProfileDoc(["walkPace": "normal", "homeWalkMin": 5]), tag: "1")
        return s
    }

    func testASaveWhoseReplyIsLostIsSaved() async {
        let server = FakeProfileServer(["walkPace": "normal", "homeWalkMin": 5])
        let s = losingReplies(server, Conflicts(1))
        var said: [ProfileSaver.Progress] = []
        s.progress = { said.append($0) }
        s.edit { $0.homeWalkMin += 1 }
        await s.flush()
        XCTAssertEqual(s.doc?.homeWalkMin, 6)
        XCTAssertEqual(said, [.saved])
        XCTAssertEqual(server.puts.count, 1)
    }

    func testASaveWhoseReplyIsCutPartwayIsSaved() async {
        let server = FakeProfileServer(["walkPace": "normal", "homeWalkMin": 5])
        let base = server.wire
        let s = ProfileSaver(
            wire: ProfileWire(fetch: base.fetch, save: { (try await base.save($0, $1, $2).0.prefix(5), nil) }), wait: .milliseconds(20))
        s.token = { "t" }
        s.loaded(ProfileDoc(["walkPace": "normal", "homeWalkMin": 5]), tag: "1")
        var said: [ProfileSaver.Progress] = []
        s.progress = { said.append($0) }
        s.edit { $0.homeWalkMin += 1 }
        await s.flush()
        XCTAssertEqual(said, [.saved])
        XCTAssertEqual(s.doc?.homeWalkMin, 6)
    }

    func testATapAfterALostReplyCountsOnce() async {
        let server = FakeProfileServer(["walkPace": "normal", "homeWalkMin": 5])
        let s = losingReplies(server, Conflicts(1), fetches: Conflicts(1))
        var said: [String] = []
        s.say = { said.append($0) }
        s.edit { $0.homeWalkMin += 1 }
        await s.flush()
        XCTAssertEqual(said.count, 1, "nobody can tell yet")
        XCTAssertEqual(s.doc?.homeWalkMin, 5)
        s.edit { $0.homeWalkMin += 1 }
        await s.flush()
        XCTAssertEqual(server.puts.compactMap { $0["homeWalkMin"] as? Int }, [6])
        XCTAssertEqual(s.doc?.homeWalkMin, 6)
    }

    func testAnUnsentSaveIsStillNotSaved() async {
        let server = FakeProfileServer(["walkPace": "normal", "homeWalkMin": 5])
        server.refuse = URLError(.networkConnectionLost)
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
        let server = FakeProfileServer(["walkPace": "normal", "homeWalkMin": 5])
        let s = saver(server)
        s.edit { $0.walkPace = "fast" }
        s.token = { "someone-else" }
        await s.flush()
        XCTAssertEqual(server.puts.count, 0)
        XCTAssertEqual(s.doc?.walkPace, "normal")
        XCTAssertFalse(s.saving)
    }

    func testTenTapsMakeTwoSavesAndTheLastWins() async {
        let server = FakeProfileServer(["walkPace": "normal", "homeWalkMin": 5])
        let gate = SaveGate(open: false)
        let s = slowSaver(server, gate)
        var said: [ProfileSaver.Progress] = []
        s.progress = { said.append($0) }
        for i in 1...10 { s.edit(as: .whole) { $0.homeWalkMin = i } }
        await gate.open()
        await s.flush()
        XCTAssertEqual(server.puts.compactMap { $0["homeWalkMin"] as? Int }, [1, 10])
        XCTAssertEqual(said, [.saved], "once, after the last")
    }

    func testATapIsSentAtOnceAndAStepperWaits() async {
        let server = FakeProfileServer(["walkPace": "normal", "homeWalkMin": 5])
        let gate = SaveGate()
        let s = slowSaver(server, gate)
        s.edit(as: .partOfRun) { $0.homeWalkMin = 6 }
        s.edit(as: .partOfRun) { $0.homeWalkMin = 7 }
        try? await Task.sleep(for: .milliseconds(30))
        XCTAssertEqual(server.puts.count, 0)
        s.edit(as: .whole) { $0.walkPace = "fast" }
        try? await Task.sleep(for: .milliseconds(30))
        XCTAssertEqual(server.puts.count, 1, "and takes what was waiting")
        XCTAssertEqual(server.puts.first?["homeWalkMin"] as? Int, 7)
        try? await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(server.puts.count, 1)
    }

    func testAFailurePutsBackOnlyWhatFailed() async {
        let server = FakeProfileServer(["walkPace": "normal", "homeWalkMin": 5])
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
        XCTAssertEqual(server.puts.count, 1)
        XCTAssertEqual(server.puts.last?["homeWalkMin"] as? Int, 9)
    }

    func testASlowSaveSaysSoAndTheAppsOwnEditsSayNothing() async {
        let server = FakeProfileServer(["walkPace": "normal", "homeWalkMin": 5])
        let gate = SaveGate(open: false)
        let s = slowSaver(server, gate, slowAfter: .milliseconds(40))
        var said: [ProfileSaver.Progress] = []
        s.progress = { said.append($0) }
        s.edit(as: .whole) { $0.walkPace = "fast" }
        try? await Task.sleep(for: .milliseconds(120))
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

@MainActor final class SavedToastTests: XCTestCase {
    private let model = SettingsModel.shared

    override func setUp() async throws {
        var replies = FakeServer.account
        replies["PUT /api/me/profile"] = replies[FakeServer.profile]
        await FakeServer.signIn(replies)
        await model.refresh()
        model.dismissMessage()
    }

    override func tearDown() async throws { await FakeServer.signOut() }

    func testAChangeSaysSaved() async {
        model.edit { $0.walkPace = "fast" }
        await FakeServer.until("saved") { model.message != nil }
        XCTAssertEqual(model.message, L("Saved"))
        XCTAssertEqual(model.messageS, 2)
    }

    func testAMessageWithUndoStays() async {
        model.edit { $0.addPlace(label: "Gym", to: "COM3") }
        await FakeServer.until("saved") { model.message != nil }
        model.dismissMessage()
        model.say("Gym removed", undo: {})
        FakeServer.forget()
        model.edit { $0.walkPace = "fast" }
        await FakeServer.until("sent") { FakeServer.asked.contains("PUT /api/me/profile") }
        await FakeServer.quiet()
        XCTAssertEqual(model.message, "Gym removed")
        XCTAssertNotNil(model.undo)
    }

    func testAFailureStaysFourSeconds() async {
        FakeServer.reply("PUT /api/me/profile", .init(status: 500, body: #"{"error":"no luck"}"#))
        model.edit { $0.walkPace = "fast" }
        await FakeServer.until("said") { model.message != nil }
        XCTAssertTrue(model.message?.hasPrefix(L("Not saved. %@", "No luck")) == true, model.message ?? "")
        XCTAssertEqual(model.messageS, 4)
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

    func testALaterSaveTakesTheFailuresPlace() async {
        FakeServer.reply("PUT /api/me/profile", .init(status: 500, body: #"{"error":"no luck"}"#))
        model.edit { $0.walkPace = "fast" }
        await FakeServer.until("said") { model.message != nil }
        FakeServer.reply("PUT /api/me/profile", .init(body: #"{"walkPace":"slow"}"#))
        model.edit { $0.walkPace = "slow" }
        await FakeServer.until("saved") { model.message == L("Saved") }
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
