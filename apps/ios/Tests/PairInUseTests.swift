import XCTest

@testable import Terminus

private let checking = "POST /api/pair/check"
private let pairing = "POST /api/pair"
private let logout = "POST /api/auth/logout"
private let (first, second) = ("first-token", "second-token")

@MainActor final class PairInUseTests: XCTestCase {
    private let app = AppModel.shared
    private let welcome = WelcomeModel.shared
    private let waits = SignOuts.waitsS

    override func setUp() async throws {
        app.clearLocal()
        forget()
        var all = FakeServer.account
        all[checking] = .init(body: #"{"name":"Safari on Mac","platform":"web","paired":false}"#)
        all[pairing] = .init(body: #"{"activate":true,"token":"\#(second)"}"#)
        await FakeServer.signIn(all)
        app.signedIn(token: first, devices: 1)
        await FakeServer.quiet()
        FakeServer.forget()
        FakeServer.reply(FakeServer.me, .init(body: #"{"devices":2}"#))
    }

    override func tearDown() async throws {
        TokenStore.keychain = .init()
        for line in [checking, pairing, FakeServer.me] { FakeServer.release(line) }
        forget()
        await FakeServer.signOut()
        SignOuts.waitsS = waits
        TokenStore.ended.forEach(TokenStore.dropEnded)
    }

    private func forget() {
        welcome.leavePairing()
        (welcome.question, welcome.pairError, welcome.told) = (nil, nil, nil)
    }

    private func ask() async {
        welcome.check("ABC234")
        await FakeServer.until("the question") { welcome.question != nil }
    }

    func testTheCheckSaysWhoIsAskingAndNothingIsPairedWithoutAYes() async {
        app.tab = .settings
        await ask()
        XCTAssertEqual(FakeServer.asked(checking).map(\.token), [first])
        XCTAssertEqual(welcome.question?.name, "Safari on Mac")
        XCTAssertTrue(welcome.replaces)
        XCTAssertEqual(FakeServer.asked(pairing), [])
        XCTAssertEqual(TokenStore.read(), first)
    }

    func testAServerWithoutActivationNeverReceivesTheNewToken() async {
        await ask()
        FakeServer.reply(pairing, .init(body: #"{"token":"\#(second)"}"#))
        welcome.pair(welcome.question!)
        await FakeServer.until("finished") { !welcome.pairing }
        await FakeServer.quiet()
        XCTAssertEqual(TokenStore.read(), first)
        XCTAssertFalse(FakeServer.asked(FakeServer.me).contains { $0.token == second })
        XCTAssertEqual(FakeServer.asked(logout), [])
    }

    func testAYesReplacesTheTimetableAndThenLeavesTheOldOne() async {
        app.tab = .settings
        await ask()
        FakeServer.hold(pairing)
        welcome.pair(welcome.question!)
        await FakeServer.until("pairing") { FakeServer.waiting(pairing) == 1 }
        XCTAssertEqual(FakeServer.asked(logout), [], "not before the new token is kept")
        FakeServer.release(pairing)
        await FakeServer.until("paired") { TokenStore.read() == second }
        await FakeServer.until("the old one is left") { !FakeServer.asked(logout).isEmpty }
        XCTAssertEqual(FakeServer.asked(logout).map(\.token), [first])
        await FakeServer.until("the device count") { app.devices == 2 }
        XCTAssertEqual(app.tab, .now)
    }

    func testARefusedOrUnreadableNewAccountLeavesTheOldSetupUsable() async {
        for reply in [
            FakeServer.Reply(status: 401), .init(status: 503), .init(body: "broken"), .init(body: "{}"), .init(body: #"{"devices":0}"#),
            .init(body: #"{"devices":-1}"#), .init(body: #"{"devices":6}"#),
        ] {
            await ask()
            FakeServer.reply(FakeServer.me, reply)
            welcome.pair(welcome.question!)
            await FakeServer.until("it says why") { !welcome.pairing && welcome.told != nil }
            await FakeServer.signedOut(second)
            XCTAssertEqual(app.token, first)
            XCTAssertEqual(TokenStore.read(), first)
            XCTAssertEqual(FakeServer.asked(logout).map(\.token), [second])
            XCTAssertEqual(FakeServer.asked(logout).first?.query, "discard=1")
            XCTAssertTrue(TokenStore.ended.isEmpty)
            FakeServer.forget()
        }
    }

    func testARefusedCandidateCanNeverDeleteTheOtherTimetable() async {
        await ask()
        FakeServer.reply(FakeServer.me, .init(status: 503))
        FakeServer.reply(logout, .init(status: 409))
        welcome.pair(welcome.question!)
        await FakeServer.until("refused") { !welcome.pairing && !FakeServer.asked(logout).isEmpty }
        await FakeServer.signedOut(second)
        await SignOuts.resume()
        XCTAssertEqual(FakeServer.asked(logout).map(\.token), [second])
        XCTAssertEqual(FakeServer.asked(logout).first?.query, "discard=1")
        XCTAssertEqual(app.token, first)
        XCTAssertTrue(TokenStore.ended.isEmpty)
    }

    func testTheNewTokenIsKeptSeparatelyUntilItWorks() async {
        await ask()
        FakeServer.hold(FakeServer.me)
        welcome.pair(welcome.question!)
        await FakeServer.until("the new token is used") { FakeServer.waiting(FakeServer.me) == 1 }
        await SignOuts.resume()
        XCTAssertEqual(TokenStore.read(), first)
        XCTAssertEqual(TokenStore.ended, [second])
        XCTAssertEqual(FakeServer.asked(with: second), [FakeServer.me])
        XCTAssertEqual(FakeServer.asked(FakeServer.me).first?.query, "activate=1")
        XCTAssertEqual(FakeServer.asked(logout), [])
        let update = TokenStore.keychain.update
        TokenStore.keychain.update = { query, changes in
            XCTAssertEqual(TokenStore.endedSessions, [first: true, second: false])
            return update(query, changes)
        }
        FakeServer.release(FakeServer.me)
        await FakeServer.until("paired") { app.token == second && !welcome.pairing }
        await FakeServer.signedOut(first)
        XCTAssertEqual(FakeServer.asked(logout).map(\.token), [first])
        XCTAssertEqual(FakeServer.asked(logout).first?.query, "replaced=1")
        XCTAssertEqual(FakeServer.asked(FakeServer.me).map(\.token), [second])
        XCTAssertTrue(TokenStore.ended.isEmpty)
    }

    func testAReplacementOvertakenDuringVerificationDiscardsOnlyTheNewToken() async {
        await ask()
        FakeServer.holdOnly(tokensStarting: second)
        FakeServer.hold(FakeServer.me)
        welcome.pair(welcome.question!)
        await FakeServer.until("checking") { FakeServer.waiting(FakeServer.me) == 1 }
        app.signedIn(token: "third-token")
        FakeServer.release(FakeServer.me)
        await FakeServer.signedOut(second)
        XCTAssertEqual(app.token, "third-token")
        XCTAssertEqual(FakeServer.asked(logout).map(\.token), [second])
    }

    func testTheTimetableItAlreadyHasIsLeftAlone() async {
        FakeServer.reply(checking, .init(body: #"{"name":"Safari on Mac","platform":"web","paired":true}"#))
        welcome.check("ABC234")
        await FakeServer.until("it says so") { welcome.told != nil }
        XCTAssertEqual(welcome.told, WelcomeModel.alreadyPaired)
        XCTAssertNil(welcome.question)
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(pairing), [])
        XCTAssertEqual(FakeServer.asked(logout), [])
        XCTAssertEqual(TokenStore.read(), first)
    }

    func testAFullTimetableSaysWhyAndKeepsItsOwn() async {
        FakeServer.reply(pairing, .init(status: 409, body: #"{"error":"that timetable is already on 5 devices"}"#))
        await ask()
        welcome.pair(welcome.question!)
        await FakeServer.until("it says why") { welcome.told != nil }
        XCTAssertEqual(welcome.told, "That timetable is already on 5 devices.")
        await FakeServer.quiet()
        XCTAssertEqual(TokenStore.read(), first)
        XCTAssertEqual(FakeServer.asked(logout), [])
    }

    func testAWrongCodeSaysSoOnThePageItWasTypedOn() async {
        FakeServer.reply(checking, .init(status: 400, body: #"{"error":"that code is wrong or has expired"}"#))
        app.tab = .settings
        welcome.openPairing()
        welcome.check("ABC234")
        await FakeServer.until("it says why") { welcome.pairError != nil }
        XCTAssertEqual(welcome.pairError, "That code is wrong or has expired.")
        XCTAssertNil(welcome.told)
        welcome.leavePairing()
        welcome.check("DEF567")
        await FakeServer.until("a link says why") { welcome.told != nil }
        XCTAssertNil(welcome.pairError)
    }

    func testACodeStillBeingCheckedIsDroppedWithItsPage() async {
        app.tab = .settings
        welcome.openPairing()
        FakeServer.hold(checking)
        welcome.check("ABC234")
        await FakeServer.until("checking") { FakeServer.waiting(checking) == 1 }
        welcome.leavePairing()
        XCTAssertFalse(welcome.pairing)
        FakeServer.release(checking)
        await FakeServer.quiet()
        XCTAssertNil(welcome.question)
    }

    func testTheWarningNamesTheDeviceAndSaysWhatIsReplaced() {
        let was = Lang.pref
        defer { Lang.pref = was }
        for lang in ["en", "zh"] {
            Lang.pref = lang
            let (new, replaces) = (pairWarning(from: "iPhone 17", replaces: false), pairWarning(from: "iPhone 17", replaces: true))
            XCTAssertTrue(new.contains("iPhone 17"))
            XCTAssertTrue(replaces.hasPrefix(new))
            XCTAssertGreaterThan(replaces.count, new.count)
        }
    }
}
