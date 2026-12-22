import Foundation
import Testing

@testable import Terminus

@Suite struct TimingsTests {
    private func timing(_ ms: Int) -> Timing { Timing(metric: "tab_switch", ms: ms, start: .warm, connection: .wifi) }
    private let now = Date(timeIntervalSince1970: 1_000)

    @Test func nothingGoesBeforeTheServerHasSpoken() {
        var q = TimingQueue()
        q.add(timing(1))
        #expect(q.take(now: now) == [])
        q.hear(nil)
        #expect(q.take(now: now) == [])
        q.hear("on")
        #expect(q.take(now: now) == [timing(1)])
    }

    @Test func offDropsWhatWaitsAndTakesNoMore() {
        var q = TimingQueue()
        q.hear("on")
        q.add(timing(1))
        q.hear("off")
        #expect(q.waiting.isEmpty)
        q.add(timing(2))
        q.hear("on")
        #expect(q.take(now: now) == [])
    }

    @Test func aMissingOrUnknownHeaderChangesNothing() {
        var q = TimingQueue()
        q.hear("on")
        q.hear(nil)
        q.hear("maybe")
        #expect(q.state == .on)
    }

    @Test func aMinuteApartAtLeast() {
        var q = TimingQueue()
        q.hear("on")
        q.add(timing(1))
        #expect(q.take(now: now).count == 1)
        q.add(timing(2))
        #expect(q.take(now: now.addingTimeInterval(59)) == [])
        #expect(q.take(now: now.addingTimeInterval(60)) == [timing(2)])
    }

    @Test func aBatchTakenIsGoneWhateverBecomesOfIt() {
        var q = TimingQueue()
        q.hear("on")
        q.add(timing(1))
        _ = q.take(now: now)
        #expect(q.take(now: now.addingTimeInterval(600)) == [])
    }

    @Test func atMostTwentyAndTheRestAreLeftToChance() {
        var q = TimingQueue()
        q.hear("on")
        for i in 0..<20 { q.add(timing(i)) }
        var offered: [Int] = []
        q.add(timing(100)) {
            offered.append($0)
            return 3
        }
        q.add(timing(101)) {
            offered.append($0)
            return 20
        }
        #expect(offered == [21, 22])
        #expect(q.waiting.count == 20)
        #expect(q.waiting[3] == timing(100))
        #expect(!q.waiting.contains(timing(101)))
    }

    @Test func onlyTheSignedInAnswersCarryTheSwitch() {
        #expect(Timings.says("/api/me"))
        #expect(Timings.says("/api/me/next"))
        #expect(!Timings.says("/api/menu"))
        #expect(!Timings.says("/api/campus"))
    }

    @Test func theTimingsRequestIsNeverTimed() {
        #expect(Timings.sampled("/api/me/next", fromCache: false, roll: 0))
        #expect(!Timings.sampled("/api/me/next", fromCache: false, roll: 1))
        #expect(!Timings.sampled("/api/timings", fromCache: false, roll: 0))
    }

    @Test func anAnswerFromTheCacheIsNoRequest() async throws {
        let url = try #require(URL(string: "http://localhost/map/style.json"))
        let kept = try #require(
            HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: ["cache-control": "max-age=3600"]))
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = URLCache(memoryCapacity: 1_000_000, diskCapacity: 0)
        let req = URLRequest(url: url, cachePolicy: .returnCacheDataDontLoad)
        config.urlCache?.storeCachedResponse(CachedURLResponse(response: kept, data: Data("{}".utf8)), for: req)
        let source = Timings.Source()
        let (data, _) = try await URLSession(configuration: config).data(for: req, delegate: source)
        #expect(data == Data("{}".utf8))
        #expect(source.wasCache)
        #expect(!Timings.sampled("/map/style.json", fromCache: source.wasCache, roll: 0))
    }

    @Test func offInTheReplyToABatchIsHeard() async throws {
        try #require(Timings.wanted)
        let url = try #require(URL(string: "http://localhost/api/timings"))
        let off = try #require(HTTPURLResponse(url: url, statusCode: 204, httpVersion: nil, headerFields: [Timings.header: "off"]))
        await Timings.send([timing(1)], version: "3.12.2") { _ in (Data(), off) }
        #expect(!Timings.wanted)
    }

    @Test func aWiredMacIsUnknown() {
        #expect(Timings.connection(wifi: true, cellular: false) == .wifi)
        #expect(Timings.connection(wifi: false, cellular: true) == .cellular)
        #expect(Timings.connection(wifi: false, cellular: false) == .unknown)
    }

    @Test func theBatchHoldsOnlyWhatTheServerTakes() throws {
        #expect(Timings.body([timing(690)], version: nil) == nil)
        let body = try #require(Timings.body([timing(690)], version: "3.12.2"))
        let json = try #require(try JSONSerialization.jsonObject(with: body) as? NSDictionary)
        let sample = ["metric": "tab_switch", "ms": 690, "start": "warm", "connection": "wifi"] as [String: Any]
        #expect(json == ["client": "mac", "version": "3.12.2", "samples": [sample]] as NSDictionary)
    }

    @Test func theMetricsSentAreTheServersOwn() throws {
        let contract = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../api/src/timings-contract.ts")
        let text = try String(contentsOf: contract, encoding: .utf8)
        for wait in Wait.allCases { #expect(text.contains("'\(wait.rawValue)'") == wait.sent) }
    }
}
