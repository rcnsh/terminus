import XCTest

@testable import Terminus

private let anon = "POST /api/auth/anon"
private let save = "PUT /api/me/profile"
private let pairing = "POST /api/pair"
private let unregister = "DELETE /api/me/push"
private let logout = "POST /api/auth/logout"
private let (first, second) = ("first-token", "second-token")

@MainActor final class RefusedTokenTests: XCTestCase {
    private let app = AppModel.shared
    private let real = Locator.shared
    private var said: String { L("Couldn't save. Try again.") }

    override func setUp() async throws {
        keepWrites()
        app.clearLocal()
        await CampusStore.shared.readKept()
        var all = FakeServer.account.merging(FakeServer.newAccount(first)) { $1 }
        let today = OfflineDay.sgtDate(ServerClock.now)
        all[FakeServer.next] = .init(
            body: #"{"label":"Home of A","mode":"trip","places":[{"key":"home","label":"Home of A"}]}"#)
        all[FakeServer.day] = .init(
            body:
                #"{"date":"\#(today)","items":[{"kind":"class","key":"trip-of-a","label":"A","title":"A","status":"later","startsAt":"\#(today)T23:00:00+08:00"}]}"#
        )
        all["GET /api/me"] = .init(body: #"{"devices":1}"#)
        all[pairing] = .init(body: #"{"activate":true,"token":"\#(second)"}"#)
        FakeServer.start(all)
        let gps = FakeManager()
        gps.held = fix()
        Locator.shared = Locator(manager: gps, grace: .milliseconds(400), longest: .milliseconds(1_500))
    }

    override func tearDown() async throws {
        keepWrites()
        WelcomeModel.shared.pairError = nil
        Locator.shared = real
        await FakeServer.signOut()
    }

    private func refuseWrites() {
        TokenStore.keychain.update = { _, _ in errSecItemNotFound }
        TokenStore.keychain.add = { _ in errSecNotAvailable }
    }

    private func keepWrites() { TokenStore.keychain = .init() }

    func testAWriteSaysWhetherItWorked() {
        XCTAssertTrue(TokenStore.save(first), "added")
        XCTAssertTrue(TokenStore.save(second), "replaced")
        XCTAssertEqual(TokenStore.read(), second)
        TokenStore.keychain.update = { _, _ in errSecNotAvailable }
        XCTAssertFalse(TokenStore.save(first))
        XCTAssertEqual(TokenStore.read(), second)
        TokenStore.clear()
        refuseWrites()
        XCTAssertFalse(TokenStore.save(first))
        XCTAssertNil(TokenStore.read())
    }

    func testSetupSaysSoAndTryAgainAsksForANewAccount() async {
        refuseWrites()
        WelcomeModel.shared.start()
        let setup = app.starting!
        setup.edit { $0.walkPace = "fast" }
        await FakeServer.until("it says so") { setup.accountFailure != nil }
        XCTAssertEqual(setup.accountFailure, .init(text: said, outdated: false))
        XCTAssertFalse(app.paired)
        XCTAssertTrue(app.inSetup, "still on the same step")
        await FakeServer.signedOut(first)
        XCTAssertEqual(FakeServer.asked(with: first), [logout], "it is only ended")
        XCTAssertEqual(FakeServer.asked(logout).first?.query, "replaced=1")
        keepWrites()
        await FakeServer.quiet(for: 0.6)
        XCTAssertNil(TokenStore.read(), "nothing tries again by itself")
        XCTAssertEqual(FakeServer.asked(anon).count, 1)
        FakeServer.reply(anon, .init(status: 201, body: #"{"token":"\#(second)"}"#))
        let made = await setup.haveAccount()
        XCTAssertTrue(made)
        XCTAssertEqual(FakeServer.asked(anon).count, 2)
        XCTAssertEqual(TokenStore.read(), second)
        await FakeServer.until("the choice is sent") { FakeServer.asked(save).count == 1 }
        XCTAssertEqual(FakeServer.asked(save).map(\.token), [second])
        XCTAssertEqual(FakeServer.asked(with: first), [logout], "it is only ended")
    }

    func testPairingSaysSo() async {
        refuseWrites()
        WelcomeModel.shared.pair(.init(code: "ABC234", name: "iPhone", visit: app.visit))
        await FakeServer.until("it says so") { WelcomeModel.shared.pairError != nil }
        XCTAssertEqual(WelcomeModel.shared.pairError, said)
        XCTAssertFalse(app.paired)
        XCTAssertFalse(app.inSetup)
        keepWrites()
        await FakeServer.signedOut(second)
        await FakeServer.quiet(for: 0.6)
        XCTAssertNil(TokenStore.read())
        XCTAssertEqual(FakeServer.asked(pairing).count, 1)
        XCTAssertEqual(FakeServer.asked(logout).map(\.token), [second])
        XCTAssertEqual(FakeServer.asked(logout).first?.query, "discard=1")
    }

    func testPairingAPhoneInUseSaysSoAndItsOwnTimetableStaysWhole() async {
        await FakeServer.untilNowIsUp { app.signedIn(token: first) }
        await FakeServer.until("the first is on screen") { app.plan != nil && app.day != nil && !app.loading }
        await FakeServer.quiet()
        Shared.defaults.set(["sent"], forKey: "push.sent")
        defer { Shared.defaults.removeObject(forKey: "push.sent") }
        let session = app.session
        let welcome = WelcomeModel.shared
        TokenStore.keychain.update = { _, _ in errSecNotAvailable }
        welcome.pair(.init(code: "ABC234", name: "iPhone", visit: app.visit))
        await FakeServer.until("it says so") { welcome.told != nil }
        XCTAssertEqual(welcome.told, said)
        welcome.told = nil
        XCTAssertEqual(app.session, session)
        XCTAssertEqual(app.token, first)
        XCTAssertEqual(app.plan?.label, "Home of A")
        XCTAssertNotNil(app.day)
        XCTAssertEqual(WidgetStore.plan()?.0.label, "Home of A")
        XCTAssertEqual(FakeServer.asked(unregister).count, 0)
        await FakeServer.until("the refused token is ended") { FakeServer.asked(logout).map(\.token).contains(second) }
        keepWrites()
        FakeServer.forget()
        await app.load(restart: true)
        await FakeServer.quiet()
        XCTAssertEqual(TokenStore.read(), first)
        XCTAssertFalse(FakeServer.asked.isEmpty)
        XCTAssertEqual(FakeServer.asked(with: second), [])
    }

    func testNothingOfTheRefusedTokenIsUsedLater() async {
        refuseWrites()
        let session = app.session
        WelcomeModel.shared.start()
        let setup = app.starting!
        setup.edit { $0.walkPace = "fast" }
        await FakeServer.until("asked") { FakeServer.asked(anon).count == 1 }
        await FakeServer.signedOut(first)
        await FakeServer.quiet(for: 0.6)
        XCTAssertEqual(app.session, session, "nobody signed in")
        XCTAssertTrue(app.starting === setup)
        XCTAssertFalse(Owner.account.isNamed)
        XCTAssertEqual(FakeServer.asked(with: first), [logout], "it is only ended")
        keepWrites()
        FakeServer.forget()
        app.signedIn(token: second, needsSetup: true)
        setup.edit { $0.walkPace = "slow" }
        setup.finish()
        await FakeServer.quiet(for: 0.8)
        XCTAssertEqual(TokenStore.read(), second)
        for sent in FakeServer.asked(save).map({ $0.body ?? "" }) {
            let pace = ProfileDoc(data: Data(sent.utf8))?.walkPace
            XCTAssertEqual(pace, "normal", "the choices were the refused account's: \(sent)")
        }
        XCTAssertEqual(FakeServer.asked(anon).count, 0, "a setup that was left makes no account")
        XCTAssertEqual(FakeServer.asked(with: first), [])
        XCTAssertTrue(app.inSetup)
    }

    func testATokenAlreadyInTheKeychainNeedsNoWrite() async {
        await FakeServer.untilNowIsUp { app.signedIn(token: first) }
        await FakeServer.quiet()
        TokenStore.save(second)
        TokenStore.keychain.update = { _, _ in errSecNotAvailable }
        app.checkToken()
        XCTAssertEqual(app.token, second)
        XCTAssertNil(app.day)
    }
}
