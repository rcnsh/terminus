import Foundation
import Testing

@testable import Terminus

private var token: String { FakeServer.token }
private let fixtures = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../fixtures/answers")
    .standardized
private let staleAt = parseISODate("2026-08-27T01:06:30Z")!

private func golden(_ name: String) throws -> Data { try Data(contentsOf: fixtures.appendingPathComponent("\(name).json")) }

private func names(_ dir: URL) -> [String] { ((try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []).sorted() }

extension TokenStoreTests {
    @MainActor private func reopened(at now: Date, next: String? = "class-bus", day: String? = "day", skew: TimeInterval = 0) throws
        -> AppModel
    {
        #expect(TokenStore.write(token))
        if let next { Kept.save(.next, try golden(next), for: token, skew: skew, now: now.addingTimeInterval(-60)) }
        if let day { Kept.save(.day, try golden(day), for: token, skew: skew, now: now.addingTimeInterval(-60)) }
        let app = AppModel(snapshot: true)
        app.paired = true
        app.showKept(now: now)
        return app
    }

    private func done() {
        _ = TokenStore.write(nil)
        try? FileManager.default.removeItem(at: dir)
    }

    @MainActor @Test func aCardStillGoodIsShownAsNormalOnReopening() throws {
        defer { done() }
        let app = try reopened(at: staleAt.addingTimeInterval(-1))
        #expect(app.shown?.card?.title == "R2 · 09:06" && !app.isOld(app.shown, at: app.clock))
        #expect(app.today?.items.isEmpty == false)
        #expect(app.shown?.raw != nil)
        #expect(app.planDue(at: app.clock), "the first refresh always asks")
    }

    @MainActor @Test func offHoursShowTheDayStartWithoutAnExtraStatus() throws {
        let app = AppModel(snapshot: true)
        let answer = try JSONDecoder().decode(NextAnswer.self, from: golden("rest"))
        app.clock = parseISODate("2026-08-27T01:00:00Z")!
        let lines = Header(model: app).lines(answer, resting: true, offline: nil, now: app.clock)
        #expect(lines.head == "Off hours")
        #expect(lines.big == "Day starts 10:00")
        #expect(lines.status == nil)
    }

    @MainActor @Test func anOldCardFromTodayIsShownMarkedOldAndSaysNothingInTheMenuBar() throws {
        defer { done() }
        let app = try reopened(at: staleAt.addingTimeInterval(1))
        #expect(app.shown != nil && app.isOld(app.shown, at: app.clock))
        #expect(app.menuTitle(at: app.clock) == nil)
        #expect(app.updated == staleAt.addingTimeInterval(-59))
    }

    @MainActor @Test func aKeptAnswerStillGoodPutsItsTextInTheMenuBarAtOnce() throws {
        defer { done() }
        let app = try reopened(at: staleAt.addingTimeInterval(-300))
        #expect(app.planKept && app.menuTitle(at: app.clock) == "Leave ~09:36")
        #expect(app.menuTitle(at: staleAt) == nil)
    }

    @MainActor @Test func aCardAndADayFromAnEarlierDayAreNotShown() throws {
        defer { done() }
        let app = try reopened(at: parseISODate("2026-08-27T16:00:00Z")!)
        #expect(app.shown == nil && app.today == nil && app.updated == nil)
    }

    @MainActor @Test func openingThePopoverTheNextDayDropsYesterdaysCard() throws {
        defer { done() }
        let app = try reopened(at: staleAt.addingTimeInterval(-1))
        app.forgetEarlierDays(now: parseISODate("2026-08-27T15:59:59Z")!)
        #expect(app.shown != nil)
        app.forgetEarlierDays(now: parseISODate("2026-08-27T16:00:01Z")!)
        #expect(app.shown == nil && app.today == nil)
    }

    @MainActor @Test func theClocksSkewIsKeptWithTheAnswer() throws {
        defer {
            ServerClock.start(skew: 0)
            done()
        }
        _ = try reopened(at: staleAt, skew: -600)
        #expect(ServerClock.skew == -600)
        #expect(Kept.read(.next, as: NextAnswer.self, for: token)?.skew == -600)
        let macTenMinutesFast = staleAt.addingTimeInterval(-60 + 600)
        let a = try #require(Kept.read(.next, as: NextAnswer.self, for: token)?.body)
        #expect(a.isPast(at: macTenMinutesFast))
        #expect(!a.isPast(at: ServerClock.now(local: macTenMinutesFast, skew: -600)))
    }

    @MainActor @Test func theFilesArePrivateToThisUserAndStayOutOfBackups() throws {
        defer { done() }
        _ = try reopened(at: staleAt)
        #expect(names(dir) == ["day.json", "device-token", "next.json"])
        for kind in Kept.Kind.allCases {
            let mode = try FileManager.default.attributesOfItem(atPath: kind.file.path)[.posixPermissions] as? NSNumber
            #expect(mode?.intValue == 0o600, "\(kind)")
            #expect(try kind.file.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true, "\(kind)")
        }
    }

    @MainActor @Test func theTokenGoingOrChangingDeletesWhatWasKept() throws {
        defer { done() }
        _ = try reopened(at: staleAt)
        try Data("half".utf8).write(to: dir.appendingPathComponent(".next.json-\(UUID().uuidString)"))
        #expect(TokenStore.write("someone-else"))
        #expect(names(dir) == ["device-token"])
        _ = try reopened(at: staleAt)
        #expect(TokenStore.write(nil))
        #expect(names(dir) == [])
    }

    @MainActor @Test func anAnswerToATokenNoLongerHeldIsNotKept() throws {
        defer { done() }
        #expect(TokenStore.write("someone-else"))
        Kept.save(.next, try golden("class-bus"), for: token)
        #expect(names(dir) == ["device-token"])
        #expect(TokenStore.write(nil))
        Kept.save(.next, try golden("class-bus"), for: token)
        #expect(names(dir) == [])
    }

    @MainActor @Test func whatIsKeptIsReadOnlyForTheAccountItNames() throws {
        defer { done() }
        _ = try reopened(at: staleAt)
        for (reader, kept) in [(token, true), ("someone-else", false)] {
            #expect((Kept.read(.next, as: NextAnswer.self, for: reader) != nil) == kept)
            #expect((Kept.read(.day, as: DayPlan.self, for: reader) != nil) == kept)
        }
    }

    @MainActor @Test func whatIsKeptInAnotherLanguageIsNotShown() throws {
        defer { done() }
        _ = try reopened(at: staleAt)
        Lang.snapshotTable = [:]
        defer { Lang.snapshotTable = nil }
        #expect(Kept.read(.next, as: NextAnswer.self, for: token) == nil)
    }

    @MainActor @Test func aFreshAnswerIsKeptAndSigningOutRemovesItFromTheScreenAndTheDisk() async {
        let app = await launched()
        defer { quit(app) }
        await until { app.plan != nil && app.day != nil }
        #expect(names(dir) == ["day.json", "device-token", "next.json"])
        app.unpair()
        await until { !app.paired }
        #expect(app.shown == nil && app.day == nil && app.updated == nil && !app.paired)
        await until { names(dir) == [] }
        #expect(FakeServer.asked.contains("/api/auth/logout") && names(dir) == [])
    }

    @MainActor @Test func deletingTheAccountDeletesWhatWasKept() async {
        let app = await launched()
        defer { quit(app) }
        await until { app.plan != nil && app.day != nil }
        app.deleteData()
        await until { !app.paired }
        #expect(names(dir) == [])
        #expect(app.shown == nil && app.day == nil)
    }

    @MainActor @Test func aRefusedTokenDeletesWhatWasKept() async {
        let app = await launched()
        defer { quit(app) }
        await until { app.plan != nil && app.day != nil }
        FakeServer.answer("/api/me/next", status: 401)
        await app.refresh()
        await until { !app.paired }
        #expect(!app.paired && app.signedOutReason != nil)
        #expect(names(dir) == [])
        #expect(app.shown == nil && app.day == nil)
    }

    @MainActor @Test func anAnswerOnItsWayWhenYouSignOutIsNotKept() async {
        let app = await launched(holding: ["/api/me/next", "/api/me/day"])
        defer { quit(app) }
        await until { FakeServer.asked.contains("/api/me/next") && FakeServer.asked.contains("/api/me/day") }
        app.unpair()
        await until { !app.paired }
        FakeServer.release("/api/me/next")
        FakeServer.release("/api/me/day")
        await until { FakeServer.asked.contains("/api/auth/logout") }
        try? await Task.sleep(for: .milliseconds(200))
        #expect(names(dir) == [])
        #expect(app.plan == nil && app.day == nil)
    }

    @MainActor @Test(arguments: [Target.plan, .place(key: "mrt")]) func aCardThatArrivesGoesOldOnTimeNotAtTheNextTick(_ target: Target)
        async throws
    {
        let app = await launched()
        defer { quit(app) }
        app.startClock()
        await until { app.plan != nil && app.day != nil && !app.loading }
        try await Task.sleep(for: .milliseconds(100))
        let card = { (s: Double) in
            #"{"label":"D2","mode":"trip","places":[{"key":"mrt","label":"KR MRT"}],"card":{"title":"D2","glance":"D2 09:09","staleAt":"\#(ISO8601DateFormatter().string(from: ServerClock.now.addingTimeInterval(s)))"}}"#
        }
        FakeServer.answer("/api/me/next", to: token, with: card(2))
        app.target = target
        await app.refresh()
        app.clock = ServerClock.now
        #expect(!app.isOld(app.shown, at: app.clock))
        #expect(target != .plan || app.menuTitle(at: app.clock) == "D2 09:09")
        await until(within: 10) { app.isOld(app.shown, at: app.clock) }
        #expect(app.isOld(app.shown, at: app.clock) && app.menuTitle(at: app.clock) == nil)
    }

    @MainActor @Test func aFailedRefreshLeavesTheOldCardWithItsReason() async throws {
        #expect(TokenStore.write(token))
        Kept.save(.next, try golden("class-bus"), for: token, now: staleAt)
        FakeServer.start()
        FakeServer.answer("/api/me/next", status: 500)
        let app = AppModel(snapshot: true)
        defer { quit(app) }
        app.paired = true
        app.showKept(now: staleAt)
        await app.refresh()
        #expect(app.shown != nil && app.planKept && app.error != nil)
        #expect(app.offlinePick(at: staleAt) == nil)
        app.day = try JSONDecoder().decode(DayPlan.self, from: golden("day"))
        #expect(app.offlinePick(at: staleAt) != nil)
        FakeServer.answer("/api/me/next", status: 200)
        await app.refresh()
        #expect(!app.planKept && app.error == nil)
    }
}

@MainActor @Test func anOldCardKeepsItsTitleAndSaysNothingAboutNow() throws {
    let app = AppModel(snapshot: true)
    let header = Header(model: app)
    let expected = [
        "riding": ("Next class · GEA1000 @ UTown", "On the R2"), "arrived": ("COM 3", "You're here"),
        "class-started": ("Next class · GEA1000 @ UTown", "Leave by 09:00"), "rest": ("Off hours", "Day starts 10:00"),
        "free": ("Today", "No campus trips today"), "last-bus-warning": ("Heading home", "D2 · 22:44"),
    ]
    app.updated = parseISODate("2026-08-27T15:29:00Z")
    let night = parseISODate("2026-08-27T15:30:00Z")!
    app.clock = night
    for (name, (head, title)) in expected {
        let a = try JSONDecoder().decode(NextAnswer.self, from: Data(contentsOf: fixtures.appendingPathComponent("\(name).json")))
        #expect(app.isOld(a, at: night), "\(name)")
        let l = header.lines(a, resting: false, offline: nil, now: night)
        #expect(l.head == head, "\(name)")
        #expect(l.big == title, "\(name)")
        #expect(l.dimmed, "\(name)")
        let asOf = try #require(a.asOf.flatMap(parseISODate))
        #expect(l.status?.text == "Updated \(campusTime(asOf))", "\(name)")
    }
}

@MainActor @Test func theClockCatchesUpAsTheCardOnScreenGetsOld() throws {
    let app = AppModel(snapshot: true)
    app.answers = [.place(key: "mrt"): try JSONDecoder().decode(NextAnswer.self, from: golden("place"))]
    let stale = app.answers[.place(key: "mrt")]!.staleAt!
    #expect(app.untilOld(at: stale.addingTimeInterval(-5)) == 30)
    app.target = .place(key: "mrt")
    #expect(abs(app.untilOld(at: stale.addingTimeInterval(-5)) - 5.1) < 0.01)
    #expect(app.untilOld(at: stale.addingTimeInterval(-300)) == 30)
    #expect(app.untilOld(at: stale) == 30)
}

@Test func anOldCardShowsNoNoticeAndNoWarning() throws {
    var o = try #require(try JSONSerialization.jsonObject(with: golden("last-bus-warning")) as? [String: Any])
    var card = try #require(o["card"] as? [String: Any])
    card["notice"] = "Live times are down"
    o["card"] = card
    let a = try JSONDecoder().decode(NextAnswer.self, from: JSONSerialization.data(withJSONObject: o))
    #expect(AnswerDetail.alerts(a, old: false) == ("Live times are down", "Last D2 from PGP in 20 min"))
    #expect(AnswerDetail.alerts(a, old: true) == (nil, nil))
}

@MainActor @Test func aRideAcrossMidnightStaysUntilItHasArrived() throws {
    let data = try golden("riding")
    var raw = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    var card = try #require(raw["card"] as? [String: Any])
    var ride = try #require(card["ride"] as? [String: Any])
    (ride["board"], ride["arrive"]) = ("2026-08-27T15:45:00Z", "2026-08-27T16:05:00Z")
    (card["ride"], card["staleAt"], card["nextChangeAt"]) = (ride, "2026-08-27T16:10:00Z", nil)
    (raw["card"], raw["asOf"], raw["refreshAt"]) = (card, "2026-08-27T15:50:00Z", nil)
    let app = AppModel(snapshot: true)
    app.answers = [.plan: try JSONDecoder().decode(NextAnswer.self, from: JSONSerialization.data(withJSONObject: raw))]
    let on = try #require(parseISODate("2026-08-27T16:03:00Z"))
    app.forgetEarlierDays(now: on)
    #expect(app.plan?.isPast(at: on) == false)
    let over = try #require(parseISODate("2026-08-27T16:20:00Z"))
    #expect(app.untilOld(at: over.addingTimeInterval(-5)) < 6)
    app.forgetEarlierDays(now: over)
    #expect(app.plan == nil)
}

@MainActor @Test func anEarlierDaysFavouriteIsNotShownThoughThePlanIsTodays() throws {
    let app = AppModel(snapshot: true)
    let tomorrows = String(decoding: try golden("class-bus"), as: UTF8.self).replacingOccurrences(of: "2026-08-27", with: "2026-08-28")
    let favourite = Target.place(key: "mrt")
    app.answers = [
        .plan: try JSONDecoder().decode(NextAnswer.self, from: Data(tomorrows.utf8)),
        favourite: try JSONDecoder().decode(NextAnswer.self, from: golden("place")),
    ]
    app.target = favourite
    app.forgetEarlierDays(now: try #require(parseISODate("2026-08-27T15:59:59Z")))
    #expect(app.shown != nil)
    app.forgetEarlierDays(now: try #require(parseISODate("2026-08-28T01:00:30Z")))
    #expect(app.shown == nil && app.plan != nil)
}
