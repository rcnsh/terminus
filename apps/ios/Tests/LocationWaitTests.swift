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

    fileprivate func forgetTheDay() {
        app.clearLocal()
        FakeServer.start(FakeServer.account)
        TokenStore.save("test-token")
        NotificationCenter.default.post(name: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil)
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

}

@MainActor final class NearbyWaitTests: LocationWaitCase {
    override func setUp() async throws {
        try await super.setUp()
        nearby.onScreen = true
        FakeServer.forget()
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
        nearby.onScreen = true
        gps.arrive(fix())
        await FakeServer.quiet(for: 0.15)
        assertSent([nil], on: Self.nearbyLine, "left, even when back before the fix")
    }

    func testReturningAfterPermissionChangedWhileAnotherListWasOpen() async {
        Locator.shared.settle(.denied)
        await nearby.load()
        nearby.onScreen = false
        gps.held = fix()
        Locator.shared.settle(.authorizedWhenInUse)
        nearby.onScreen = true
        let polling = Task { await nearby.poll() }
        defer { polling.cancel() }
        await FakeServer.until("asked again despite recent home stops") { self.sent(Self.nearbyLine).count == 2 }
        assertSent([nil, 0], on: Self.nearbyLine, "granted while away")
    }

    func testNearbyWaitsForABetterFixBeforeUsingHomeStops() async {
        gps.held = fix(acc: 800, ago: 5)
        let opening = Task { await nearby.load() }
        await FakeServer.until("asked for a better fix") { self.gps.asked == 1 }
        gps.arrive(fix())
        await opening.value
        assertSent([0], on: Self.nearbyLine, "used the better fix")
    }

    func testReturningAfterALateFixRefreshesHomeStopsWithoutWaitingForTheNextPoll() async {
        await nearby.load()
        nearby.onScreen = false
        gps.arrive(fix())
        await FakeServer.quiet(for: 0.15)
        assertSent([nil], on: Self.nearbyLine, "hidden")
        nearby.onScreen = true
        let polling = Task { await nearby.poll() }
        defer { polling.cancel() }
        await FakeServer.until("asked from the new place") { self.sent(Self.nearbyLine).count == 2 }
        assertSent([nil, 0], on: Self.nearbyLine, "back on Nearby")
    }

    func testABoardAskedForOffScreenIsNotAskedForAgain() async {
        nearby.onScreen = false
        await nearby.load()
        gps.arrive(fix())
        await FakeServer.quiet(for: 0.15)
        assertSent([nil], on: Self.nearbyLine, "nobody is looking")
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

@MainActor final class NearbyOriginTests: LocationWaitCase {
    private func golden(_ name: String) throws -> FakeServer.Reply {
        .init(body: try String(contentsOf: fixtures.appendingPathComponent("answers/\(name).json"), encoding: .utf8))
    }

    private func load() async throws -> Task<Void, Never> {
        let before = FakeServer.waiting(Self.nearbyLine)
        FakeServer.hold(Self.nearbyLine)
        let load = Task { await nearby.load(restart: true) }
        await FakeServer.until("asked") { FakeServer.waiting(Self.nearbyLine) > before }
        return load
    }

    func testTheHomeLabelStaysUntilTheStopsForThePlaceArrive() async throws {
        nearby.onScreen = true
        FakeServer.reply(Self.nearbyLine, try golden("nearby-home"))
        await nearby.load(restart: true)
        XCTAssertEqual(nearby.home?.text, "Near home · PGP")
        XCTAssertEqual(nearby.stops?.map(\.walkS), [nil, nil])
        gps.held = fix()
        let placed = try await load()
        XCTAssertNotNil(nearby.home, "a fix alone does not clear the label")
        FakeServer.reply(Self.nearbyLine, try golden("nearby-list"))
        FakeServer.release(Self.nearbyLine)
        await placed.value
        XCTAssertNil(nearby.home)
        XCTAssertEqual(nearby.stops?.map(\.walkS), [235, 300])
    }

    func testLiveStopsWithoutAnOriginClaimNoWalk() async throws {
        nearby.onScreen = true
        gps.held = fix()
        var old = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(try golden("nearby-list").body.utf8)) as? [String: Any])
        old["origin"] = nil
        FakeServer.reply(Self.nearbyLine, .init(body: String(decoding: try JSONSerialization.data(withJSONObject: old), as: UTF8.self)))
        await nearby.load(restart: true)
        XCTAssertNil(nearby.home)
        XCTAssertEqual(nearby.stops?.map(\.walkS), [nil, nil])
    }

    func testAFixThatWearsOutIsLeftOutAndACoarseOneIsSent() async {
        XCTAssertFalse(fix(ago: 140).isWornOut)
        XCTAssertTrue(fix(ago: 180).isWornOut)
        XCTAssertFalse(fix(acc: 3_000, ago: 180).isWornOut)
        gps.held = fix(ago: 180)
        await nearby.load(restart: true)
        XCTAssertEqual(latitudes(sentTo: Self.nearbyLine).last, .some(nil))
    }

    func testACoarseFixAlreadyHeldIsSentWhenTheWaitForABetterOneRunsOut() async {
        gps.held = fix(acc: 3_000, ago: 180)
        nearby.onScreen = true
        await nearby.load(waiting: false)
        assertSent([0], on: Self.nearbyLine, "a refresh")
        await nearby.load()
        assertSent([0, 0], on: Self.nearbyLine, "an opening")
        gps.arrive(fix(metresAway: 300))
        await FakeServer.until("asked again for the better one") { sent(Self.nearbyLine).count == 3 }
        assertSent([0, 0, 300], on: Self.nearbyLine, "a better fix after the wait")
    }

    func testAFirstCoarseFixThatComesLateIsSentByTheNextRefresh() async {
        nearby.onScreen = true
        await nearby.load()
        gps.arrive(fix(acc: 3_000))
        await FakeServer.quiet(for: 0.15)
        assertSent([nil], on: Self.nearbyLine, "not asked again for it")
        await nearby.load(waiting: false)
        assertSent([nil, 0], on: Self.nearbyLine, "the next refresh")
    }

    func testAFailedReplyKeepsTheLabelWithItsStops() async throws {
        FakeServer.reply(Self.nearbyLine, try golden("nearby-home"))
        await nearby.load(restart: true)
        gps.held = fix()
        FakeServer.reply(Self.nearbyLine, .init(status: 500, body: "{}"))
        await nearby.load(restart: true)
        XCTAssertNotNil(nearby.home)
        XCTAssertEqual(nearby.stops?.map(\.walkS), [nil, nil])
    }
}

@MainActor final class RequestSequenceTests: LocationWaitCase {
    private static let signal = "POST /api/me/signal"

    private func open() {
        forgetTheDay()
        FakeServer.reply(Self.signal, FakeServer.account[FakeServer.next]!)
        locate()
    }

    private func assertAsked(card: [Double?], list: [Double?], _ why: String, at row: UInt = #line) async {
        await FakeServer.quiet(for: 0.2)
        assertSent(card, "the card: \(why)", at: row)
        assertSent(list, on: FakeServer.day, "the list: \(why)", at: row)
    }

    func testALaunchWithAPlaceAsksOnce() async {
        open()
        gps.held = fix(ago: 20)
        await app.load()
        await assertAsked(card: [0], list: [0], "a fresh place")
        XCTAssertEqual(gps.asked, 0, "and no fix is asked for")
        open()
        gps.held = fix(ago: 100)
        await app.load()
        gps.arrive(fix(metresAway: 30))
        await assertAsked(card: [0], list: [0], "an older one that held")
        open()
        gps.held = fix(ago: 100)
        await app.load()
        gps.arrive(fix(metresAway: farM))
        await assertAsked(card: [0, farM], list: [0, farM], "an older one that moved")
    }

    func testALaunchWithoutAPlaceAsksAgainWhenTheFixLands() async {
        open()
        await app.load()
        gps.arrive(fix())
        await assertAsked(card: [nil, 0], list: [0], "the list waits for the fix")
    }

    func testARefreshNobodyWaitsForAsksOnce() async {
        open()
        gps.held = fix(ago: 100)
        let poll = Task { await app.load(waiting: false) }
        await FakeServer.until("looking") { gps.asked == 1 }
        gps.arrive(fix(metresAway: farM))
        await poll.value
        await assertAsked(card: [farM], list: [farM], "after the fix")
        gps.held = fix(metresAway: farM, ago: 100)
        await app.load(waiting: false)
        await assertAsked(card: [farM, farM], list: [farM], "and once at the limit of the wait")
    }

    func testAPullAsksAtOnceAndJoinsARefreshAlreadyAsked() async {
        open()
        gps.held = fix(ago: 100)
        let pulled = await app.pull()
        XCTAssertEqual(pulled, .updated)
        gps.arrive(fix(metresAway: 30))
        await assertAsked(card: [0], list: [0], "at once")
        let again = await app.pull()
        XCTAssertEqual(again, .upToDate(nextInS: nil))
        await assertAsked(card: [0], list: [0], "nothing so soon")
    }

    func testAPressDuringTheSecondAskLeavesItUnasked() async {
        open()
        await app.load()
        XCTAssertTrue(app.finding)
        app.signal(CardAction(id: "skipped", label: "Not going", trip: "class:1"))
        XCTAssertFalse(app.finding)
        await FakeServer.until("pressed") { !app.signalling }
        gps.arrive(fix())
        await assertAsked(card: [nil], list: [nil], "the press brings its own list")
        XCTAssertEqual(FakeServer.asked(Self.signal).count, 1)
    }

    func testNearbyOpenedLeftAndReopenedAsksOnceEachTime() async {
        open()
        FakeServer.reply(Self.nearbyLine, .init(body: #"{"stops":[{"stop":{"code":"PGP","name":"PGP"},"walkS":60,"board":[]}]}"#))
        nearby.onScreen = true
        await nearby.load()
        nearby.onScreen = false
        gps.arrive(fix())
        await FakeServer.quiet(for: 0.2)
        assertSent([nil], on: Self.nearbyLine, "left before the fix")
        nearby.onScreen = true
        await nearby.load()
        await FakeServer.quiet(for: 0.2)
        assertSent([nil, 0], on: Self.nearbyLine, "reopened with the place")
        gps.arrive(fix(metresAway: farM))
        await FakeServer.quiet(for: 0.2)
        assertSent([nil, 0], on: Self.nearbyLine, "a fresh place is not followed")
    }
}
