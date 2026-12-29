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
        welcome.question = nil
        welcome.told = nil
        welcome.pairError = nil
        var all = FakeServer.account
        all[checking] = .init(body: #"{"name":"Phone of B","platform":"ios","paired":false}"#)
        all[pairing] = .init(body: #"{"activate":true,"token":"\#(second)"}"#)
        FakeServer.start(all)
        Locator.shared = Locator(manager: FakeManager())
    }

    override func tearDown() async throws {
        for line in [checking, pairing, save, FakeServer.me] { FakeServer.release(line) }
        welcome.question = nil
        welcome.told = nil
        welcome.pairError = nil
        Locator.shared = real
        await FakeServer.signOut()
    }

    private func openLink(_ code: String = "ABC234") async {
        FakeServer.hold(checking)
        let before = FakeServer.waiting(checking)
        welcome.check(code)
        await FakeServer.until("checking") { FakeServer.waiting(checking) == before + 1 }
    }

    private func checked() async {
        FakeServer.release(checking)
        await FakeServer.until("checked") { !welcome.pairing }
        await FakeServer.quiet()
    }

    private func takeUpAnother(needsSetup: Bool = false) {
        app.signedIn(token: third, needsSetup: needsSetup)
    }

    private func assertNothingAskedOrSaid(line: UInt = #line) {
        XCTAssertNil(welcome.question, line: line)
        XCTAssertNil(welcome.pairError, line: line)
        XCTAssertNil(welcome.told, line: line)
        XCTAssertEqual(FakeServer.asked(pairing).count, 0, line: line)
    }

    func testAnotherTimetableWhileALinkIsCheckedLeavesNoQuestion() async {
        await openLink()
        takeUpAnother()
        await checked()
        assertNothingAskedOrSaid()
        XCTAssertEqual(TokenStore.read(), third)
    }

    func testALinkThatFailsItsCheckSaysNothingOnceTheTimetableIsAnother() async {
        FakeServer.reply(checking, .init(status: 400, body: #"{"error":"\#(wrong)"}"#))
        await openLink()
        takeUpAnother()
        await checked()
        assertNothingAskedOrSaid()
    }

    func testAQuestionOnScreenGoesOnceTheTimetableIsAnother() async {
        app.signedIn(token: first, needsSetup: true)
        await openLink()
        await checked()
        let asked = welcome.question
        XCTAssertNotNil(asked)
        takeUpAnother()
        XCTAssertNil(welcome.question)
        if let asked { welcome.pair(asked) }
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(pairing).count, 0, "a Yes pressed as it goes")
        app.clearLocal()
        XCTAssertNil(welcome.question, "it does not wait for the next person")
    }

    func testAQuestionDoesNotComeBackAfterSigningOut() async {
        await openLink()
        takeUpAnother()
        app.clearLocal()
        await checked()
        assertNothingAskedOrSaid()
    }

    func testAYesInSetupStandsWhenSetupEndsMeanwhile() async {
        app.signedIn(token: first, needsSetup: true)
        await openLink()
        await checked()
        FakeServer.hold(pairing)
        welcome.pair(welcome.question!)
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
        XCTAssertEqual(welcome.question?.code, "DEF567")
        XCTAssertEqual(FakeServer.asked(checking).count, 2)
    }

    func testTheFirstLinksAnswerComingLastChangesNothing() async {
        await openLink("ABC234")
        await openLink("DEF567")
        FakeServer.reply(checking, .init(body: #"{"name":"Mac of C","platform":"mac","paired":false}"#))
        FakeServer.release(checking, nth: 1)
        await FakeServer.until("the second's question") { welcome.question != nil }
        FakeServer.reply(checking, .init(status: 400, body: #"{"error":"\#(wrong)"}"#))
        await checked()
        XCTAssertEqual(welcome.question?.code, "DEF567")
        XCTAssertEqual(welcome.question?.name, "Mac of C")
        XCTAssertNil(welcome.pairError)
    }
}
