import XCTest

@testable import Terminus

@MainActor final class PushTests: XCTestCase {
    private var d: UserDefaults { Shared.defaults }
    private let keys = ["push.apns", "push.live", "push.start", "push.sent", "push.sentAt", "push.for"]
    private var before: [String: Any] = [:]
    private var live = false
    private var alerts = false

    override func setUp() async throws {
        (live, alerts) = (TripPrefs.liveActivity, TripPrefs.leaveAlerts)
        await FakeServer.signIn()
        for k in keys {
            before[k] = d.object(forKey: k)
            d.removeObject(forKey: k)
        }
        TripPrefs.liveActivity = true
        TripPrefs.leaveAlerts = false
        d.set("apns:aa", forKey: "push.apns")
        Push.startToken = "apnsstart:bb"
    }

    override func tearDown() async throws {
        await FakeServer.signOut()
        TripPrefs.liveActivity = live
        TripPrefs.leaveAlerts = alerts
        for k in keys { d.removeObject(forKey: k) }
        for (k, v) in before { d.set(v, forKey: k) }
    }

    private func sent() -> [String] {
        FakeServer.asked(FakeServer.push).map { asked in
            let body = asked.body.flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) } as? [String: Any]
            return body?["token"] as? String ?? ""
        }
    }

    func testEachTokenGoesOnceAndALaunchThatChangesNothingSendsNone() async {
        await Push.send()
        XCTAssertEqual(sent(), ["apns:aa", "apnsstart:bb"])
        FakeServer.forget()
        Push.startToken = "apnsstart:bb"
        await Push.send()
        XCTAssertEqual(sent(), [])
    }

    func testATripThatStartsSendsItsTokenAndThatItRuns() async {
        await Push.send()
        FakeServer.forget()
        Push.liveToken = "apnsla:cc"
        for _ in 0..<4 { await Push.send() }
        XCTAssertEqual(sent(), ["apns:aa", "apnsla:cc"])
        XCTAssertTrue(FakeServer.asked(FakeServer.push).first?.body?.contains(#""activity":true"#) == true)
        FakeServer.forget()
        Push.liveToken = nil
        await Push.send()
        Push.liveToken = "apnsla:cc"
        await Push.send()
        XCTAssertEqual(sent(), ["apns:aa", "apns:aa", "apnsla:cc"], "the server forgot it when the trip ended")
    }

    func testTurningTheLiveActivityOffAndOnSendsTheStartTokenAgain() async {
        await Push.send()
        TripPrefs.liveActivity = false
        await Push.send()
        FakeServer.forget()
        TripPrefs.liveActivity = true
        await Push.send()
        XCTAssertEqual(sent(), ["apns:aa", "apnsstart:bb"])
    }

    func testATokenThatFailedGoesAgainAlone() async {
        FakeServer.reply(FakeServer.push, .init(status: 500))
        await Push.send()
        XCTAssertEqual(sent(), ["apns:aa"])
        XCTAssertNil(d.object(forKey: "push.sentAt"))
        FakeServer.reply(FakeServer.push, .init())
        await Push.send()
        XCTAssertEqual(sent(), ["apns:aa", "apns:aa", "apnsstart:bb"])
    }

    func testEverythingGoesAgainAfterTwelveHoursOrToAnotherSession() async {
        await Push.send()
        d.set(Date().addingTimeInterval(-Push.resend), forKey: "push.sentAt")
        FakeServer.forget()
        await Push.send()
        XCTAssertEqual(sent(), ["apns:aa", "apnsstart:bb"])
        TokenStore.save("another-token")
        FakeServer.forget()
        await Push.send()
        XCTAssertEqual(sent(), ["apns:aa", "apnsstart:bb"])
    }
}
