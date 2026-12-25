import XCTest

@testable import Terminus

private let anon = "POST /api/auth/anon"
private let save = "PUT /api/me/profile"
private let pairing = "POST /api/pair"
private let unregister = "DELETE /api/me/push"
private let logout = "POST /api/auth/logout"
private let (first, second) = ("first-token", "second-token")

@MainActor final class RefusedSignInTests: XCTestCase {
    private let app = AppModel.shared
    private let real = Locator.shared
    private var said: String { L("Couldn't save. Try again.") }

    override func setUp() async throws {
        keepWrites()
        app.clearLocal()
        await CampusStore.shared.readKept()
        var all = FakeServer.account
        let today = OfflineDay.sgtDate(ServerClock.now)
        all[FakeServer.next] = .init(
            body: #"{"label":"Home of A","mode":"trip","places":[{"key":"home","label":"Home of A"}]}"#)
        all[FakeServer.day] = .init(
            body:
                #"{"date":"\#(today)","items":[{"kind":"class","key":"trip-of-a","label":"A","title":"A","status":"later","startsAt":"\#(today)T23:00:00+08:00"}]}"#
        )
        let profile = String(decoding: SetupFiles.profile!.data, as: UTF8.self)
        all[anon] = .init(
            status: 201,
            body:
                #"{"token":"\#(first)","me":{"email":null,"anonymous":true,"onboarding":"full"},"profile":\#(profile),"profileVersion":"\"0\""}"#
        )
        all["GET /api/me"] = .init(body: #"{"email":null,"anonymous":true}"#)
        all[save] = .init(body: profile, headers: ["etag": "\"1\""])
        all[pairing] = .init(body: #"{"token":"\#(second)"}"#)
        all["POST /api/auth/app/start"] = .init(body: #"{"request":"r","poll":"p","match":12}"#)
        all["POST /api/auth/app/poll"] = .init(body: #"{"status":"pending"}"#)
        all["POST /api/auth/app/code"] = .init(body: #"{"status":"approved","token":"\#(second)","email":"b@u.nus.edu"}"#)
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
        setup.edit { $0["walkPace"] = "fast" }
        await FakeServer.until("it says so") { setup.accountFailure != nil }
        XCTAssertEqual(setup.accountFailure, .init(text: said, outdated: false))
        XCTAssertFalse(app.paired)
        XCTAssertTrue(app.inSetup, "still on the same step")
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(with: first), [logout], "it is only ended")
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
        WelcomeModel.shared.pair("ABC234")
        await FakeServer.until("it says so") { WelcomeModel.shared.pairError != nil }
        XCTAssertEqual(WelcomeModel.shared.pairError, said)
        XCTAssertFalse(app.paired)
        XCTAssertFalse(app.inSetup)
        keepWrites()
        await FakeServer.quiet(for: 0.6)
        XCTAssertNil(TokenStore.read())
        XCTAssertEqual(FakeServer.asked(pairing).count, 1)
    }

    func testAddingAnEmailSaysSoAndTheFirstAccountStaysWhole() async {
        await FakeServer.untilNowIsUp { app.signedIn(token: first, anonymous: true) }
        await FakeServer.until("the first account is on screen") { app.plan != nil && app.day != nil && !app.loading }
        await FakeServer.quiet()
        Shared.defaults.set(["sent"], forKey: "push.sent")
        defer { Shared.defaults.removeObject(forKey: "push.sent") }
        let session = app.session
        let sheet = SignInModel(adding: true)
        var closed = false
        sheet.send("b@u.nus.edu") { closed = true }
        await FakeServer.until("the email is sent") { sheet.step != .email && !sheet.busy }
        TokenStore.keychain.update = { _, _ in errSecNotAvailable }
        sheet.enter("234567") { closed = true }
        await FakeServer.until("it says so") { sheet.message != nil }
        XCTAssertEqual(sheet.message, said)
        XCTAssertEqual(sheet.step, .email)
        XCTAssertFalse(sheet.busy)
        XCTAssertFalse(closed)
        XCTAssertEqual(app.session, session)
        XCTAssertEqual(app.token, first)
        XCTAssertTrue(app.anonymous)
        XCTAssertNil(app.email)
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
        setup.edit { $0["walkPace"] = "fast" }
        await FakeServer.until("asked") { FakeServer.asked(anon).count == 1 }
        await FakeServer.quiet(for: 0.6)
        XCTAssertEqual(app.session, session, "nobody signed in")
        XCTAssertTrue(app.starting === setup)
        XCTAssertFalse(Owner.account.isNamed)
        XCTAssertEqual(FakeServer.asked(with: first), [logout], "it is only ended")
        keepWrites()
        FakeServer.forget()
        app.signedIn(token: second, anonymous: false, email: "b@u.nus.edu", needsSetup: true)
        setup.edit { $0["walkPace"] = "slow" }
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
        await FakeServer.untilNowIsUp { app.signedIn(token: first, anonymous: true) }
        await FakeServer.quiet()
        TokenStore.save(second)
        TokenStore.keychain.update = { _, _ in errSecNotAvailable }
        app.checkToken()
        XCTAssertEqual(app.token, second)
        XCTAssertNil(app.day)
    }
}
