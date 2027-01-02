import CoreLocation
import SwiftUI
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
        await FakeServer.untilNowIsUp { app.signedIn(token: first) }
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
        app.signedIn(token: second, needsSetup: needsSetup)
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

    private func pinWhileAsking() async {
        let save = "PUT /api/me/profile"
        FakeServer.reply(save, profile(pins: ["COM3", "PGP"], "a2"))
        FakeServer.hold(FakeServer.profile)
        Task { await stops.loadProfile() }
        await FakeServer.until("the profile is asked for") { FakeServer.waiting(FakeServer.profile) == 1 }
        stops.togglePin("PGP")
        await FakeServer.until("the pin reads the profile") { FakeServer.waiting(FakeServer.profile) == 2 }
    }

    func testAProfileAskedForBeforeAPinIsTappedDoesNotUndoIt() async {
        for saveFirst in [true, false] {
            FakeServer.reply(FakeServer.profile, profile(pins: ["COM3"], "a1"))
            await stops.loadProfile()
            XCTAssertEqual(stops.pins, ["COM3"])
            await pinWhileAsking()
            FakeServer.release(FakeServer.profile, nth: saveFirst ? 1 : 0)
            await FakeServer.quiet()
            XCTAssertEqual(stops.pins, ["COM3", "PGP"], "save first: \(saveFirst)")
            FakeServer.release(FakeServer.profile)
            await FakeServer.quiet()
            XCTAssertEqual(stops.pins, ["COM3", "PGP"], "save first: \(saveFirst), then the other")
        }
    }

    func testAPinThatFailsBeforeThePinsCameAsksForThemAgain() async {
        beB(needsSetup: true)
        await FakeServer.quiet()
        FakeServer.reply(FakeServer.profile, profile(pins: ["UTOWN"], "b1"))
        stops.sync()
        XCTAssertEqual(stops.pinsState, .loading)
        await pinWhileAsking()
        FakeServer.reply("PUT /api/me/profile", .init(status: 500))
        FakeServer.release(FakeServer.profile, nth: 0)
        await FakeServer.quiet()
        XCTAssertEqual(stops.pinsState, .loading, "the pins shown are only the one tapped")
        FakeServer.release(FakeServer.profile)
        await FakeServer.until("the pins") { stops.pinsState == .ready }
        XCTAssertEqual(stops.pins, ["UTOWN"])
    }

    func testASecondPinThatFailsBeforeThePinsCameAsksForThemAgain() async {
        let save = "PUT /api/me/profile"
        beB(needsSetup: true)
        await FakeServer.quiet()
        FakeServer.reply(FakeServer.profile, profile(pins: ["UTOWN"], "b1"))
        stops.sync()
        FakeServer.hold(save)
        defer { FakeServer.release(save) }
        stops.togglePin("COM3")
        stops.togglePin("PGP")
        await FakeServer.until("both are sent") { FakeServer.waiting(save) == 2 }
        FakeServer.reply(save, profile(pins: ["UTOWN", "COM3"], "b2"))
        FakeServer.release(save, nth: 0)
        await FakeServer.quiet()
        XCTAssertEqual(stops.pinsState, .loading, "the pins shown are only the ones tapped")
        FakeServer.reply(FakeServer.profile, profile(pins: ["UTOWN", "COM3"], "b2"))
        FakeServer.reply(save, .init(status: 500))
        FakeServer.release(save)
        await FakeServer.until("the pins") { stops.pins.contains("UTOWN") }
        XCTAssertEqual(stops.pins, ["UTOWN", "COM3"])
        XCTAssertEqual(stops.pinsState, .ready)
    }

    func testTheReplyToOnePinDoesNotUndoTheNext() async {
        let save = "PUT /api/me/profile"
        await stops.loadProfile()
        FakeServer.hold(save)
        defer { FakeServer.release(save) }
        FakeServer.reply(save, profile(pins: ["COM3", "PGP"], "a2"))
        stops.togglePin("PGP")
        await FakeServer.until("the first is sent") { FakeServer.waiting(save) == 1 }
        stops.togglePin("UTOWN")
        await FakeServer.until("the second is sent") { FakeServer.waiting(save) == 2 }
        FakeServer.release(save, nth: 0)
        await FakeServer.quiet()
        XCTAssertEqual(stops.pins, ["COM3", "PGP", "UTOWN"])
        FakeServer.reply(save, profile(pins: ["COM3", "PGP", "UTOWN"], "a3"))
        FakeServer.reply(FakeServer.profile, profile(pins: ["COM3", "PGP", "UTOWN"], "a3"))
        FakeServer.release(save)
        await FakeServer.quiet()
        XCTAssertEqual(stops.pins, ["COM3", "PGP", "UTOWN"])
    }

    func testTheReplyToAnEarlierPinArrivingLastDoesNotUndoTheNext() async {
        let save = "PUT /api/me/profile"
        await stops.loadProfile()
        FakeServer.hold(save)
        defer { FakeServer.release(save) }
        stops.togglePin("PGP")
        await FakeServer.until("the first is sent") { FakeServer.waiting(save) == 1 }
        stops.togglePin("UTOWN")
        await FakeServer.until("the second is sent") { FakeServer.waiting(save) == 2 }
        FakeServer.reply(FakeServer.profile, profile(pins: ["COM3", "PGP", "UTOWN", "KR"], "a3"))
        FakeServer.reply(save, profile(pins: ["COM3", "PGP", "UTOWN", "KR"], "a3"))
        FakeServer.release(save, nth: 1)
        await FakeServer.quiet()
        FakeServer.reply(save, profile(pins: ["COM3", "PGP"], "a2"))
        FakeServer.release(save)
        await FakeServer.quiet()
        XCTAssertEqual(stops.pins, ["COM3", "PGP", "UTOWN", "KR"], "with the pin another device added")
    }

    func testALineIsUnavailableOnlyWhenTheServerDoesNotKnowIt() async {
        let line = "GET /api/line"
        let key = BusesModel.lineKey("D2", nil)
        FakeServer.fail(line, .notConnectedToInternet)
        await stops.refreshLine("D2", from: nil, force: true)
        XCTAssertEqual(stops.lineFailed[key], .unreached)
        FakeServer.fail(line, nil)
        FakeServer.reply(line, .init(status: 400, body: #"{"error":"unknown service"}"#))
        await stops.refreshLine("D2", from: nil, force: true)
        XCTAssertEqual(stops.lineFailed[key], .unknown)
        FakeServer.reply(line, .init(status: 503, body: #"{"error":"busy"}"#))
        await stops.refreshLine("D2", from: nil, force: true)
        XCTAssertEqual(stops.lineFailed[key], .unreached)
        XCTAssertNotEqual(LineFailure.unknown.words, LineFailure.unreached.words)
    }

    func testAServicePageLeavesYourStopOnlyForTheWordsThatItStopped() async throws {
        let line = "GET /api/line"
        defer { FakeServer.release(line) }
        await stops.loadCampus()
        let seq = try XCTUnwrap(stops.campus?.routes["D2"]?.seq)
        let listed = seq.map { #"{"code":"\#($0)","name":"\#($0)","services":[]}"# }.joined(separator: ",")
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        func moved(_ quality: String, row: String, at here: Int) async throws -> CGFloat {
            FakeServer.hold(line)
            FakeServer.reply(
                line,
                .init(
                    body: """
                        {"svc":"D2","stops":[\(listed)],"buses":[],"running":false,"stopped":"ended","quality":"\(quality)","available":true,
                        "stop":{"code":"\(seq[here])","index":\(here),"row":\(row)}}
                        """))
            let window = UIWindow(windowScene: scene)
            window.rootViewController = UIHostingController(
                rootView: NavigationStack { BusLinePage(svc: "D2", from: seq[here]) }.environment(stops).environment(app))
            window.makeKeyAndVisible()
            defer { window.isHidden = true }
            var scroll: UIScrollView? { scrollView(window) }
            func down() -> CGFloat { scroll.map { $0.contentOffset.y + $0.adjustedContentInset.top } ?? 0 }
            func settle() async throws {
                var last = -1.0
                while last != down() {
                    last = down()
                    try await Task.sleep(for: .milliseconds(400))
                }
            }
            await FakeServer.until("your stop is shown while the page waits") { down() > 100 && FakeServer.waiting(line) == 1 }
            try await settle()
            FakeServer.release(line)
            await FakeServer.until("the line") { stops.lines[BusesModel.lineKey("D2", seq[here])] != nil }
            try await settle()
            return down()
        }
        let due = #"{"svc":"D2","etaS":240,"quality":"live","running":true}"#
        let over = #"{"svc":"D2","quality":"ended","running":false,"stopped":"ended"}"#
        let (stopped, stillDue) = (
            try await moved("ended", row: over, at: seq.count - 1), try await moved("live", row: due, at: seq.count - 2)
        )
        XCTAssertEqual(stopped, 0, accuracy: 1, "its words are at the top")
        XCTAssertGreaterThan(stillDue, 100, "the last bus stays in view")
    }

    private func scrollView(_ view: UIView) -> UIScrollView? {
        (view as? UIScrollView) ?? view.subviews.lazy.compactMap(scrollView).first
    }

    func testNotGoingOnAnAlertClearsTheErrorAndThePlaceOfTheCardItReplaces() async {
        let signal = "POST /api/me/signal"
        let today = OfflineDay.sgtDate(ServerClock.now)
        let list = { (title: String) in
            FakeServer.Reply(
                body:
                    #"{"date":"\#(today)","items":[{"kind":"class","key":"a","label":"A","title":"\#(title)","status":"later","startsAt":"\#(today)T23:59:00+08:00","removable":true}]}"#
            )
        }
        FakeServer.reply(FakeServer.day, list("Here"))
        await app.loadDay()
        XCTAssertEqual(app.day?.items.map(\.title), ["Here"])
        gps.held = fix(metresAway: 3_000)
        FakeServer.reply(FakeServer.day, list("There"))
        await app.loadDay()
        XCTAssertEqual(app.day?.items.map(\.title), ["Here"], "the card is still for the old place")
        FakeServer.fail(FakeServer.next, .notConnectedToInternet)
        await app.load()
        XCTAssertNotNil(app.error)
        FakeServer.reply(signal, .init(body: #"{"label":"After","mode":"trip","places":[]}"#))
        await TripSync.skip(trip: "b", shownAt: Date())
        XCTAssertEqual(app.plan?.label, "After")
        XCTAssertNil(app.error)
        await app.loadDay()
        XCTAssertEqual(app.day?.items.map(\.title), ["There"])
    }

    func testNotGoingOnAnAlertKeepsTheErrorOfAnotherCard() async {
        defer { app.select(.plan) }
        FakeServer.fail(FakeServer.next, .notConnectedToInternet)
        app.select(.place(key: "home"))
        await FakeServer.until("it failed") { app.error != nil }
        FakeServer.reply("POST /api/me/signal", .init(body: #"{"label":"After","mode":"trip","places":[]}"#))
        await TripSync.skip(trip: "b", shownAt: Date())
        XCTAssertEqual(app.plan?.label, "After")
        XCTAssertNotNil(app.error)
        FakeServer.fail(FakeServer.next, nil)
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
        app.signedIn(token: first, needsSetup: true)
        FakeServer.release(FakeServer.stops)
        await FakeServer.quiet()
        XCTAssertNil(stops.pinned["COM3"])
    }

    func testStopsPinsDroppedAfterSigningOut() async {
        await holdPins()
        app.signOut()
        FakeServer.release(FakeServer.stops)
        await FakeServer.quiet()
        XCTAssertFalse(app.paired)
        XCTAssertNil(stops.pinned["COM3"])
        XCTAssertEqual(stops.pins, [])
    }

    func testStopsPinsDroppedAfterTheTokenVanished() async {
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
