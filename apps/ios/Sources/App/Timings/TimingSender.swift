import Foundation
import Network

struct TimingSample: Encodable, Equatable, Sendable {
    enum Connection: String, Encodable, Sendable { case wifi, cellular, unknown }

    let metric: String
    let ms: Int
    let start: String
    var connection: Connection?

    init?(_ metric: TimingMetric, ms: Double, start: TimingStart, connection: Connection?) {
        guard ms >= 0, ms <= PathClock.longestMs else { return nil }
        self.metric = metric.rawValue
        self.ms = Int(ms.rounded())
        self.start = start.rawValue
        self.connection = connection
    }
}

struct TimingQueue {
    static let most = 20
    static let gapS: TimeInterval = 60
    static let kept = 100

    private(set) var on: Bool?
    private(set) var waiting: [TimingSample] = []
    private(set) var connection: TimingSample.Connection?
    private var triedAt: Date?
    private var heldUntil = Date.distantPast

    mutating func hold(until: Date?) { heldUntil = until ?? .distantPast }

    mutating func heard(_ says: String?) {
        switch says {
        case "on": on = true
        case "off":
            on = false
            waiting = []
        default: break
        }
    }

    mutating func connected(_ now: TimingSample.Connection) {
        connection = now
        for i in waiting.indices where waiting[i].connection == nil { waiting[i].connection = now }
    }

    mutating func add(_ metric: TimingMetric, ms: Double, start: TimingStart) {
        guard on != false, let sample = TimingSample(metric, ms: ms, start: start, connection: connection) else { return }
        waiting.append(sample)
        if waiting.count > Self.kept { waiting.remove(at: Int.random(in: waiting.indices)) }
    }

    mutating func clear() { waiting = [] }

    mutating func take(now: Date, leaving: Bool = false, using random: inout some RandomNumberGenerator) -> [TimingSample] {
        guard on == true, connection != nil, !waiting.isEmpty else { return [] }
        let first = triedAt == nil
        guard leaving || (now >= heldUntil && (!first || waiting.count >= Self.most)) else { return [] }
        if let triedAt, now.timeIntervalSince(triedAt) < Self.gapS { return [] }
        triedAt = now
        let batch = Array(waiting.shuffled(using: &random).prefix(Self.most))
        waiting = []
        return batch
    }
}

final class TimingSender: Sendable {
    static let shared = TimingSender()
    static let header = "x-terminus-timings"
    static let path = "/api/timings"
    static let oneRequestIn = 10

    private struct State {
        var queue = TimingQueue()
        var monitor: NWPathMonitor?
        var answers = 0
        var frontSince: Date? = .distantPast
    }

    private let state = Mutex(State())
    private let allowed: @Sendable () -> Bool
    private let post: @Sendable (Data) async -> String?

    init(
        allowed: @escaping @Sendable () -> Bool = { CrashReporter.enabled },
        post: @escaping @Sendable (Data) async -> String? = TimingSender.post
    ) {
        self.allowed = allowed
        self.post = post
    }

    func add(_ metric: TimingMetric, ms: Double, start: TimingStart) {
        state.withLock { $0.queue.add(metric, ms: ms, start: start) }
        sendIfDue()
    }

    func hold(until: Date?) {
        state.withLock { $0.queue.hold(until: until) }
        if until == nil { sendIfDue() }
    }

    var on: Bool? { state.withLock { $0.queue.on } }

    func inFront(since: Date?) { state.withLock { $0.frontSince = since } }

    func wentAway() -> Task<Void, Never>? {
        inFront(since: nil)
        return sendIfDue(leaving: true)
    }

    static func watched(from: Date, frontSince: Date?) -> Bool { frontSince.map { from >= $0 } ?? false }

    func answered(_ path: String, says: String?, tookS: TimeInterval) {
        guard path != Self.path else { return }
        let from = Date().addingTimeInterval(-tookS)
        let (first, watched) = state.withLock { s in
            if Self.saysWhether(path) { s.queue.heard(says) }
            s.answers += 1
            return (s.answers == 1, Self.watched(from: from, frontSince: s.frontSince))
        }
        if watched, Int.random(in: 0..<Self.oneRequestIn) == 0 {
            state.withLock { $0.queue.add(.requestTotal, ms: tookS * 1000, start: first ? .cold : .warm) }
        }
        sendIfDue()
    }

    static func saysWhether(_ path: String) -> Bool { path == "/api/me" || path.hasPrefix("/api/me/") }

    func connected(_ connection: TimingSample.Connection) {
        state.withLock { $0.queue.connected(connection) }
        sendIfDue()
    }

    @discardableResult
    private func sendIfDue(now: Date = Date(), leaving: Bool = false) -> Task<Void, Never>? {
        guard state.withLock({ $0.queue.on == true }) else { return nil }
        guard allowed() else {
            state.withLock { $0.queue.clear() }
            return nil
        }
        watchConnection()
        guard now >= Quiet.until(.app) else { return nil }
        var random = SystemRandomNumberGenerator()
        let batch = state.withLock { $0.queue.take(now: now, leaving: leaving, using: &random) }
        guard !batch.isEmpty, let body = Self.body(batch) else { return nil }
        let post = post
        return Task.detached(priority: .utility) { [weak self] in self?.heard(await post(body)) }
    }

    private func heard(_ says: String?) { state.withLock { $0.queue.heard(says) } }

    private func watchConnection() {
        let monitor: NWPathMonitor? = state.withLock { s in
            guard s.monitor == nil else { return nil }
            let new = NWPathMonitor()
            s.monitor = new
            return new
        }
        guard let monitor else { return }
        monitor.pathUpdateHandler = { [weak self] path in
            self?.connected(path.usesInterfaceType(.wifi) ? .wifi : path.usesInterfaceType(.cellular) ? .cellular : .unknown)
        }
        monitor.start(queue: DispatchQueue(label: "sh.rcn.terminus.timings", qos: .utility))
    }

    static func body(_ samples: [TimingSample]) -> Data? {
        struct Batch: Encodable {
            let client = "ios"
            let version = Api.version
            let samples: [TimingSample]
        }
        return try? JSONEncoder().encode(Batch(samples: samples))
    }

    private static func post(_ body: Data) async -> String? {
        guard let url = URL(string: Api.base + path) else { return nil }
        var req = URLRequest(url: url, timeoutInterval: 15)
        req.httpMethod = "POST"
        req.httpShouldHandleCookies = false
        req.setValue("application/json", forHTTPHeaderField: "content-type")
        req.httpBody = body
        let reply = try? await Api.session.data(for: req).1 as? HTTPURLResponse
        return reply?.value(forHTTPHeaderField: header)
    }
}
