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
        all[pairing] = .init(body: #"{"token":"\#(second)"}"#)
        await FakeServer.signIn(all)
        app.signedIn(token: first, devices: 1)
        await FakeServer.quiet()
        FakeServer.forget()
        FakeServer.reply(FakeServer.me, .init(body: #"{"devices":2}"#))
    }

    override func tearDown() async throws {
        for line in [checking, pairing] { FakeServer.release(line) }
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

    private func failEveryAnswer() {
        let answers = [FakeServer.next, FakeServer.day, FakeServer.me, FakeServer.profile, FakeServer.devices, FakeServer.ticket]
        for line in answers + [FakeServer.stops, FakeServer.push] { FakeServer.reply(line, .init(status: 503)) }
    }

    func testTheOldTimetableIsLeftOnlyOnceTheNewTokenHasWorked() async {
        SignOuts.waitsS = [0, 0.1, 0.1, 0.1]
        await ask()
        failEveryAnswer()
        welcome.pair(welcome.question!)
        await FakeServer.until("the new token is tried") { FakeServer.asked(FakeServer.me).contains { $0.token == second } }
        await FakeServer.quiet(for: 0.6)
        XCTAssertEqual(TokenStore.read(), second)
        XCTAssertEqual(FakeServer.asked(logout), [], "the new token has not worked yet")
        XCTAssertEqual(TokenStore.ended, [first], "still to be ended")
        await SignOuts.resume()
        NotificationCenter.default.post(name: UIApplication.willEnterForegroundNotification, object: nil)
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(logout), [], "nor does coming back end it")
        FakeServer.reply(FakeServer.me, .init(body: #"{"devices":2}"#))
        await app.refreshMe()
        await FakeServer.until("the old one is left") { TokenStore.ended.isEmpty }
        XCTAssertEqual(FakeServer.asked(logout).map(\.token), [first])
    }

    func testTheNewTokenIsKeptBeforeItIsUsed() async {
        await ask()
        FakeServer.hold(FakeServer.me)
        defer { FakeServer.release(FakeServer.me) }
        welcome.pair(welcome.question!)
        await FakeServer.until("the new token is used") { FakeServer.asked(FakeServer.me).contains { $0.token == second } }
        XCTAssertEqual(TokenStore.read(), second)
    }

    func testUnpairingBeforeTheNewTokenHasWorkedEndsBoth() async {
        await ask()
        failEveryAnswer()
        welcome.pair(welcome.question!)
        await FakeServer.until("the new token is kept") { TokenStore.read() == second }
        await FakeServer.quiet()
        app.signOut()
        await SignOuts.resume()
        await FakeServer.until("both are left") { TokenStore.ended.isEmpty }
        XCTAssertEqual(Set(FakeServer.asked(logout).map(\.token)), [first, second])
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
