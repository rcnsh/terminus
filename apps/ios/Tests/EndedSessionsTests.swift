import XCTest

@testable import Terminus

private let anon = "POST /api/auth/anon"
private let pairing = "POST /api/pair"
private let logout = "POST /api/auth/logout"
private let (first, second, third) = ("first-token", "second-token", "third-token")

@MainActor final class EndedSessionsTests: XCTestCase {
    private let app = AppModel.shared
    private let welcome = WelcomeModel.shared
    private let real = Locator.shared
    private let waits = SignOuts.waitsS

    override func setUp() async throws {
        app.clearLocal()
        welcome.question = nil
        welcome.pairError = nil
        SignOuts.waitsS = [0, 0.1, 0.2, 0.2, 0.2]
        await CampusStore.shared.readKept()
        var all = FakeServer.account.merging(FakeServer.newAccount(first)) { $1 }
        all[pairing] = .init(body: #"{"activate":true,"token":"\#(second)"}"#)
        all[logout] = .init(body: #"{"ok":true}"#)
        FakeServer.start(all)
        Locator.shared = Locator(manager: FakeManager())
    }

    override func tearDown() async throws {
        TokenStore.keychain = .init()
        for line in [anon, pairing, logout, FakeServer.me] {
            FakeServer.fail(line, nil)
            FakeServer.release(line)
        }
        Shared.defaults.removeObject(forKey: "quiet.signIn")
        welcome.question = nil
        welcome.pairError = nil
        Locator.shared = real
        await FakeServer.signOut()
        SignOuts.waitsS = waits
        TokenStore.ended.forEach(TokenStore.dropEnded)
    }

    private func ended(_ token: String) -> Int { FakeServer.asked(logout).filter { $0.token == token }.count }

    private func isEnded(_ token: String, _ n: Int = 1) async {
        await FakeServer.until("\(token) is ended") { self.ended(token) >= n }
        await FakeServer.quiet()
        XCTAssertEqual(ended(token), n)
    }

    func testTheWaitsAreTheMacs() {
        XCTAssertEqual(waits, [0, 5, 60, 600, 3_600])
    }

    func testAnUnpairingThatFailsIsTriedAgainUntilItIsThrough() async {
        for failure in [URLError.Code.notConnectedToInternet, .cannotConnectToHost, nil] {
            FakeServer.forget()
            app.signedIn(token: first)
            FakeServer.reply(logout, .init(status: 500))
            FakeServer.fail(logout, failure)
            app.signOut()
            await FakeServer.until("tried twice") { self.ended(first) == 2 }
            XCTAssertNil(TokenStore.read())
            FakeServer.fail(logout, nil)
            FakeServer.reply(logout, .init(body: #"{"ok":true}"#))
            await FakeServer.until("through") { self.ended(first) == 3 }
            await FakeServer.quiet(for: 0.6)
            XCTAssertEqual(ended(first), 3, "and then left alone")
        }
    }

    func testAnUnpairingIsGivenUpAfterFiveTries() async {
        app.signedIn(token: first)
        FakeServer.reply(logout, .init(status: 503))
        app.signOut()
        await FakeServer.until("five tries") { self.ended(first) == 5 }
        await FakeServer.quiet(for: 0.6)
        XCTAssertEqual(ended(first), 5)
    }

    func testAnUnpairingGivenUpOfflineIsTriedAgainLaterFromTheKeychain() async {
        SignOuts.waitsS = [0]
        app.signedIn(token: first)
        FakeServer.fail(logout, .notConnectedToInternet)
        app.signOut()
        await FakeServer.until("tried") { self.ended(first) == 1 }
        await FakeServer.quiet()
        XCTAssertEqual(TokenStore.ended, [first])
        XCTAssertTrue(Background.wanted, "a background refresh tries it too")
        await SignOuts.resume()
        XCTAssertEqual(TokenStore.ended, [first], "still offline")
        FakeServer.fail(logout, nil)
        let worked = await Background.refresh()
        XCTAssertTrue(worked)
        XCTAssertEqual(ended(first), 3)
        XCTAssertEqual(TokenStore.ended, [])
        XCTAssertFalse(Background.wanted)
        await SignOuts.resume()
        XCTAssertEqual(ended(first), 3, "and then left alone")
    }

    func testComingBackToTheAppTriesAnUnpairingAgain() async {
        app.signedIn(token: first)
        TokenStore.keepEnded(second)
        TokenStore.keepEnded(third)
        NotificationCenter.default.post(name: UIApplication.willEnterForegroundNotification, object: nil)
        await FakeServer.until("both are forgotten") { TokenStore.ended.isEmpty }
        await FakeServer.quiet()
        XCTAssertEqual([ended(second), ended(third)], [1, 1], "\(FakeServer.asked)")
        XCTAssertEqual(ended(first), 0)
    }

    func testOnlyAnExplicitReplacementCanDeleteTheLastSetupOnRetry() async {
        TokenStore.keepEnded(second)
        TokenStore.keepEnded(third, replaced: true)
        await SignOuts.resume()
        let sent = FakeServer.asked(logout)
        XCTAssertEqual(sent.count, 2)
        XCTAssertEqual(sent.first { $0.token == second }?.query, "discard=1")
        XCTAssertEqual(sent.first { $0.token == third }?.query, "replaced=1")
        XCTAssertTrue(TokenStore.ended.isEmpty)
    }

    func testACrashBeforeSavingTheNewTokenOnlyUnpairsTheCandidate() async {
        app.signedIn(token: first)
        TokenStore.keepEnded(first, replaced: true)
        TokenStore.keepEnded(second)
        await SignOuts.resume()
        XCTAssertTrue(TokenStore.ended.isEmpty)
        XCTAssertEqual(FakeServer.asked(logout).map(\.token), [second])
        XCTAssertEqual(FakeServer.asked(logout).first?.query, "discard=1")
        XCTAssertEqual(TokenStore.read(), first)
    }

    func testACrashAfterSavingTheNewTokenRetiresOnlyTheOldOneOnRelaunch() async {
        TokenStore.keepEnded(first, replaced: true)
        TokenStore.keepEnded(second)
        app.signedIn(token: second)
        await SignOuts.resume()
        XCTAssertTrue(TokenStore.ended.isEmpty)
        XCTAssertEqual(ended(first), 1)
        XCTAssertEqual(ended(second), 0)
        XCTAssertEqual(TokenStore.read(), second)
    }

    func testATokenTheServerNoLongerKnowsIsForgotten() async {
        TokenStore.keepEnded(second)
        FakeServer.reply(logout, .init(status: 401, body: #"{"error":"unauthorized"}"#))
        await SignOuts.resume()
        XCTAssertEqual(TokenStore.ended, [])
    }

    func testAnUnpairingHoldsOffWhilePairingIsRateLimited() async {
        app.signedIn(token: first)
        FakeServer.reply(logout, .init(status: 429, headers: ["retry-after": "2"]))
        app.signOut()
        await FakeServer.until("told to wait") { self.ended(first) == 1 }
        FakeServer.reply(logout, .init(body: #"{"ok":true}"#))
        let since = Date()
        await FakeServer.until("tried again") { self.ended(first) == 2 }
        XCTAssertGreaterThan(Date().timeIntervalSince(since), 1.5)
        await FakeServer.quiet(for: 0.6)
        XCTAssertEqual(ended(first), 2)
    }

    func testUnpairingWithTheKeychainUnreadableEndsTheTokenHeld() async {
        app.signedIn(token: first)
        TokenStore.clear()
        app.signOut()
        await isEnded(first)
    }

    func testTheSetupAPairingTakesThePlaceOfIsEnded() async {
        welcome.start()
        await FakeServer.until("setup's account") { TokenStore.read() == first }
        await FakeServer.quiet()
        welcome.pair(.init(code: "ABC234", name: "iPhone", visit: app.visit))
        await FakeServer.until("paired") { TokenStore.read() == second }
        await isEnded(first)
        XCTAssertEqual(ended(second), 0)
    }
}
