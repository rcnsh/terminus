import XCTest

@testable import Terminus

private let checking = "POST /api/pair/check"
private let pairing = "POST /api/pair"
private let save = "PUT /api/me/profile"
private let wrong = "that code is wrong or has expired"
private let (first, second, third) = ("first-token", "second-token", "third-token")

@MainActor final class LateLinkTests: XCTestCase {
    private let app = AppModel.shared
    private let welcome = WelcomeModel.shared
    private let real = Locator.shared

    override func setUp() async throws {
        app.clearLocal()
        welcome.pendingPair = nil
        welcome.pairError = nil
        var all = FakeServer.account
        all[checking] = .init(body: #"{"account":"b•••@u.nus.edu","anonymous":false}"#)
        all[pairing] = .init(body: #"{"token":"\#(second)"}"#)
        FakeServer.start(all)
        Locator.shared = Locator(manager: FakeManager())
    }

    override func tearDown() async throws {
        for line in [checking, pairing, save, FakeServer.me] { FakeServer.release(line) }
        welcome.pendingPair = nil
        welcome.pairError = nil
        Locator.shared = real
        await FakeServer.signOut()
    }

    private var beingSetUp: String {
        onIPad
            ? L("This iPad is already being set up, so that link can't pair it.")
            : L("This phone is already being set up, so that link can't pair it.")
    }

    private func openLink(_ code: String = "ABC234") async {
        FakeServer.hold(checking)
        let before = FakeServer.waiting(checking)
        welcome.checkPairLink(code)
        await FakeServer.until("checking") { FakeServer.waiting(checking) == before + 1 }
    }

    private func checked() async {
        FakeServer.release(checking)
        await FakeServer.until("checked") { !welcome.pairing }
        await FakeServer.quiet()
    }

    private func signInByEmail(needsSetup: Bool = false) {
        app.signedIn(token: third, anonymous: false, email: "mine@u.nus.edu", needsSetup: needsSetup)
    }

    private func assertNothingAskedOrSaid(line: UInt = #line) {
        XCTAssertNil(welcome.pendingPair, line: line)
        XCTAssertNil(welcome.pairError, line: line)
        XCTAssertNil(app.note, line: line)
        XCTAssertEqual(FakeServer.asked(pairing).count, 0, line: line)
    }

    func testAnEmailSignInWhileALinkIsCheckedLeavesNoQuestion() async {
        await openLink()
        signInByEmail()
        await checked()
        assertNothingAskedOrSaid()
        XCTAssertEqual(TokenStore.read(), third)
    }

    func testSetupFinishedWhileALinkIsCheckedLeavesNoQuestion() async {
        app.signedIn(token: first, anonymous: true, needsSetup: true)
        await openLink()
        app.setupDone(saves: nil)
        await checked()
        assertNothingAskedOrSaid()
        XCTAssertEqual(TokenStore.read(), first)
    }

    func testALinkThatFailsItsCheckSaysNothingOnAPhoneInUse() async {
        FakeServer.reply(checking, .init(status: 400, body: #"{"error":"\#(wrong)"}"#))
        await openLink()
        signInByEmail()
        await checked()
        assertNothingAskedOrSaid()
    }

    func testAnEmailAccountStillToBeSetUpSaysTheLinkCannotPairIt() async {
        await openLink()
        signInByEmail(needsSetup: true)
        await checked()
        XCTAssertNil(welcome.pendingPair)
        XCTAssertEqual(welcome.pairError, beingSetUp)
    }

    func testAQuestionOnScreenGoesOnceThePhoneIsInUse() async {
        for finish in [{ self.signInByEmail() }, { self.app.setupDone(saves: nil) }] {
            app.signedIn(token: first, anonymous: true, needsSetup: true)
            await openLink()
            await checked()
            XCTAssertNotNil(welcome.pendingPair)
            finish()
            XCTAssertNil(welcome.pendingPair)
            welcome.pair("ABC234")
            await FakeServer.quiet()
            XCTAssertEqual(FakeServer.asked(pairing).count, 0, "a Yes pressed as it goes")
            app.clearLocal()
            XCTAssertNil(welcome.pendingPair, "it does not wait for the next person")
            await FakeServer.quiet()
        }
    }

    func testAQuestionDoesNotComeBackAfterSigningOut() async {
        await openLink()
        signInByEmail()
        app.clearLocal()
        await checked()
        assertNothingAskedOrSaid()
    }

    func testAYesInSetupStandsWhenSetupEndsMeanwhile() async {
        app.signedIn(token: first, anonymous: true, needsSetup: true)
        await openLink()
        await checked()
        FakeServer.hold(pairing)
        welcome.pair("ABC234")
        await FakeServer.until("pairing") { FakeServer.waiting(pairing) == 1 }
        app.setupDone(saves: nil)
        FakeServer.release(pairing)
        await FakeServer.until("paired") { !welcome.pairing }
        XCTAssertEqual(TokenStore.read(), second)
    }

    func testTheNewestLinkIsTheOneAsked() async {
        await openLink("ABC234")
        await openLink("DEF567")
        await checked()
        XCTAssertEqual(welcome.pendingPair?.code, "DEF567")
        XCTAssertEqual(FakeServer.asked(checking).count, 2)
    }

    func testTheFirstLinksAnswerComingLastChangesNothing() async {
        await openLink("ABC234")
        await openLink("DEF567")
        FakeServer.reply(checking, .init(body: #"{"account":"c•••@u.nus.edu"}"#))
        FakeServer.release(checking, nth: 1)
        await FakeServer.until("the second's question") { welcome.pendingPair != nil }
        FakeServer.reply(checking, .init(status: 400, body: #"{"error":"\#(wrong)"}"#))
        await checked()
        XCTAssertEqual(welcome.pendingPair?.code, "DEF567")
        XCTAssertEqual(welcome.pendingPair?.account, "c•••@u.nus.edu")
        XCTAssertNil(welcome.pairError)
    }
}
