import XCTest

@testable import Terminus

@MainActor final class MissingActivityTests: XCTestCase {
    private var d: UserDefaults { Shared.defaults }
    private let keys = ["push.apns", "push.live", "push.start", "push.sent", "push.sentAt", "push.for", EndedTrips.key] + RunningTrips.keys
    private var before: [String: Any] = [:]
    private var live = false
    private let evening = "2026-08-26/home:evening"

    override func setUp() async throws {
        try XCTSkipUnless(LiveTrip.supported && LiveTrip.allowed)
        setClock("2026-08-26T20:31:00+08:00")
        live = TripPrefs.liveActivity
        await FakeServer.signIn()
        for k in keys {
            before[k] = d.object(forKey: k)
            d.removeObject(forKey: k)
        }
        TripPrefs.liveActivity = false
        d.set("apns:aa", forKey: "push.apns")
        await Push.send()
        FakeServer.forget()
        RunningTrips.save(["swiped": evening])
    }

    override func tearDown() async throws {
        await FakeServer.signOut()
        ServerClock.assume(skew: 0)
        TripPrefs.liveActivity = live
        for k in keys { d.removeObject(forKey: k) }
        for (k, v) in before { d.set(v, forKey: k) }
    }

    private func setClock(_ time: String) { ServerClock.assume(skew: parseISODate(time)!.timeIntervalSinceNow) }

    private func plan(_ name: String, placed: Bool, acc: Double = 10) async throws {
        let body = try String(contentsOf: fixtures.appendingPathComponent("answers/\(name).json"), encoding: .utf8)
        FakeServer.reply(FakeServer.next, .init(body: body))
        let at = placed ? (1.292, 103.772) : nil
        let answer = try await Api(token: "test-token").next(.plan, lat: at?.0, lon: at?.1, acc: at.map { _ in acc })
        await LiveTrip.update(answer)
        await Push.send()
    }

    private func told() -> [String] {
        FakeServer.asked(FakeServer.push).compactMap { $0.body?.replacingOccurrences(of: "\\/", with: "/") }.filter { $0.contains(evening) }
    }

    func testTheTripHomeStaysEndedWhenTheAppFirstAsksWithoutAPosition() async throws {
        try await plan("rest", placed: false)
        XCTAssertFalse(EndedTrips.has(evening), "nothing has said yet whether the trip is still on")
        try await plan("evening-home", placed: true)
        XCTAssertEqual(EndedTrips.all().keys.sorted(), [evening])
        XCTAssertEqual(RunningTrips.load(), [:])
        let kept = EndedTrips.all()[evening]
        try await plan("rest", placed: false)
        try await plan("evening-home", placed: true)
        XCTAssertEqual(EndedTrips.all()[evening], kept, "recorded once")
        XCTAssertEqual(told().count, 1)
    }

    func testAnAnswerWithNoTripSettlesItOnlyIfItWasAskedWithAPositionTheServerTakes() async throws {
        try await plan("rest", placed: true, acc: 500)
        XCTAssertEqual(RunningTrips.load(), ["swiped": evening], "too rough a position is no position")
        try await plan("rest", placed: true)
        XCTAssertEqual(RunningTrips.load(), [:])
        try await plan("evening-home", placed: true)
        XCTAssertFalse(EndedTrips.has(evening), "skipped, then restored on another device")
        XCTAssertEqual(told(), [])
    }

    func testAPlanWithAnotherTripSettlesItWithOrWithoutAPosition() async throws {
        for placed in [false, true] {
            RunningTrips.save(["swiped": evening])
            try await plan("missed", placed: placed)
            XCTAssertEqual(RunningTrips.load(), [:])
            try await plan("evening-home", placed: true)
            XCTAssertFalse(EndedTrips.has(evening))
        }
        XCTAssertEqual(told(), [])
    }

    func testLaunchesOfflineInBetweenLeaveItUndecided() async throws {
        for _ in 0..<3 {
            await LiveTrip.update(nil)
            try await plan("rest", placed: false)
        }
        XCTAssertEqual(RunningTrips.load(), ["swiped": evening])
        try await plan("evening-home", placed: true)
        XCTAssertTrue(EndedTrips.has(evening))
        XCTAssertEqual(told().count, 1)
    }

    func testAClassThatNeedsAStopHidesTheTripHomeAndLeavesItUndecided() async throws {
        try await plan("needs-stop", placed: true)
        XCTAssertEqual(RunningTrips.load(), ["swiped": evening])
        try await plan("evening-home", placed: true)
        XCTAssertTrue(EndedTrips.has(evening))
        XCTAssertEqual(told().count, 1)
    }

    func testAfterMidnightAClassThatNeedsAStopStillLeavesTheTripHomeUndecided() async throws {
        setClock("2026-08-27T00:30:00+08:00")
        for placed in [false, true] {
            try await plan("needs-stop", placed: placed)
            XCTAssertEqual(RunningTrips.load(), ["swiped": evening], "the trip home keeps the evening's date until the morning")
        }
        try await plan("evening-home", placed: true)
        XCTAssertEqual(EndedTrips.all().keys.sorted(), [evening])
        XCTAssertEqual(told().count, 1)
    }
}
