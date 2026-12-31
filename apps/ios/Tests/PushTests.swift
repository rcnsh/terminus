import XCTest

@testable import Terminus

@MainActor final class PushTests: XCTestCase {
    private var d: UserDefaults { Shared.defaults }
    private let keys = ["push.apns", "push.live", "push.start", "push.sent", "push.sentAt", "push.for", EndedTrips.key]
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

    func testSigningOutStopsPushesToThePhoneEvenOffline() {
        let real = Push.unregister
        defer { Push.unregister = real }
        var stopped = 0
        Push.unregister = { stopped += 1 }
        AppModel.shared.clearLocal()
        XCTAssertEqual(stopped, 1)
    }

    func testTheSemesterReminderIsInTheAppsLanguage() async throws {
        let was = Lang.pref
        defer { Lang.pref = was }
        let line = "GET /api/me/notice"
        FakeServer.reply(line, .init(body: #"{"notice":{"title":"Soon","body":"Import","zhTitle":"快开学了","zhBody":"导入"}}"#))
        Lang.pref = "zh"
        let zh = try await Api(token: "test-token").notice()
        XCTAssertEqual(zh.map { [$0.title, $0.body] }, ["快开学了", "导入"])
        Lang.pref = "en"
        let en = try await Api(token: "test-token").notice()
        XCTAssertEqual(en.map { [$0.title, $0.body] }, ["Soon", "Import"])
        Lang.pref = "zh"
        FakeServer.reply(line, .init(body: #"{"notice":{"title":"Soon","body":"Import"}}"#))
        let old = try await Api(token: "test-token").notice()
        XCTAssertEqual(old.map { [$0.title, $0.body] }, ["Soon", "Import"])
    }

    func testEachTokenGoesOnceAndALaunchThatChangesNothingSendsNone() async {
        await Push.send()
        XCTAssertEqual(sent(), ["apns:aa", "apnsstart:bb"])
        FakeServer.forget()
        Push.startToken = "apnsstart:bb"
        await Push.send()
        XCTAssertEqual(sent(), [])
    }

    func testAChangeOfLanguageTellsTheServerAgain() async {
        let was = Lang.pref
        defer { Lang.pref = was }
        Lang.pref = "en"
        await Push.send()
        FakeServer.forget()
        Lang.pref = "zh"
        await Push.send()
        XCTAssertEqual(sent(), ["apns:aa"])
        FakeServer.forget()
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

    func testAnEndedTripReachesTheServerEvenWhenTheFirstTryFails() async {
        await Push.send()
        EndedTrips.add("2026-08-27/4:600:UTOWN")
        FakeServer.reply(FakeServer.push, .init(status: 500))
        await Push.send()
        FakeServer.forget()
        FakeServer.reply(FakeServer.push, .init())
        await Push.send()
        XCTAssertEqual(sent(), ["apns:aa"])
        let body = FakeServer.asked(FakeServer.push).first?.body?.replacingOccurrences(of: "\\/", with: "/")
        XCTAssertTrue(body?.contains(#""ended":["2026-08-27/4:600:UTOWN"]"#) == true, body ?? "")
        FakeServer.forget()
        await Push.send()
        XCTAssertEqual(sent(), [])
    }

    func testTheWholeListOfEndedTripsGoesEachTimeAndAnEmptyOneClearsTheServers() async {
        let trip = "2026-08-27/4:600:UTOWN"
        func lists() -> [String: [String]] {
            FakeServer.asked(FakeServer.push).reduce(into: [:]) { lists, asked in
                let body = asked.body.flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) } as? [String: Any]
                guard let token = body?["token"] as? String else { return }
                lists[token] = body?["ended"] as? [String]
            }
        }
        await Push.send()
        XCTAssertEqual(lists(), ["apns:aa": []], "only the device's own registration has the list")
        FakeServer.forget()
        EndedTrips.add(trip)
        await Push.send()
        XCTAssertEqual(lists(), ["apns:aa": [trip]])
        FakeServer.forget()
        EndedTrips.forget()
        await Push.send()
        XCTAssertEqual(lists(), ["apns:aa": []])
        FakeServer.forget()
        await Push.send()
        XCTAssertEqual(sent(), [])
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
