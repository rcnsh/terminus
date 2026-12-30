import CoreLocation
import XCTest

@testable import Terminus

private let nearbyLine = "GET /api/me/nearby"
private let (first, second) = ("first-token", "second-token")

@MainActor final class ReturnToTabsTests: XCTestCase {
    private let app = AppModel.shared
    private let nearby = NearbyTabModel.shared
    private let real = Locator.shared
    private let gps = FakeManager()

    override func setUp() async throws {
        app.clearLocal()
        gps.held = fix(ago: 5)
        Locator.shared = Locator(manager: gps, grace: .milliseconds(150), longest: .seconds(5))
        var replies = FakeServer.account
        replies[nearbyLine] = .init(body: #"{"stops":[{"stop":{"code":"PGP","name":"PGP"},"walkS":60,"board":[]}]}"#)
        FakeServer.start(replies)
        post(UIApplication.didBecomeActiveNotification)
        await FakeServer.untilNowIsUp { app.signedIn(token: first) }
        await FakeServer.quiet()
    }

    override func tearDown() async throws {
        for line in [nearbyLine, FakeServer.next] { FakeServer.release(line) }
        post(UIApplication.didBecomeActiveNotification)
        Locator.shared = real
        BusesModel.shared.clock = { Date() }
        nearby.clock = { Date() }
        app.tab = .now
        await FakeServer.signOut()
    }

    private func post(_ name: Notification.Name) { NotificationCenter.default.post(name: name, object: nil) }

    private func leave() async {
        post(UIApplication.willResignActiveNotification)
        post(UIApplication.didEnterBackgroundNotification)
        await FakeServer.quiet(for: 0.2)
        FakeServer.forget()
    }

    private func openNearby() async {
        app.showInBuses([], section: .nearby)
        await FakeServer.until("the stops") { nearby.stops != nil }
        await FakeServer.quiet()
        nearby.locationChanged()
    }

    func testInFrontFollowsTheSceneButForAReturn() {
        let front = InFront.shared
        XCTAssertTrue(front.open)
        post(UIApplication.willResignActiveNotification)
        XCTAssertFalse(front.open, "Control Centre")
        post(UIApplication.willEnterForegroundNotification)
        XCTAssertFalse(front.open, "a launch: no going away before it")
        post(UIApplication.didBecomeActiveNotification)
        XCTAssertTrue(front.open)
        post(UIApplication.didEnterBackgroundNotification)
        XCTAssertFalse(front.open)
        post(UIApplication.willEnterForegroundNotification)
        XCTAssertTrue(front.open, "a return, before the scene is active")
    }

    func testReplacingNearbyWithASplitPaneKeepsTheNewViewOnScreen() {
        let phone = UUID()
        let split = UUID()
        nearby.showing(true, in: phone)
        nearby.showing(true, in: split)
        nearby.showing(false, in: phone)
        XCTAssertTrue(nearby.onScreen)
        nearby.showing(false, in: split)
        XCTAssertFalse(nearby.onScreen)
    }

    func testBusLinksDuringWelcomeOrSetupDoNotSelectATabForLater() {
        let url = URL(string: "terminus://nearby")!
        app.needsSetup = true
        Links.open(url)
        XCTAssertEqual(app.tab, .now)
        app.clearLocal()
        Links.open(url)
        XCTAssertEqual(app.tab, .now)
    }

    func testNearbyLinkReplacesADetailWithoutOpeningOtherBoards() async {
        app.showInBuses([.stop("COM3")])
        await FakeServer.until("the board") { !BusesModel.shared.path.isEmpty }
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(nearbyLine).count, 0)
        Links.open(URL(string: "terminus://nearby")!)
        await FakeServer.until("the stops") { nearby.stops != nil }
        XCTAssertEqual(app.tab, .buses)
        XCTAssertEqual(BusesModel.shared.section, .nearby)
        XCTAssertTrue(BusesModel.shared.path.isEmpty)
        XCTAssertEqual(FakeServer.asked(FakeServer.lines).count, 0)
        XCTAssertEqual(FakeServer.asked(FakeServer.stops).count, 0)
    }

    func testNearbyIsAskedForBeforeTheSceneIsActiveAndOnce() async {
        await openNearby()
        await leave()
        post(UIApplication.willEnterForegroundNotification)
        await FakeServer.until("asked for") { FakeServer.asked(nearbyLine).count == 1 }
        post(UIApplication.didBecomeActiveNotification)
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(nearbyLine).count, 1)
        XCTAssertEqual(FakeServer.asked(FakeServer.next).count, 0)
    }

    func testNearbyAnsweredJustNowIsNotAskedForAgain() async {
        let now = Date()
        nearby.clock = { now }
        app.showInBuses([], section: .nearby)
        await FakeServer.until("the stops") { nearby.stops != nil }
        await FakeServer.quiet()
        await leave()
        post(UIApplication.willEnterForegroundNotification)
        post(UIApplication.didBecomeActiveNotification)
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(nearbyLine).count, 0)
    }

    func testNearbyThatMovedIsAskedForOnceMore() async {
        await openNearby()
        await leave()
        gps.held = fix(ago: 100)
        post(UIApplication.willEnterForegroundNotification)
        await FakeServer.until("asked for") { FakeServer.asked(nearbyLine).count == 1 }
        gps.arrive(fix(metresAway: 200))
        await FakeServer.until("asked again") { FakeServer.asked(nearbyLine).count == 2 }
        post(UIApplication.didBecomeActiveNotification)
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(nearbyLine).count, 2)
    }

    func testPinnedStopsAreAskedForBeforeTheSceneIsActiveAndOnce() async {
        FakeServer.reply(
            FakeServer.profile,
            .init(
                body: #"{"lang":"\#(Prefs.shared.lang)","clock":"\#(Prefs.shared.clock)","pinnedStops":["COM3"]}"#,
                headers: ["etag": "\"p2\""]))
        await BusesModel.shared.loadProfile()
        app.showInBuses([])
        await FakeServer.until("the pin's times") { FakeServer.asked(FakeServer.stops).count >= 1 }
        await FakeServer.quiet()
        await leave()
        BusesModel.shared.clock = { Date().addingTimeInterval(BusesModel.minGapS) }
        post(UIApplication.willEnterForegroundNotification)
        await FakeServer.until("asked for") { FakeServer.asked(FakeServer.stops).count == 1 }
        post(UIApplication.didBecomeActiveNotification)
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(FakeServer.stops).count, 1)
        XCTAssertEqual(FakeServer.asked(FakeServer.lines).count, 0)
        XCTAssertEqual(FakeServer.asked(nearbyLine).count, 0)
    }

    func testTheMapsBusesAreAskedForBeforeTheSceneIsActiveAndOnce() async {
        let buses = "GET /api/buses"
        FakeServer.reply(buses, .init(body: #"{"available":true,"buses":[]}"#))
        app.tab = .map
        MapModel.shared.show("D2")
        await FakeServer.until("the buses") { !FakeServer.asked(buses).isEmpty }
        await FakeServer.quiet()
        await leave()
        post(UIApplication.willEnterForegroundNotification)
        await FakeServer.until("asked for") { FakeServer.asked(buses).count == 1 }
        post(UIApplication.didBecomeActiveNotification)
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(buses).count, 1)
        MapModel.shared.home()
    }

    func testNearbysDeadRequestIsAskedAgain() async {
        await openNearby()
        FakeServer.hold(nearbyLine)
        FakeServer.forget()
        let before = Task { await nearby.load() }
        await FakeServer.until("asked") { FakeServer.asked(nearbyLine).count == 1 }
        await leave()
        FakeServer.reply(nearbyLine, .init(status: 500, body: "{}"))
        post(UIApplication.willEnterForegroundNotification)
        await FakeServer.whileHeld()
        FakeServer.release(nearbyLine)
        await before.value
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(nearbyLine).count, 1, "once more, after the one it joined failed")
    }

    func testNearbysEarlyReplyIsDroppedWhenTheKeychainHasChanged() async {
        await openNearby()
        await leave()
        FakeServer.hold(nearbyLine)
        post(UIApplication.willEnterForegroundNotification)
        await FakeServer.until("asked for") { FakeServer.asked(nearbyLine).count == 1 }
        TokenStore.save(second)
        FakeServer.release(nearbyLine)
        await FakeServer.until("the first account went") {
            nearby.stops == nil || FakeServer.asked(nearbyLine).contains { $0.token == second }
        }
        await FakeServer.quiet()
        XCTAssertEqual(TokenStore.read(), second)
        XCTAssertTrue(nearby.stops == nil || FakeServer.asked(nearbyLine).last?.token == second)
    }
}
