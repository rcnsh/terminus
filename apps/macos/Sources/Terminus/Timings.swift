import Foundation
import Network

struct Timing: Encodable, Equatable, Sendable {
    enum Start: String, Encodable { case cold, warm }
    enum Connection: String, Encodable { case wifi, cellular, unknown }

    let metric: String
    let ms: Int
    let start: Start
    let connection: Connection
}

struct TimingQueue {
    enum Switch { case unheard, on, off }

    static let most = 20
    static let longestMs = 120_000.0
    static let betweenS: TimeInterval = 60

    private(set) var state = Switch.unheard
    private(set) var waiting: [Timing] = []
    private var offered = 0
    private var lastTaken: Date?

    mutating func hear(_ header: String?) {
        switch header {
        case "on": state = .on
        case "off":
            state = .off
            drop()
        default: break
        }
    }

    mutating func drop() {
        waiting = []
        offered = 0
    }

    mutating func add(_ timing: Timing, pick: (Int) -> Int = { Int.random(in: 0..<$0) }) {
        guard state != .off else { return }
        offered += 1
        if waiting.count < Self.most {
            waiting.append(timing)
        } else {
            let i = pick(offered)
            if i < Self.most { waiting[i] = timing }
        }
    }

    mutating func take(now: Date) -> [Timing] {
        guard state == .on, !waiting.isEmpty else { return [] }
        if let lastTaken, now.timeIntervalSince(lastTaken) < Self.betweenS { return [] }
        lastTaken = now
        defer { drop() }
        return waiting
    }
}

enum Timings {
    static let header = "x-terminus-timings"
    static let path = "/api/timings"
    private static let oneRequestIn = 10

    private static let lock = NSLock()
    nonisolated(unsafe) private static var queue = TimingQueue()
    nonisolated(unsafe) private static var connection = Timing.Connection.unknown
    nonisolated(unsafe) private static var due = false

    static var wanted: Bool { CrashReporter.enabled && lock.withLock { queue.state != .off } }

    static func on(_ path: NWPath) {
        let now = connection(wifi: path.usesInterfaceType(.wifi), cellular: path.usesInterfaceType(.cellular))
        lock.withLock { connection = now }
    }

    static func connection(wifi: Bool, cellular: Bool) -> Timing.Connection { wifi ? .wifi : cellular ? .cellular : .unknown }

    static func says(_ path: String) -> Bool { path == "/api/me" || path.hasPrefix("/api/me/") }

    static func sampled(_ path: String, fromCache: Bool, roll: Int) -> Bool { path != Self.path && !fromCache && roll == 0 }

    static func answered(_ path: String, _ response: HTTPURLResponse?, began: TimeInterval, fromCache: Bool) {
        if says(path) { hear(response) }
        guard response != nil, sampled(path, fromCache: fromCache, roll: Int.random(in: 0..<oneRequestIn)) else { return }
        let wanted = wanted
        let at = Marks.now
        Task { @MainActor in if wanted { Marks.took(.requestTotal, begun: began, at: at) } else { Marks.passed(.requestTotal) } }
    }

    private static func hear(_ response: HTTPURLResponse?) {
        guard let said = response?.value(forHTTPHeaderField: header) else { return }
        lock.withLock { queue.hear(said) }
        schedule()
    }

    static func add(_ lap: Stopwatch.Lap) {
        guard CrashReporter.enabled else { return lock.withLock { queue.drop() } }
        guard lap.ms <= TimingQueue.longestMs else { return }
        lock.withLock {
            queue.add(
                Timing(metric: lap.wait.rawValue, ms: Int(lap.ms.rounded()), start: lap.cold ? .cold : .warm, connection: connection))
        }
        schedule()
    }

    private static func schedule() {
        let start = lock.withLock {
            guard !due, queue.state == .on, !queue.waiting.isEmpty else { return false }
            due = true
            return true
        }
        guard start else { return }
        Task.detached(priority: .utility) {
            try? await Task.sleep(for: .seconds(TimingQueue.betweenS), tolerance: .seconds(5))
            let batch = lock.withLock {
                due = false
                if !CrashReporter.enabled { queue.drop() }
                return queue.take(now: Date())
            }
            if !batch.isEmpty { await send(batch) }
        }
    }

    final class Source: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
        private let lock = NSLock()
        private var kinds: [URLSessionTaskMetrics.ResourceFetchType] = []

        var wasCache: Bool { lock.withLock { kinds.contains(.localCache) && !kinds.contains(.networkLoad) } }

        func urlSession(_ session: URLSession, task: URLSessionTask, didFinishCollecting metrics: URLSessionTaskMetrics) {
            lock.withLock { kinds += metrics.transactionMetrics.map(\.resourceFetchType) }
        }
    }

    static func body(_ batch: [Timing], version: String?) -> Data? {
        struct Batch: Encodable {
            var client = "mac"
            let version: String
            let samples: [Timing]
        }
        guard let version else { return nil }
        return try? JSONEncoder().encode(Batch(version: version, samples: batch))
    }

    static func send(
        _ batch: [Timing], version: String? = Api.version,
        by fetch: (URLRequest) async throws -> (Data, URLResponse) = { try await session.data(for: $0) }
    ) async {
        guard let url = URL(string: Api.base + path), let body = body(batch, version: version) else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "content-type")
        req.httpBody = body
        if let (_, response) = try? await fetch(req) { hear(response as? HTTPURLResponse) }
    }

    private static let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.httpCookieStorage = nil
        c.httpShouldSetCookies = false
        c.urlCache = nil
        c.timeoutIntervalForRequest = 20
        return URLSession(configuration: Bench.guarded(c))
    }()
}
