import XCTest

@testable import Terminus

@MainActor final class LaunchRequestsTests: XCTestCase {
    private let app = AppModel.shared
    private let real = Locator.shared
    private let gps = FakeManager()

    override func setUp() async throws {
        app.clearLocal()
        gps.held = fix(ago: 5)
        Locator.shared = Locator(manager: gps)
        FakeServer.start(FakeServer.account)
        FakeServer.reply(FakeServer.day, .init(body: #"{"date":"\#(OfflineDay.sgtDate(ServerClock.now))","items":[]}"#))
        FakeServer.hold(FakeServer.next)
        Shared.defaults.set("you@u.nus.edu", forKey: "email")
        Shared.defaults.set(false, forKey: "needsSetup")
        TokenStore.save("test-token")
        NotificationCenter.default.post(name: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil)
        let card = Task { await app.load() }
        await FakeServer.until("the card is asked for") { FakeServer.asked.contains(FakeServer.next) }
        FakeServer.release(FakeServer.next)
        await card.value
        await FakeServer.until("the rest of the launch") { app.day != nil && FakeServer.asked.contains(FakeServer.profile) }
        await FakeServer.quiet()
    }

    override func tearDown() async throws {
        Locator.shared = real
        await FakeServer.signOut()
    }

    private var asked: [String] { FakeServer.asked.filter { $0 != FakeServer.push }.sorted() }

    func testALaunchAsksForTheCardTheDayAndTheProfileOnceEach() {
        XCTAssertTrue(app.paired)
        XCTAssertEqual(asked, [FakeServer.day, FakeServer.next, FakeServer.profile])
        XCTAssertNotNil(SettingsModel.shared.profile, "Settings opens on it")
    }

    func testComingBackAsksForTheCardAlone() async {
        FakeServer.forget()
        await SettingsModel.shared.cameBack()
        await app.load()
        await FakeServer.quiet()
        XCTAssertEqual(asked, [FakeServer.next])
    }

    func testComingBackToSettingsRefreshesIt() async {
        app.tab = .settings
        await FakeServer.quiet()
        FakeServer.forget()
        await SettingsModel.shared.cameBack()
        XCTAssertEqual(FakeServer.asked(FakeServer.profile).count, 1)
    }

    func testOpeningSettingsAsksForItsPartsTogether() async {
        FakeServer.forget()
        let parts = [FakeServer.me, FakeServer.profile, FakeServer.choices, FakeServer.devices]
        for part in parts { FakeServer.hold(part) }
        let opened = Task { await SettingsModel.shared.refresh() }
        await FakeServer.until("all asked while none has answered") { Set(FakeServer.asked).isSuperset(of: parts) }
        for part in parts { FakeServer.release(part) }
        await opened.value
        for part in parts { XCTAssertEqual(FakeServer.asked(part).count, 1, part) }
    }

    func testAProfileIsReadAgainAfterAnHour() {
        let now = Date()
        XCTAssertTrue(SettingsModel.profileDue(askedAt: nil, now: now))
        XCTAssertFalse(SettingsModel.profileDue(askedAt: now.addingTimeInterval(-3_599), now: now))
        XCTAssertTrue(SettingsModel.profileDue(askedAt: now.addingTimeInterval(-3_600), now: now))
        XCTAssertTrue(SettingsModel.profileDue(askedAt: now.addingTimeInterval(60), now: now), "the clock went back")
    }
}
