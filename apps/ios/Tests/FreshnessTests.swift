import Foundation
import Testing
import XCTest

@testable import Terminus

private func at(_ s: String) -> Date { parseISODate(s + "+08:00")! }

private func golden(_ name: String, failed: Bool = false) throws -> (NextAnswer, Date) {
    var a = try NextAnswer.decode(Data(contentsOf: fixtures.appendingPathComponent("answers/\(name).json")))
    a.refreshFailed = failed
    return (a, try #require(a.saidAt))
}

private struct Kept: KeptAnswer {
    var hasCard = true
    var saidAt: Date? = at("2026-10-07T23:50:00")
    var staleAt: Date?
    var rideEnds: Date?
    var refreshFailed = false
}

@Suite struct FreshnessTests {
    @Test func aCardGoesOldAtItsOwnMoment() {
        let a = Kept(staleAt: at("2026-10-07T23:55:00"))
        #expect(a.age(at: at("2026-10-07T23:54:59")) == .current)
        #expect(a.age(at: at("2026-10-07T23:55:00")) == .old)
        #expect(a.age(at: at("2026-10-07T23:59:59")) == .old)
        #expect(a.age(at: at("2026-10-08T00:00:00")) == .earlierDay)
    }

    @Test func midnightEndsACardWithNoMomentOfItsOwnOrALaterOne() {
        for staleAt in [nil, at("2026-10-08T06:00:00")] {
            let a = Kept(staleAt: staleAt)
            #expect(a.age(at: at("2026-10-07T23:59:59")) == .current)
            #expect(a.age(at: at("2026-10-08T00:00:00")) == .earlierDay)
        }
    }

    @Test func aRideAcrossMidnightLastsFifteenMinutesPastItsArrival() {
        let a = Kept(rideEnds: at("2026-10-08T00:05:00"))
        #expect(a.age(at: at("2026-10-08T00:19:59")) == .current)
        #expect(a.age(at: at("2026-10-08T00:20:00")) == .earlierDay)
        #expect(Kept(rideEnds: at("2026-10-07T23:30:00")).goneAt == at("2026-10-08T00:00:00"), "one that ended before midnight")
    }

    @Test func anAnswerWithoutACardIsOldAndOneWithoutATimeIsNeverYesterdays() {
        #expect(Kept(hasCard: false).age(at: at("2026-10-07T23:50:00")) == .old)
        #expect(Kept(saidAt: nil).age(at: at("2026-10-09T12:00:00")) == .current)
    }

    @Test func aFailedRefreshTakesLiveAwayAndLeavesTheAge() {
        let stale = at("2026-10-07T23:55:00")
        for (now, age) in [
            (stale - 1, Freshness.Age.current), (stale, .old), (at("2026-10-08T00:00:00"), .earlierDay),
        ] {
            for failed in [false, true] {
                let f = Kept(staleAt: stale, refreshFailed: failed).freshness(at: now)
                #expect(f == Freshness(age: age, refreshFailed: failed))
                #expect(f.saysLive(true) == (age == .current && !failed))
                #expect(!f.saysLive(false))
            }
        }
    }

    @Test func nowKeepsAFailedCardUntilItIsOldAndThenShowsTheDaysPlan() throws {
        let (a, now) = try golden("class-late", failed: true)
        let stale = try #require(a.staleAt)
        let json = #"{"date":"2026-08-27","items":[{"kind":"class","key":"k","label":"GEA1000","startsAt":"2026-08-27T03:00:00Z"}]}"#
        let day = try JSONDecoder().decode(DayPlan.self, from: Data(json.utf8))
        func shows(_ now: Date) -> NowShows {
            .of(nearby: false, answer: a, onPlan: true, paired: true, error: L("Offline"), loading: false, day: day, now: now)
        }
        guard case .journey = shows(now), case .journey = shows(stale - 1) else { return #expect(Bool(false), "the card left early") }
        #expect(shows(now).road(now: now).bus?.live == false)
        guard case .offline = shows(stale) else { return #expect(Bool(false), "an old card hid the day's plan") }
    }

    @Test func theRoadShowsALiveBusOnlyWhileItsCardIsTrusted() throws {
        for failed in [false, true] {
            let (trip, now) = try golden("class-late", failed: failed)
            let shows = NowShows.of(
                nearby: false, answer: trip, onPlan: true, paired: true, error: nil, loading: false, day: nil, now: now)
            #expect(shows.road(now: now).bus?.live == !failed)
            for name in ["class-late", "assumed-riding"] {
                let (a, now) = try golden(name, failed: failed)
                let f = WidgetFace.of(paired: true, mode: .timetable, answer: a, error: nil, offline: nil, now: now)
                #expect(f.road.bus?.live == !failed, "\(name)")
            }
        }
    }

    @Test func aRetryAfterAFailureDoesNotBringLiveBackToTheWidget() throws {
        func face(failed: Bool, _ error: String?) throws -> WidgetFace {
            let (a, now) = try golden("class-late", failed: failed)
            return WidgetFace.of(paired: true, mode: .timetable, answer: a, error: error, offline: nil, now: now)
        }
        #expect(try face(failed: false, WidgetFace.updating).pill?.good == true)
        #expect(try face(failed: true, WidgetFace.updating).pill == nil)
        #expect(try face(failed: true, nil).headline == face(failed: false, nil).headline)
    }

    @Test(arguments: ["class-late", "place", "zh/class-late", "zh/place"]) func speechSaysLiveOnlyWhenTheCardDoes(name: String) throws {
        let (fresh, now) = try golden(name)
        let (failed, _) = try golden(name, failed: true)
        let stale = try #require(fresh.staleAt)
        let live = Spoken.sentences(L("Live"))
        #expect(Spoken.summary(fresh, now: now).hasSuffix(live))
        #expect(!Spoken.summary(failed, now: now).contains(L("Live")))
        #expect(!Spoken.summary(fresh, now: stale).contains(L("Live")))
        let without = Spoken.summary(fresh, now: now).dropLast(live.count).trimmingCharacters(in: .whitespaces)
        #expect(Spoken.summary(failed, now: now) == without, "everything else is still said")
        let widget = Spoken.summary(fresh, now: now, problem: L("Offline"))
        #expect(!widget.contains(L("Live")) && widget.hasSuffix(Spoken.sentences(L("Offline"))))
        #expect(Spoken.summary(fresh, now: now, problem: WidgetFace.updating) == Spoken.summary(fresh, now: now))
    }

    @Test func speechCallsACardFromBeforeMidnightOldThoughItNamesNoMoment() throws {
        let data = try Data(contentsOf: fixtures.appendingPathComponent("answers/class-late.json"))
        var raw = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        var card = try #require(raw["card"] as? [String: Any])
        card["staleAt"] = nil
        raw["card"] = card
        let a = try NextAnswer.decode(JSONSerialization.data(withJSONObject: raw))
        let midnight = at("2026-08-28T00:00:00")
        #expect(!Spoken.summary(a, now: midnight - 1).contains(L("These times are old")))
        #expect(Spoken.summary(a, now: midnight).contains(L("These times are old")))
    }
}

@MainActor final class KeptFailureTests: XCTestCase {
    private let slot = "places.medium"
    private let home = WidgetMode.to(id: "place:home", label: "Home")

    override func setUp() async throws {
        AppModel.shared.clearLocal()
        await FakeServer.signIn()
    }

    override func tearDown() async throws {
        FakeServer.fail(FakeServer.next, nil)
        await FakeServer.signOut()
    }

    private func tapPlan(_ ago: TimeInterval) {
        Shared.defaults.set(Date(timeIntervalSinceNow: -ago), forKey: "widget.tapAsked")
    }

    func testTheKeptPlanRemembersAFailureThroughARetryAndAReopening() throws {
        WidgetStore.keep(try golden("class-late").0)
        XCTAssertEqual(WidgetStore.plan()?.0.refreshFailed, false)
        tapPlan(1)
        XCTAssertEqual(WidgetStore.error, WidgetFace.updating)
        XCTAssertEqual(WidgetStore.plan()?.0.refreshFailed, false)
        WidgetStore.failed(WidgetStore.checking(try XCTUnwrap(TokenStore.read())), saying: L("Offline"))
        XCTAssertEqual(WidgetStore.plan()?.0.refreshFailed, true)
        XCTAssertEqual(WidgetStore.error, WidgetFace.updating)
        XCTAssertEqual(WidgetStore.plan()?.0.refreshFailed, true)
        WidgetStore.keep(try golden("class-late").0)
        XCTAssertEqual(WidgetStore.plan()?.0.refreshFailed, false)
    }

    private func live() throws -> FakeServer.Reply {
        let data = try Data(contentsOf: fixtures.appendingPathComponent("answers/class-late.json"))
        var raw = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        var card = try XCTUnwrap(raw["card"] as? [String: Any])
        let iso = ISO8601DateFormatter()
        raw["asOf"] = iso.string(from: ServerClock.now)
        card["staleAt"] = iso.string(from: ServerClock.now.addingTimeInterval(600))
        raw["card"] = card
        return .init(body: String(decoding: try JSONSerialization.data(withJSONObject: raw), as: UTF8.self))
    }

    private func keepsLive(_ why: String, line: UInt = #line) {
        XCTAssertEqual(WidgetStore.plan()?.0.saysLive(at: ServerClock.now), true, why, line: line)
        XCTAssertNil(WidgetStore.error, why, line: line)
    }

    func testAFailureInTheOpenAppIsKnownWhenItIsReopenedWithoutTheWidgetsAskingMore() async throws {
        FakeServer.reply(FakeServer.next, try live())
        let app = AppModel.shared
        await app.load(restart: true)
        await FakeServer.quiet()
        XCTAssertEqual(AppModel().plan?.saysLive(at: ServerClock.now), true)
        FakeServer.fail(FakeServer.next, .notConnectedToInternet)
        await app.load(restart: true)
        await FakeServer.quiet()
        let reopened = try XCTUnwrap(AppModel().plan)
        XCTAssertFalse(reopened.isPast(at: ServerClock.now))
        XCTAssertFalse(reopened.saysLive(at: ServerClock.now))
        XCTAssertNil(WidgetStore.error)
        FakeServer.forget()
        _ = await WidgetStore.refreshPlan()
        XCTAssertEqual(FakeServer.asked(FakeServer.next).count, 0, "a recent answer is still reused")
        XCTAssertEqual(AppModel().plan?.refreshFailed, true)
        FakeServer.fail(FakeServer.next, nil)
        await app.load(restart: true)
        XCTAssertEqual(AppModel().plan?.saysLive(at: ServerClock.now), true)
    }

    private func countingRedraws() -> () -> [String] {
        let kinds = Mutex<[String]>([])
        let real = WidgetReload.reload
        WidgetReload.reload = { kind in kinds.withLock { $0.append(kind) } }
        addTeardownBlock { WidgetReload.reload = real }
        return { kinds.withLock { $0 } }
    }

    private func fetches(_ widget: String, slot: String?, at now: Date = Date()) async -> [String] {
        FakeServer.forget()
        await WidgetReload.refreshIfDue(widget: widget, slot: slot, now: now)
        return FakeServer.asked
    }

    func testTheWidgetsRedrawOnTheFirstFailureAndOnAnUnchangedRecovery() async throws {
        let redraws = countingRedraws()
        let both = ["next", "places"]
        FakeServer.reply(FakeServer.next, try live())
        let app = AppModel.shared
        for _ in 1...2 { await app.load(restart: true) }
        XCTAssertEqual(redraws(), [], "nothing failed")
        FakeServer.fail(FakeServer.next, .notConnectedToInternet)
        await app.load(restart: true)
        XCTAssertEqual(redraws(), both)
        await app.load(restart: true)
        XCTAssertEqual(redraws(), both, "still failed")
        FakeServer.fail(FakeServer.next, nil)
        await app.load(restart: true)
        XCTAssertEqual(WidgetStore.plan()?.0.refreshFailed, false)
        XCTAssertEqual(redraws(), both + both)
        await app.load(restart: true)
        XCTAssertEqual(redraws(), both + both)
        WidgetStore.failed(WidgetStore.checking(try XCTUnwrap(TokenStore.read())), saying: L("Offline"))
        _ = await TripSync.refresh(force: true)
        XCTAssertEqual(redraws(), both + both + both, "a background check recovers too")
    }

    private func isLive() -> Bool? { WidgetStore.plan()?.0.saysLive(at: ServerClock.now) }

    func testTheAppRedrawsTheWidgetsForAFailureSomethingElseStored() async throws {
        let redraws = countingRedraws()
        FakeServer.reply(FakeServer.next, try live())
        await AppModel.shared.load(restart: true)
        WidgetStore.failed(WidgetStore.checking(try XCTUnwrap(TokenStore.read())), saying: L("Offline"))
        XCTAssertEqual(redraws(), [], "a widget's own check reloads nothing")
        FakeServer.fail(FakeServer.next, .notConnectedToInternet)
        for _ in 1...2 {
            await AppModel.shared.load(restart: true)
            XCTAssertEqual(redraws(), ["next", "places"])
        }
    }

    func testTheAppRedrawsTheWidgetsForANewFailureAfterAWidgetsOwnAnswer() async throws {
        let redraws = countingRedraws()
        FakeServer.reply(FakeServer.next, try live())
        await AppModel.shared.load(restart: true)
        FakeServer.fail(FakeServer.next, .notConnectedToInternet)
        await AppModel.shared.load(restart: true)
        WidgetStore.keep(try NextAnswer.decode(Data(try live().body.utf8)))
        XCTAssertEqual(isLive(), true)
        await AppModel.shared.load(restart: true)
        XCTAssertEqual(isLive(), false)
        XCTAssertEqual(redraws(), ["next", "places", "next", "places"])
    }

    func testAPushThatCannotCheckTheCardRedrawsTheWidgetsWithoutAskingMore() async throws {
        let redraws = countingRedraws()
        WidgetStore.keep(try golden("class-late").0, at: Date(timeIntervalSinceNow: -3_600))
        FakeServer.fail(FakeServer.next, .notConnectedToInternet)
        for _ in 1...2 {
            let answer = await WidgetReload.checkPlan()
            XCTAssertNil(answer)
            XCTAssertEqual(redraws(), ["next", "places"])
        }
        let asked = await fetches("next.small", slot: nil)
        XCTAssertEqual(asked, [])
        FakeServer.fail(FakeServer.next, nil)
        let answer = await WidgetReload.checkPlan()
        XCTAssertNotNil(answer)
        XCTAssertNil(WidgetStore.drawnFailed)
        XCTAssertEqual(redraws(), ["next", "places"], "a push that is answered reloads them all")
    }

    func testABackgroundCheckRedrawsTheWidgetsAfterAFailureThatCameWhileItWaited() async throws {
        let redraws = countingRedraws()
        FakeServer.reply(FakeServer.next, try live())
        await AppModel.shared.load(restart: true)
        await FakeServer.quiet()
        FakeServer.hold(FakeServer.next)
        let refresh = Task { await TripSync.refresh(force: true) }
        await FakeServer.until("the push asks") { FakeServer.waiting(FakeServer.next) == 1 }
        let app = Task { await AppModel.shared.load(restart: true) }
        await FakeServer.until("the app asks") { FakeServer.waiting(FakeServer.next) == 2 }
        FakeServer.fail(FakeServer.next, .notConnectedToInternet)
        FakeServer.release(FakeServer.next, nth: 1)
        await app.value
        XCTAssertEqual(isLive(), false)
        XCTAssertEqual(redraws(), ["next", "places"])
        FakeServer.fail(FakeServer.next, nil)
        FakeServer.release(FakeServer.next)
        let refreshed = await refresh.value
        XCTAssertTrue(refreshed)
        XCTAssertEqual(isLive(), true)
        XCTAssertEqual(redraws(), ["next", "places", "next", "places"])
    }

    func testALateFailureDoesNotRedrawTheWidgets() async throws {
        let redraws = countingRedraws()
        FakeServer.hold(FakeServer.next)
        let asked = Task { await AppModel.shared.load(restart: true) }
        await FakeServer.until("asked") { FakeServer.waiting(FakeServer.next) == 1 }
        WidgetStore.keep(try NextAnswer.decode(Data(try live().body.utf8)))
        FakeServer.fail(FakeServer.next, .notConnectedToInternet)
        FakeServer.release(FakeServer.next)
        await asked.value
        XCTAssertEqual(redraws(), [])
    }

    func testARedrawAsksForNothingOncePerWidget() async throws {
        let redraws = countingRedraws()
        let nearby = "GET /api/me/nearby"
        FakeServer.reply(nearby, .init(body: #"{"stops":[]}"#))
        WidgetStore.saveLocation(lat: 1.2927, lon: 103.7803, acc: 10, at: Date())
        func allDue() throws {
            WidgetStore.keep(try golden("class-late").0, at: Date(timeIntervalSinceNow: -3_600))
            NearbyShared.forget()
            for (id, mode) in [("places.medium", home), ("places.large", .nearby)] {
                var s = WidgetStore.Slot()
                (s.mode, s.label, s.at) = (mode.id, mode.label, Date())
                WidgetStore.save(s, id)
            }
        }
        let widgets: [(String, String?, [String])] = [
            ("next.small", nil, [FakeServer.next]),
            ("next.large", "next.large", [FakeServer.next, nearby]),
            ("places.medium", "places.medium", [FakeServer.next, FakeServer.next]),
            ("places.large", "places.large", [FakeServer.next, nearby]),
        ]
        try allDue()
        WidgetReload.redrawPlans()
        XCTAssertEqual(redraws(), ["next", "places"])
        let now = Date()
        for (widget, slot, _) in widgets {
            for _ in 1...2 {
                let asked = await fetches(widget, slot: slot, at: now)
                XCTAssertEqual(asked, [], "\(widget), and another of its size")
            }
        }
        for (widget, slot, due) in widgets {
            try allDue()
            let asked = await fetches(widget, slot: slot, at: now.addingTimeInterval(WidgetStore.recent))
            XCTAssertEqual(asked, due, "\(widget) checks as usual the next time")
        }
    }

    func testARedrawThatNeverCameHoldsNothingBackForLong() {
        _ = countingRedraws()
        WidgetReload.redrawPlans()
        let now = Date()
        XCTAssertFalse(WidgetReload.isRedraw(of: "late", now: now.addingTimeInterval(WidgetTiming.minReload)))
        XCTAssertTrue(WidgetReload.isRedraw(of: "in time \(UUID())", now: now.addingTimeInterval(WidgetTiming.minReload - 1)))
        WidgetReload.redrawPlans()
        WidgetStore.forget()
        XCTAssertFalse(WidgetReload.isRedraw(of: "next account"))
    }

    func testAChangedCardAfterAFailureReloadsTheWidgetsAsUsual() async throws {
        let redraws = countingRedraws()
        FakeServer.reply(FakeServer.next, try live())
        await AppModel.shared.load(restart: true)
        FakeServer.fail(FakeServer.next, .notConnectedToInternet)
        await AppModel.shared.load(restart: true)
        XCTAssertEqual(redraws(), ["next", "places"])
        FakeServer.fail(FakeServer.next, nil)
        FakeServer.reply(FakeServer.next, .init(body: #"{"label":"R1","mode":"trip","places":[]}"#))
        await AppModel.shared.load(restart: true)
        XCTAssertEqual(redraws(), ["next", "places"])
        XCTAssertFalse(WidgetReload.isRedraw(of: "changed"))
    }

    func testReusingARecentAnswerNeitherClearsItsFailureNorMakesItNewer() async throws {
        let at = Date(timeIntervalSinceNow: -5)
        WidgetStore.keep(try NextAnswer.decode(Data(try live().body.utf8)), at: at)
        WidgetStore.failed(WidgetStore.checking(try XCTUnwrap(TokenStore.read())), saying: L("Offline"))
        tapPlan(1)
        FakeServer.forget()
        _ = await TripSync.refresh(force: false)
        let reused = await WidgetStore.refreshPlan()
        XCTAssertEqual(reused?.refreshFailed, true)
        XCTAssertEqual(FakeServer.asked(FakeServer.next).count, 0)
        XCTAssertEqual(try XCTUnwrap(WidgetStore.answerAt).timeIntervalSince(at), 0, accuracy: 0.001)
        XCTAssertEqual(WidgetStore.plan()?.0.refreshFailed, true)
        tapPlan(NearbyShared.longestTap)
        XCTAssertEqual(WidgetStore.error, L("Offline"), "it says again that it failed")
    }

    func testATappedPlanSaysUpdatingUntilItsReplyAndAsksOnce() async throws {
        let redraws = countingRedraws()
        let (all, realAll) = (Mutex(0), WidgetReload.redrawAll)
        WidgetReload.redrawAll = { all.withLock { $0 += 1 } }
        defer { WidgetReload.redrawAll = realAll }
        for fails in [true, false] {
            FakeServer.reply(FakeServer.next, try live())
            FakeServer.fail(FakeServer.next, fails ? .notConnectedToInternet : nil)
            FakeServer.hold(FakeServer.next)
            FakeServer.forget()
            let earlier = redraws().count
            let tap = Task { await WidgetStore.refreshTapped() }
            await FakeServer.until("asked") { FakeServer.waiting(FakeServer.next) == 1 }
            XCTAssertEqual(WidgetStore.error, WidgetFace.updating)
            XCTAssertEqual(redraws().count, earlier)
            FakeServer.release(FakeServer.next)
            await tap.value
            XCTAssertEqual(WidgetStore.error, fails ? L("Offline") : nil)
            XCTAssertEqual(Array(redraws()[earlier...]), ["next", "places"], "the other widgets stop saying it too")
            for widget in ["next.systemSmall", "places.systemMedium"] { await WidgetReload.refreshIfDue(widget: widget, slot: nil) }
            XCTAssertEqual(FakeServer.asked(FakeServer.next).count, 1)
        }
        XCTAssertEqual(all.withLock { $0 }, 2)
    }

    func testAnOlderRequestThatFailsLateLeavesANewerAnswerAlone() async throws {
        WidgetStore.keep(try NextAnswer.decode(Data(try live().body.utf8)), at: Date(timeIntervalSinceNow: -60))
        FakeServer.reply(FakeServer.next, try live())
        FakeServer.hold(FakeServer.next)
        let older = Task { await WidgetStore.refreshPlan(force: true) }
        await FakeServer.until("asked") { FakeServer.waiting(FakeServer.next) == 1 }
        let newer = Task { await WidgetStore.refreshPlan(force: true) }
        await FakeServer.until("asked again") { FakeServer.waiting(FakeServer.next) == 2 }
        FakeServer.release(FakeServer.next, nth: 1)
        _ = await newer.value
        FakeServer.fail(FakeServer.next, .notConnectedToInternet)
        FakeServer.release(FakeServer.next, nth: 0)
        _ = await older.value
        keepsLive("the widget's own newer answer")
    }

    func testTheAppsLateFailureLeavesAWidgetsNewerAnswerAlone() async throws {
        let app = AppModel.shared
        FakeServer.reply(FakeServer.next, try live())
        await app.load(restart: true)
        await FakeServer.quiet()
        FakeServer.hold(FakeServer.next)
        let asked = Task { await app.load(restart: true) }
        await FakeServer.until("asked") { FakeServer.waiting(FakeServer.next) == 1 }
        WidgetStore.keep(try NextAnswer.decode(Data(try live().body.utf8)))
        FakeServer.fail(FakeServer.next, .notConnectedToInternet)
        FakeServer.release(FakeServer.next)
        await asked.value
        XCTAssertEqual(app.plan?.refreshFailed, true)
        keepsLive("the widget's answer is newer than the app's request")
    }

    func testALateFailureLeavesAPressedCardAndTheNextAccountAlone() async throws {
        for next in ["press", "account"] {
            FakeServer.fail(FakeServer.next, nil)
            FakeServer.hold(FakeServer.next)
            let asked = Task { await WidgetStore.refreshPlan(force: true) }
            await FakeServer.until("asked") { FakeServer.waiting(FakeServer.next) == 1 }
            let kept = WidgetStore.answerAt
            let newer = Data(try live().body.utf8)
            if next == "press" { WidgetStore.keep(try NextAnswer.decode(newer)) } else { TokenStore.save("next-token") }
            Shared.lastAnswer = newer
            WidgetStore.answerAt = kept
            FakeServer.fail(FakeServer.next, .notConnectedToInternet)
            FakeServer.release(FakeServer.next)
            _ = await asked.value
            keepsLive(next)
        }
    }

    func testAPlacesWidgetRemembersAFailureThroughARetry() async {
        await WidgetStore.choose(home, slot: slot)
        XCTAssertEqual(WidgetStore.slot(slot).answer?.refreshFailed, false)
        FakeServer.fail(FakeServer.next, .notConnectedToInternet)
        await WidgetStore.fetch(slot: slot)
        XCTAssertEqual(WidgetStore.slot(slot).answer?.refreshFailed, true)
        FakeServer.fail(FakeServer.next, nil)
        FakeServer.hold(FakeServer.next)
        let again = Task { await WidgetStore.choose(home, slot: slot) }
        await FakeServer.until("asked again") { FakeServer.waiting(FakeServer.next) == 1 }
        XCTAssertEqual(WidgetStore.slot(slot).error, WidgetFace.updating)
        XCTAssertEqual(WidgetStore.slot(slot).answer?.refreshFailed, true)
        FakeServer.release(FakeServer.next)
        await again.value
        XCTAssertEqual(WidgetStore.slot(slot).answer?.refreshFailed, false)
    }

    func testAWidgetSavedByTheLastVersionKeepsItsPlace() throws {
        let old =
            #"{"mode":"place:home","label":"Home","error":"Offline","json":"\#(Data(#"{"label":"D2"}"#.utf8).base64EncodedString())"}"#
        let kept = try JSONDecoder().decode(WidgetStore.Slot.self, from: Data(old.utf8))
        XCTAssertEqual(kept.mode, "place:home")
        XCTAssertEqual(kept.answer?.refreshFailed, true)
    }
}
