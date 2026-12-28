import CoreLocation
import XCTest

@testable import Terminus

private let farM = 200.0

@MainActor class LocationWaitCase: XCTestCase {
    fileprivate var gps = FakeManager()
    fileprivate let app = AppModel.shared
    fileprivate let nearby = NearbyTabModel.shared
    private let real = Locator.shared
    fileprivate static let nearbyLine = "GET /api/me/nearby"

    override func setUp() async throws {
        app.clearLocal()
        var replies = FakeServer.account
        replies[Self.nearbyLine] = .init(body: #"{"stops":[{"stop":{"code":"PGP","name":"PGP"},"walkS":60,"board":[]}]}"#)
        await FakeServer.signIn(replies)
        locate()
    }

    override func tearDown() async throws {
        Locator.shared = real
        nearby.onScreen = false
        await FakeServer.signOut()
    }

    fileprivate func locate(grace: Duration = .milliseconds(150), longest: Duration = .milliseconds(2_000)) {
        gps = FakeManager()
        Locator.shared = Locator(manager: gps, grace: grace, longest: longest)
    }

    fileprivate func sent(_ line: String = FakeServer.next) -> [Double?] {
        latitudes(sentTo: line)
    }

    fileprivate func assertSent(_ metres: [Double?], on line: String = FakeServer.next, _ why: String, at row: UInt = #line) {
        let got = sent(line).map { $0.map { ($0 - pgp.lat) * 111_195 } }
        XCTAssertEqual(got.count, metres.count, why, line: row)
        for (g, m) in zip(got, metres) {
            XCTAssertEqual(g == nil, m == nil, why, line: row)
            if let g, let m { XCTAssertEqual(g, m, accuracy: 12, why, line: row) }
        }
    }
}

@MainActor final class CardWaitTests: LocationWaitCase {
    private func open(known: CLLocation?, then new: CLLocation?, finding: Bool, _ why: String, at ms: Int = 0) async {
        forgetTheDay()
        locate()
        gps.held = known
        await app.load()
        XCTAssertEqual(sent().count, 1, "asked at once: \(why)")
        XCTAssertEqual(app.finding, finding, why)
        if !finding { await FakeServer.until("the list is asked for beside it: \(why)") { !sent(FakeServer.day).isEmpty } }
        XCTAssertEqual(sent(FakeServer.day).count, finding ? 0 : 1, "beside it, or held: \(why)")
        try? await Task.sleep(for: .milliseconds(ms))
        if let new { gps.arrive(new) } else { gps.fail() }
        await FakeServer.quiet(for: 0.15)
        XCTAssertFalse(app.finding, "it says so no longer: \(why)")
    }

    func testAFreshPlaceIsUsedAlone() async {
        await open(known: fix(ago: 20), then: fix(metresAway: farM), finding: false, "fresh")
        assertSent([0], "fresh")
        XCTAssertEqual(gps.asked, 0)
    }

    func testAnOlderPlaceGoesAtOnceAndAgainOnlyIfItMoved() async {
        await open(known: fix(ago: 100), then: fix(metresAway: 30), finding: false, "still there")
        assertSent([0], "still there")
        XCTAssertEqual(gps.asked, 1)
        await open(known: fix(ago: 100), then: fix(metresAway: farM), finding: false, "moved")
        assertSent([0, farM], "moved")
        await open(known: fix(ago: 100), then: fix(metresAway: farM, acc: 500), finding: false, "a vague new one")
        assertSent([0], "a vague new one")
        await open(known: fix(ago: 100), then: nil, finding: false, "failed")
        assertSent([0], "failed")
    }

    func testAVaguePlaceIsReplacedWhereverTheNewOneIs() async {
        await open(known: fix(acc: 500, ago: 100), then: fix(metresAway: 10), finding: true, "vague")
        assertSent([0, 10], "vague")
    }

    func testNoPlaceIsAskedWithoutOneAndThenWithTheNewOne() async {
        await open(known: nil, then: fix(), finding: true, "none")
        assertSent([nil, 0], "none")
        await open(known: fix(ago: 3_600), then: fix(), finding: true, "an hour old")
        assertSent([nil, 0], "an hour old")
        await open(known: nil, then: nil, finding: true, "none, failed")
        assertSent([nil], "none, failed")
    }

    private func assertListAskedFromTheCardsPlace(_ metres: [Double?], _ why: String, at row: UInt = #line) {
        assertSent(metres, on: FakeServer.day, why, at: row)
        XCTAssertEqual(sent(FakeServer.day).last ?? -1, sent().last ?? -2, why, line: row)
    }

    private func forgetTheDay() {
        app.clearLocal()
        FakeServer.start(FakeServer.account)
        TokenStore.save("test-token")
        NotificationCenter.default.post(name: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil)
    }

    func testTheListIsAskedFromTheCardsPlace() async {
        await open(known: fix(ago: 100), then: fix(metresAway: farM), finding: false, "moved", at: 300)
        assertListAskedFromTheCardsPlace([0, farM], "again when it moved")
        await open(known: fix(ago: 100), then: fix(metresAway: 30), finding: false, "still there")
        assertListAskedFromTheCardsPlace([0], "once when it did not")
        await open(known: nil, then: fix(), finding: true, "none", at: 300)
        assertListAskedFromTheCardsPlace([0], "held for the fix")
        await open(known: fix(acc: 500, ago: 100), then: fix(metresAway: 10), finding: true, "vague")
        assertListAskedFromTheCardsPlace([10], "held for a better one")
        await open(known: nil, then: nil, finding: true, "failed")
        assertListAskedFromTheCardsPlace([nil], "alone when it fails")
    }

    func testAFixThatNeverComesStopsBeingLookedFor() async {
        locate(longest: .milliseconds(150))
        await app.load()
        XCTAssertTrue(app.finding)
        await FakeServer.until("it gives up") { !app.finding }
        assertSent([nil], "late")
        gps.arrive(fix())
        await FakeServer.quiet(for: 0.15)
        assertSent([nil], "too late to ask again")
    }

    func testTheListCatchesUpWhenAFixComesAfterTheLimit() async {
        forgetTheDay()
        locate(longest: .milliseconds(150))
        await app.load()
        await FakeServer.until("it gives up") { !app.finding }
        await FakeServer.quiet(for: 0.15)
        assertListAskedFromTheCardsPlace([nil], "without a place at the limit")
        gps.arrive(fix(acc: 500))
        await app.load(waiting: false)
        await FakeServer.quiet(for: 0.15)
        assertSent([nil], on: FakeServer.day, "a vague place is no better")
        gps.arrive(fix())
        await app.load(waiting: false)
        await FakeServer.quiet(for: 0.15)
        assertListAskedFromTheCardsPlace([nil, 0], "with the next refresh")
        await app.load(waiting: false)
        await FakeServer.quiet(for: 0.15)
        assertSent([nil, 0], on: FakeServer.day, "once")
        XCTAssertEqual(sent().count, 4)
    }

    func testTheListCatchesUpWhileTheOneWithoutAPlaceIsStillComing() async {
        forgetTheDay()
        locate(longest: .milliseconds(150))
        FakeServer.hold(FakeServer.day)
        await app.load()
        await FakeServer.until("asked without a place") { sent(FakeServer.day).count == 1 }
        gps.arrive(fix())
        await app.load(waiting: false)
        FakeServer.release(FakeServer.day)
        await FakeServer.until("asked again with one") { sent(FakeServer.day).count == 2 }
        await FakeServer.quiet(for: 0.15)
        assertListAskedFromTheCardsPlace([nil, 0], "beside the card with one")
    }

    func testAListThatFailsIsAskedAgainWithTheNextCard() async {
        forgetTheDay()
        gps.held = fix()
        await app.load()
        await FakeServer.quiet(for: 0.15)
        assertSent([0], on: FakeServer.day, "answered")
        var failing = FakeServer.account
        failing[FakeServer.day] = .init(status: 503, body: "{}")
        FakeServer.start(failing)
        await app.loadDay()
        assertSent([0], on: FakeServer.day, "failed")
        FakeServer.start(FakeServer.account)
        await app.load(waiting: false)
        await FakeServer.quiet(for: 0.15)
        assertSent([0], on: FakeServer.day, "asked again")
    }

    func testNotAllowedAsksOnceWithNothing() async {
        gps.permission = .denied
        Locator.shared = Locator(manager: gps)
        gps.held = fix()
        await app.load()
        assertSent([nil], "refused")
        XCTAssertFalse(app.finding)
        XCTAssertEqual(gps.asked, 0)
    }

    func testNowKeepsTheLocatorItOpenedWith() async {
        gps.permission = .denied
        Locator.shared = Locator(manager: gps)
        NotificationCenter.default.post(name: UIResponder.keyboardWillShowNotification, object: nil)
        await app.load()
        await FakeServer.quiet(for: 0.15)
        assertSent([nil], "the tabs redrawn with another locator ask nothing more")
    }

    func testAnAnswerForTheOldPlaceDoesNotReplaceTheNewOne() async {
        FakeServer.hold(FakeServer.next)
        let first = Task { await app.load() }
        await FakeServer.until("asked") { sent().count == 1 }
        gps.arrive(fix())
        await FakeServer.until("asked again") { sent().count == 2 }
        XCTAssertTrue(app.finding)
        FakeServer.release(FakeServer.next)
        await first.value
        await FakeServer.quiet(for: 0.15)
        assertSent([nil, 0], "no third")
        XCTAssertFalse(app.finding)
        XCTAssertFalse(app.loading)
    }

    func testWhatTheUserDoesDropsTheSecond() async {
        let acts: [(String, () -> Void)] = [
            ("a chip", { self.app.select(.place(key: "home")) }),
            ("leaving", { self.app.onScreen = false }),
            ("signing out", { self.app.clearLocal() }),
        ]
        for (what, act) in acts {
            if !app.paired { await FakeServer.signIn() }
            locate()
            app.target = .plan
            app.onScreen = true
            await app.load()
            XCTAssertTrue(app.finding, what)
            FakeServer.forget()
            act()
            await FakeServer.quiet(for: 0.1)
            XCTAssertEqual(app.finding, what == "a chip", "\(what): the chip looks for itself")
            gps.held = fix()
            gps.arrive(fix())
            await FakeServer.quiet(for: 0.2)
            let plan = FakeServer.asked(FakeServer.next).filter { $0.query?.contains("place=") != true }
            XCTAssertEqual(plan.count, 0, what)
        }
    }

    func testTheWidgetsKeepTheNewPlaceEvenWhenTheCardDoesNotMove() async throws {
        await open(known: fix(acc: 50, ago: 100), then: fix(metresAway: 30, acc: 10), finding: false, "still there")
        let kept = try XCTUnwrap(WidgetStore.location)
        XCTAssertEqual((kept.lat - pgp.lat) * 111_195, 30, accuracy: 12)
        XCTAssertLessThan(kept.acc ?? 999, 20)
    }

    func testABackgroundRefreshAsksOnceFromThePlaceLastKept() async {
        let today = OfflineDay.sgtDate(ServerClock.now)
        FakeServer.reply(FakeServer.day, .init(body: #"{"date":"\#(today)","items":[]}"#))
        await open(known: fix(), then: nil, finding: false, "opened")
        FakeServer.reply(FakeServer.day, .init(body: #"{"date":"\#(today)","items":[]}"#))
        gps.held = fix(metresAway: farM)
        FakeServer.forget()
        for _ in 1...3 { _ = await TripSync.refresh(force: true) }
        assertSent([0, farM, farM], "the place each answer before it left")
        XCTAssertLessThanOrEqual(sent(FakeServer.day).count, 1, "the hourly one")
    }

    func testAPollWaitsAndAsksOnce() async {
        gps.held = fix(ago: 100)
        let poll = Task { await app.load(waiting: false) }
        await FakeServer.until("looking") { gps.asked == 1 }
        XCTAssertEqual(sent().count, 0)
        gps.arrive(fix(metresAway: farM))
        await poll.value
        await FakeServer.quiet(for: 0.15)
        assertSent([farM], "the new place, once")
        XCTAssertFalse(app.finding)
    }

    func testAPullDuringAPollsWaitDoesNotWait() async {
        locate(grace: .seconds(5))
        gps.held = fix(ago: 100)
        let poll = Task { await app.load(waiting: false) }
        await FakeServer.until("looking") { gps.asked == 1 }
        await app.load()
        assertSent([0], "at once")
        gps.arrive(fix())
        await poll.value
        await FakeServer.quiet(for: 0.15)
        assertSent([0], "the poll asks nothing more")
        FakeServer.hold(FakeServer.next)
        let quiet = Task { await app.load(waiting: false) }
        await FakeServer.until("asked") { sent().count == 2 }
        let joined = Task { await app.load() }
        try? await Task.sleep(for: .milliseconds(100))
        FakeServer.release(FakeServer.next)
        await quiet.value
        await joined.value
        XCTAssertEqual(sent().count, 2, "a pull joins a poll already asked")
    }
}

@MainActor final class NearbyWaitTests: LocationWaitCase {
    override func setUp() async throws {
        try await super.setUp()
        nearby.onScreen = true
        FakeServer.forget()
    }

    func testAKnownPlaceIsAskedAtOnceAndAgainIfItMoved() async {
        gps.held = fix(ago: 100)
        await nearby.load()
        assertSent([0], on: Self.nearbyLine, "at once")
        XCTAssertFalse(nearby.finding)
        gps.arrive(fix(metresAway: farM))
        await FakeServer.quiet(for: 0.15)
        assertSent([0, farM], on: Self.nearbyLine, "moved")
    }

    func testNoPlaceWaitsALittleAndSaysSo() async {
        locate(grace: .milliseconds(1_000))
        let open = Task { await nearby.load() }
        await FakeServer.until("finding") { nearby.finding }
        assertSent([], on: Self.nearbyLine, "waits")
        gps.arrive(fix())
        await open.value
        await FakeServer.quiet(for: 0.15)
        assertSent([0], on: Self.nearbyLine, "one request")
        XCTAssertFalse(nearby.finding)
    }

    func testNoPlaceInTimeAsksWithoutOneAndOnceMoreWhenItLands() async {
        await nearby.load()
        assertSent([nil], on: Self.nearbyLine, "without")
        XCTAssertFalse(nearby.finding)
        gps.arrive(fix())
        await FakeServer.quiet(for: 0.15)
        assertSent([nil, 0], on: Self.nearbyLine, "with")
        gps.arrive(fix(metresAway: farM))
        await FakeServer.quiet(for: 0.15)
        assertSent([nil, 0], on: Self.nearbyLine, "no third")
    }

    func testAPlaceThatAgesWhileTheServerAnswersStillCounts() async {
        gps.held = fix(acc: 199)
        FakeServer.hold(Self.nearbyLine)
        let open = Task { await nearby.load() }
        await FakeServer.until("asked") { FakeServer.waiting(Self.nearbyLine) == 1 }
        try? await Task.sleep(for: .milliseconds(1_500))
        XCTAssertGreaterThan(gps.held?.acc ?? 0, 200.5)
        FakeServer.release(Self.nearbyLine)
        await open.value
        XCTAssertTrue(NearbyShared.placed)
    }

    func testTheOpenBoardsAreAskedForAgainWhenTheLanguageChanges() async {
        gps.held = fix()
        await nearby.load()
        nearby.languageChanged()
        await FakeServer.until("asked again") { sent(Self.nearbyLine).count == 2 }
        nearby.onScreen = false
        nearby.languageChanged()
        await FakeServer.quiet(for: 0.15)
        assertSent([0, 0], on: Self.nearbyLine, "only while they are open")
    }

    func testLeavingTheTabDropsTheSecond() async {
        await nearby.load()
        nearby.onScreen = false
        gps.arrive(fix())
        await FakeServer.quiet(for: 0.15)
        assertSent([nil], on: Self.nearbyLine, "left")
    }

    func testRefusedAsksAtOnceWithNothing() async {
        gps.permission = .denied
        Locator.shared = Locator(manager: gps, grace: .seconds(5))
        await nearby.load()
        assertSent([nil], on: Self.nearbyLine, "refused")
    }

    func testTheQuestionIsAskedOnOpeningAndNeverByAPoll() async {
        gps.permission = .notDetermined
        let locator = Locator(manager: gps)
        Locator.shared = locator
        let opened = Task { await locator.decide() }
        await FakeServer.until("asked") { gps.questions == 1 }
        await nearby.load(waiting: false)
        XCTAssertEqual(gps.questions, 1)
        locator.settle(.denied)
        await opened.value
        await locator.decide()
        XCTAssertEqual(gps.questions, 1)
    }
}
