import XCTest

@testable import Terminus

final class TimingSenderTests: XCTestCase {
    private var random = SystemRandomNumberGenerator()

    private func queue(says: String?, samples: Int, connection: TimingSample.Connection? = .wifi) -> TimingQueue {
        var q = TimingQueue()
        if let connection { q.connected(connection) }
        q.heard(says)
        for i in 0..<samples { q.add(.tabSwitch, ms: Double(i), start: .warm) }
        return q
    }

    func testNeverSendsBeforeTheServerHasSaid() {
        var q = queue(says: nil, samples: 3)
        XCTAssertEqual(q.take(now: Date(), leaving: true, using: &random), [])
        XCTAssertEqual(q.waiting.count, 3)
        q.heard("on")
        XCTAssertEqual(q.take(now: Date(), leaving: true, using: &random).count, 3)
    }

    func testOffDropsWhatIsWaitingAndTakesNoMore() {
        var q = queue(says: "on", samples: 5)
        q.heard("off")
        XCTAssertEqual(q.waiting, [])
        q.add(.tabSwitch, ms: 1, start: .warm)
        XCTAssertEqual(q.waiting, [])
        XCTAssertEqual(q.take(now: Date(), using: &random), [])
    }

    func testAnAnswerWithoutTheHeaderChangesNothing() {
        var q = queue(says: "on", samples: 1)
        q.heard(nil)
        XCTAssertEqual(q.on, true)
        XCTAssertEqual(q.waiting.count, 1)
    }

    func testOneBatchAMinute() {
        let now = Date()
        var q = queue(says: "on", samples: 1)
        XCTAssertEqual(q.take(now: now, leaving: true, using: &random).count, 1)
        q.add(.tabSwitch, ms: 2, start: .warm)
        XCTAssertEqual(q.take(now: now.addingTimeInterval(59), using: &random), [])
        XCTAssertEqual(q.take(now: now.addingTimeInterval(60), using: &random).count, 1)
    }

    func testARandomTwentyWhenMoreAreWaiting() {
        var firsts = Set<[Int]>()
        for _ in 0..<5 {
            var q = queue(says: "on", samples: 60)
            let batch = q.take(now: Date(), using: &random)
            XCTAssertEqual(batch.count, 20)
            XCTAssertEqual(Set(batch.map(\.ms)).count, 20)
            XCTAssertEqual(q.waiting, [], "what isn't sent is dropped")
            firsts.insert(batch.map(\.ms).sorted())
        }
        XCTAssertGreaterThan(firsts.count, 1)
    }

    func testWaitsForTheConnectionThenNamesIt() {
        var q = queue(says: "on", samples: 2, connection: nil)
        XCTAssertEqual(q.take(now: Date(), leaving: true, using: &random), [])
        q.connected(.cellular)
        XCTAssertEqual(q.take(now: Date(), leaving: true, using: &random).map(\.connection), [.cellular, .cellular])
    }

    func testKeepsAtMostAHundredWaiting() {
        XCTAssertEqual(queue(says: nil, samples: 150).waiting.count, 100)
    }

    func testOnlyTheServersMetrics() throws {
        let contract = try String(
            contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent()
                .appendingPathComponent("../../api/src/timings-contract.ts"), encoding: .utf8)
        let list = try XCTUnwrap(contract.split(separator: "TIMING_METRICS = [").last?.split(separator: "]").first)
        let theirs = list.split(separator: "'").map(String.init).filter { $0.contains("_") }
        XCTAssertEqual(Set(TimingMetric.allCases.map(\.rawValue)), Set(theirs))
        XCTAssertNil(TimingSample(.tabSwitch, ms: 120_001, start: .cold, connection: .wifi))
        XCTAssertNil(TimingSample(.tabSwitch, ms: -1, start: .cold, connection: .wifi))
    }

    func testTheBodyIsTheContractsAndNothingMore() throws {
        let sample = try XCTUnwrap(TimingSample(.launchFirstCard, ms: 690.4, start: .cold, connection: .wifi))
        let body = try XCTUnwrap(TimingSender.body([sample]))
        let sent = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        XCTAssertEqual(Set(sent.keys), ["client", "version", "samples"])
        XCTAssertEqual(sent["client"] as? String, "ios")
        XCTAssertEqual(sent["version"] as? String, Api.version)
        let first = try XCTUnwrap((sent["samples"] as? [[String: Any]])?.first)
        XCTAssertEqual(Set(first.keys), ["metric", "ms", "start", "connection"])
        XCTAssertEqual(first["ms"] as? Int, 690)
    }

    func testOnlyAnswersAboutMeSayWhether() {
        XCTAssertTrue(TimingSender.saysWhether("/api/me"))
        XCTAssertTrue(TimingSender.saysWhether("/api/me/next"))
        XCTAssertFalse(TimingSender.saysWhether("/api/menu"))
        XCTAssertFalse(TimingSender.saysWhether("/api/campus"))
    }

    func testAFailedBatchIsNotSentAgain() async throws {
        let posted = expectation(description: "posted once")
        let sender = TimingSender(allowed: { true }) { _ in
            posted.fulfill()
            return nil
        }
        sender.connected(.wifi)
        sender.answered("/api/me", says: "on", tookS: 0.1)
        sender.add(.tabSwitch, ms: 100, start: .warm)
        _ = sender.wentAway()
        await fulfillment(of: [posted], timeout: 5)
        sender.answered("/api/me", says: "on", tookS: 0.1)
        try await Task.sleep(for: .milliseconds(50))
    }

    func testTheCrashReportSwitchSilencesTimingsToo() async throws {
        let never = expectation(description: "posted")
        never.isInverted = true
        let sender = TimingSender(allowed: { false }) { _ in
            never.fulfill()
            return nil
        }
        sender.connected(.wifi)
        sender.answered("/api/me", says: "on", tookS: 0.1)
        sender.add(.tabSwitch, ms: 100, start: .warm)
        _ = sender.wentAway()
        await fulfillment(of: [never], timeout: 0.2)
    }

    func testAShortVisitSendsEverythingWhenItEnds() {
        let now = Date()
        var q = queue(says: "on", samples: 8)
        XCTAssertEqual(q.take(now: now, using: &random), [], "more is to come")
        XCTAssertEqual(q.take(now: now, leaving: true, using: &random).count, 8)
        q.add(.tabSwitch, ms: 1, start: .warm)
        XCTAssertEqual(q.take(now: now.addingTimeInterval(59), leaving: true, using: &random), [], "one a minute still")
        XCTAssertEqual(q.take(now: now.addingTimeInterval(60), using: &random).count, 1)
    }

    func testAFullFirstBatchGoesWithoutWaiting() {
        var q = queue(says: "on", samples: TimingQueue.most)
        XCTAssertEqual(q.take(now: Date(), using: &random).count, TimingQueue.most)
    }

    func testTheFirstBatchWaitsForTheLaunchToEnd() {
        let now = Date()
        var q = queue(says: "on", samples: 20)
        q.hold(until: now.addingTimeInterval(120))
        XCTAssertEqual(q.take(now: now, using: &random), [])
        q.add(.launchFirstCard, ms: 2, start: .cold)
        q.hold(until: nil)
        XCTAssertEqual(q.take(now: now, using: &random).count, 20)
    }

    func testAHoldDoesNotOutliveTheLongestWait() {
        let now = Date()
        var q = queue(says: "on", samples: 20)
        q.hold(until: now.addingTimeInterval(120))
        XCTAssertEqual(q.take(now: now.addingTimeInterval(120), using: &random).count, 20)
    }

    func testOffInTheReplyToABatchIsHeard() async throws {
        let batches = Mutex(0)
        let sender = TimingSender(allowed: { true }) { _ in
            batches.withLock { $0 += 1 }
            return "off"
        }
        sender.connected(.wifi)
        sender.answered("/api/me", says: "on", tookS: 0.1)
        sender.add(.tabSwitch, ms: 100, start: .warm)
        _ = sender.wentAway()
        for _ in 0..<100 where sender.on != false { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(sender.on, false)
        XCTAssertEqual(batches.withLock { $0 }, 1)
    }

    func testARequestNobodyWatchedToTheEndIsNotASample() {
        let now = Date()
        XCTAssertTrue(TimingSender.watched(from: now, frontSince: .distantPast))
        XCTAssertFalse(TimingSender.watched(from: now, frontSince: nil))
        XCTAssertFalse(TimingSender.watched(from: now, frontSince: now.addingTimeInterval(1)))
    }
}
