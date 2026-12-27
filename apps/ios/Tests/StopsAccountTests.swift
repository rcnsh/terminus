import CoreLocation
import XCTest

@testable import Terminus

private let (first, second) = ("first-token", "second-token")

@MainActor final class StopsAccountTests: XCTestCase {
    private let app = AppModel.shared
    private let map = MapModel.shared
    private let stops = BusesModel.shared
    private let real = Locator.shared
    private let gps = FakeManager()

    override func setUp() async throws {
        TokenStore.keychain = .init()
        app.clearLocal()
        gps.held = fix(ago: 5)
        Locator.shared = Locator(manager: gps, grace: .milliseconds(150), longest: .seconds(5))
        var all = FakeServer.account
        all[FakeServer.profile] = profile(pins: ["COM3"], "a1")
        all[FakeServer.stops] = pinned("Stop of A")
        FakeServer.start(all)
        post(UIApplication.didBecomeActiveNotification)
        await FakeServer.untilNowIsUp { app.signedIn(token: first, anonymous: false, email: "a@u.nus.edu") }
        await FakeServer.until("the first card") { app.plan != nil && map.profile != nil && !app.loading }
        await FakeServer.quiet()
        FakeServer.forget()
    }

    override func tearDown() async throws {
        TokenStore.keychain = .init()
        for line in [FakeServer.profile, FakeServer.next, FakeServer.stops, FakeServer.lines] { FakeServer.release(line) }
        post(UIApplication.didBecomeActiveNotification)
        Locator.shared = real
        app.tab = .now
        await FakeServer.signOut()
    }

    private func post(_ name: Notification.Name) { NotificationCenter.default.post(name: name, object: nil) }

    private func pinned(_ name: String) -> FakeServer.Reply {
        .init(body: #"{"stops":[{"stop":{"code":"COM3","name":"\#(name)"},"walkS":60,"board":[]}]}"#)
    }

    private func profile(pins: [String] = [], _ tag: String?) -> FakeServer.Reply {
        let pinned = pins.map { "\"\($0)\"" }.joined(separator: ",")
        return .init(
            body:
                #"{"lang":"\#(Prefs.shared.lang)","clock":"\#(Prefs.shared.clock)","places":[],"pinnedStops":[\#(pinned)]}"#,
            headers: tag.map { ["etag": "\"\($0)\""] } ?? [:])
    }

    private func beB(needsSetup: Bool = false) {
        FakeServer.reply(FakeServer.stops, pinned("Stop of B"))
        FakeServer.reply(FakeServer.profile, profile(pins: [], "b1"))
        app.signedIn(token: second, anonymous: false, email: "b@u.nus.edu", needsSetup: needsSetup)
    }

    private func holdPins() async {
        await stops.loadProfile()
        XCTAssertEqual(stops.pins, ["COM3"])
        FakeServer.hold(FakeServer.stops)
        Task { await stops.refreshPinned(force: true) }
        await FakeServer.until("the pin is asked for") { FakeServer.asked(FakeServer.stops).count == 1 }
    }

    private func pins(_ code: String, savedElsewhere saved: [String]) async throws -> [String] {
        let save = "PUT /api/me/profile"
        FakeServer.reply(FakeServer.profile, profile(pins: saved, "a2"))
        FakeServer.reply(save, profile(pins: saved, "a3"))
        stops.togglePin(code)
        await FakeServer.quiet()
        guard let body = FakeServer.asked(save).last?.body else { return saved }
        return try XCTUnwrap(ProfileDoc(data: Data(body.utf8))?.json["pinnedStops"] as? [String])
    }

    func testAPinTappedOnStaysOnWhenAnotherDevicePinnedItFirst() async throws {
        await stops.loadProfile()
        XCTAssertEqual(stops.pins, ["COM3"])
        let sent = try await pins("PGP", savedElsewhere: ["COM3", "PGP"])
        XCTAssertEqual(sent, ["COM3", "PGP"])
        XCTAssertEqual(stops.pins, ["COM3", "PGP"])
    }

    func testAPinTappedOffStaysOffWhenAnotherDeviceUnpinnedItFirst() async throws {
        await stops.loadProfile()
        let sent = try await pins("COM3", savedElsewhere: [])
        XCTAssertEqual(sent, [])
        XCTAssertEqual(stops.pins, [])
    }

    func testStopsPinsDroppedAfterSignInAsAnother() async {
        await holdPins()
        beB(needsSetup: true)
        FakeServer.release(FakeServer.stops)
        await FakeServer.quiet()
        XCTAssertNil(stops.pinned["COM3"])
        XCTAssertEqual(stops.pins, [])
        XCTAssertEqual(stops.pinsState, .loading)
    }

    func testStopsPinsDroppedWhenOnlyTheKeychainChanged() async {
        await holdPins()
        TokenStore.save(second)
        FakeServer.reply(FakeServer.profile, profile(pins: [], "b1"))
        FakeServer.release(FakeServer.stops)
        await FakeServer.quiet()
        XCTAssertNil(stops.pinned["COM3"])
        XCTAssertEqual(stops.pins, [])
        XCTAssertEqual(TokenStore.read(), second)
    }

    func testStopsPinsDroppedThereAndBack() async {
        await holdPins()
        beB(needsSetup: true)
        app.signedIn(token: first, anonymous: false, email: "a@u.nus.edu", needsSetup: true)
        FakeServer.release(FakeServer.stops)
        await FakeServer.quiet()
        XCTAssertNil(stops.pinned["COM3"])
    }

    func testStopsPinsDroppedAfterSigningOutAndAfterTheTokenVanished() async {
        await holdPins()
        TokenStore.clear()
        FakeServer.release(FakeServer.stops)
        await FakeServer.quiet()
        XCTAssertFalse(app.paired)
        XCTAssertNil(stops.pinned["COM3"])
        XCTAssertEqual(stops.pins, [])
    }

    func testStopsLinesDroppedWhenOnlyTheKeychainChanged() async {
        FakeServer.hold(FakeServer.lines)
        Task { await stops.refreshLines() }
        await FakeServer.until("asked") { FakeServer.asked(FakeServer.lines).count >= 1 }
        TokenStore.save(second)
        FakeServer.release(FakeServer.lines)
        await FakeServer.quiet()
        XCTAssertTrue(stops.lineCounts.isEmpty)
    }
}
