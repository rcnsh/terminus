import Foundation
import Testing

@testable import Terminus

private let tokenStart = "a-token-only-tests-send"

final class FakeServer: URLProtocol, @unchecked Sendable {
    private struct State {
        var asked: [String] = []
        var queries: [String: [String]] = [:]
        var places: [String: [String?]] = [:]
        var held: Set<String> = []
        var waiting: [FakeServer] = []
        var statuses: [String: Int] = [:]
        var bodies: [String: String] = [:]
        var senders: [String: [String]] = [:]
        var sent: [String: Data] = [:]
        var servers: Set<String> = []
        var perPlace: [String: (status: Int, body: String)] = [:]
        var ended: Set<String> = []
    }

    private let id = UUID()
    private static let lock = NSLock()
    nonisolated(unsafe) private static var state = State()
    nonisolated(unsafe) private static var current = tokenStart

    static var token: String { lock.withLock { current } }
    static func newToken() { lock.withLock { current = "\(tokenStart)-\(UUID().uuidString)" } }

    static var replies: [String: String] {
        [
            "/api/me/next": #"{"label":"D2","mode":"trip","places":[{"key":"mrt","label":"KR MRT"}]}"#,
            "/api/me/day": #"{"date":"\#(OfflineDay.sgtDate(ServerClock.now))","items":[]}"#,
            "/api/me/profile": #"{"lang":"auto"}"#,
            "/api/auth/anon":
                #"{"token":"THE-TOKEN","me":{"devices":1},"profile":{"lang":"auto","home":null},"profileVersion":"\"0\""}"#,
            "/api/me/nearby": #"{"stops":[]}"#,
            "/api/me/signal": #"{"label":"D2","mode":"trip","places":[]}"#,
            "/api/me/import/preview": previewThatAdds,
        ]
    }

    static var asked: [String] { lock.withLock { state.asked } }
    static var servers: Set<String> { lock.withLock { state.servers } }
    static func queries(_ path: String) -> [String] { lock.withLock { state.queries[path] ?? [] } }
    static func latitudes(_ path: String) -> [String?] { lock.withLock { state.places[path] ?? [] } }

    private static let registered = URLProtocol.registerClass(FakeServer.self)

    static func start(holding: Set<String> = []) {
        lock.withLock { state = State(held: holding) }
        _ = registered
    }

    static func hold(_ paths: String...) { lock.withLock { state.held.formUnion(paths) } }
    static func answer(_ path: String, to token: String, with body: String) {
        lock.withLock { state.bodies["\(path) \(token)"] = body }
    }
    static func answer(_ path: String, from lat: String?, status: Int = 200, with body: String) {
        lock.withLock { state.perPlace["\(path) \(lat ?? "-")"] = (status, body) }
    }
    static func changes(from token: String) -> [String] {
        lock.withLock { state.senders.filter { $0.value.contains(token) }.keys.filter { $0.contains(" ") && !$0.hasPrefix("GET ") } }
    }
    static func sent(_ path: String) -> [String: Any]? {
        lock.withLock { state.sent[path] }.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    }
    static func senders(_ path: String) -> [String] { lock.withLock { state.senders[path] ?? [] } }
    static func answer(_ path: String, status: Int) { lock.withLock { state.statuses[path] = status } }
    static func end(_ token: String) { _ = lock.withLock { state.ended.insert(token) } }

    static func release(_ path: String) {
        let ready = lock.withLock {
            state.held.remove(path)
            let ready = state.waiting.filter { $0.path == path }
            state.waiting.removeAll { $0.path == path }
            return ready
        }
        for r in ready { r.answer() }
    }

    static func releaseFirst(_ path: String, saying body: String) { releaseNth(0, path, saying: body) }

    static func releaseNth(_ n: Int, _ path: String, saying body: String? = nil) {
        let one = lock.withLock {
            let ours = state.waiting.indices.filter { state.waiting[$0].path == path }
            return ours.indices.contains(n) ? state.waiting.remove(at: ours[n]) : nil
        }
        one?.answer(body)
    }
    static func requests(_ path: String) -> [UUID] { lock.withLock { state.waiting.filter { $0.path == path }.map(\.id) } }
    static func release(_ request: UUID, saying body: String?) {
        let one = lock.withLock {
            state.waiting.firstIndex { $0.id == request }.map { state.waiting.remove(at: $0) }
        }
        one?.answer(body)
    }
    static func hasLanded(_ paths: String...) async -> Bool {
        let open = await URLSession.shared.allTasks.compactMap(\.originalRequest).filter {
            paths.contains($0.url?.path ?? "") && $0.value(forHTTPHeaderField: "authorization")?.contains(token) == true
        }
        return open.count == paths.map(waiting).reduce(0, +)
    }
    static func waiting(_ path: String) -> Int { lock.withLock { state.waiting.filter { $0.path == path }.count } }

    private var token: String { String((request.value(forHTTPHeaderField: "authorization") ?? "").dropFirst("Bearer ".count)) }
    private var path: String { request.url?.path ?? "" }
    private var body: Data? {
        guard let stream = request.httpBodyStream else { return request.httpBody }
        stream.open()
        defer { stream.close() }
        var (all, some) = (Data(), [UInt8](repeating: 0, count: 4096))
        while case let n = stream.read(&some, maxLength: some.count), n > 0 { all.append(contentsOf: some.prefix(n)) }
        return all
    }
    private var lat: String? {
        request.url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false) }?.queryItems?.first { $0.name == "lat" }?.value
    }

    override class func canInit(with request: URLRequest) -> Bool {
        request.value(forHTTPHeaderField: "authorization")?.hasPrefix("Bearer \(tokenStart)") == true
            || [
                "/api/auth/anon", "/api/pair", "/api/pair/check", "/favicon.svg",
            ].contains(request.url?.path)
    }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let wait = Self.lock.withLock {
            guard token.isEmpty || token.hasPrefix(Self.current) else { return false }
            Self.state.asked.append(path)
            Self.state.queries[path, default: []].append(request.url?.query ?? "")
            Self.state.servers.insert(String((request.url?.absoluteString ?? "").prefix { $0 != "?" }.dropLast(path.count)))
            Self.state.places[path, default: []].append(lat)
            Self.state.sent[path] = body
            Self.state.senders[path, default: []].append(token)
            Self.state.senders["\(request.httpMethod ?? "GET") \(path)", default: []].append(token)
            guard Self.state.held.contains(path) else { return false }
            Self.state.waiting.append(self)
            return true
        }
        if !wait { answer() }
    }

    private func answer(_ body: String? = nil) {
        let (status, own) = Self.lock.withLock {
            let here = Self.state.perPlace["\(path) \(lat ?? "-")"]
            let ended = Self.state.ended.contains(token) && path != "/api/auth/logout"
            return (
                ended
                    ? 401
                    : here?.status ?? Self.state.statuses["\(request.httpMethod ?? "GET") \(path)"] ?? Self.state.statuses[path] ?? 200,
                here?.body ?? Self.state.bodies["\(path) \(token)"]
            )
        }
        if status < 0 {
            client?.urlProtocol(self, didFailWithError: URLError(URLError.Code(rawValue: status)))
            return
        }
        let http = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: [:])!
        client?.urlProtocol(self, didReceive: http, cacheStoragePolicy: .notAllowed)
        let said = (body ?? own ?? Self.replies[path] ?? "{}").replacingOccurrences(of: "THE-TOKEN", with: Self.token)
        client?.urlProtocol(self, didLoad: Data(said.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() { Self.lock.withLock { Self.state.waiting.removeAll { $0 === self } } }
}

@MainActor func until(within seconds: Int = 30, at place: SourceLocation = #_sourceLocation, _ done: () async -> Bool) async {
    let end = ContinuousClock.now + .seconds(seconds)
    while ContinuousClock.now < end {
        if await done() { return }
        try? await Task.sleep(for: .milliseconds(10))
    }
    Issue.record("still waiting after \(seconds) s", sourceLocation: place)
}

extension TokenStoreTests {
    @MainActor func launched(holding: Set<String> = [], from locator: Locator = Locator()) async -> AppModel {
        #expect(TokenStore.write(FakeServer.token))
        FakeServer.start(holding: holding)
        let app = AppModel(snapshot: true, locator: locator)
        app.paired = true
        app.start(waiting: true)
        return app
    }

    @MainActor func queuedRefreshesStart() async { await Task { @MainActor in }.value }

    @MainActor func quit(_ app: AppModel) {
        app.stop()
        app.paired = false
        app.forgetAccount()
        app.needsSetup = false
        app.wasRemoved = false
        _ = TokenStore.write(nil)
        try? FileManager.default.removeItem(at: dir)
    }

    @MainActor @Test func aLaunchAsksForTheCardTheDayAndTheProfileOnceEach() async {
        let app = await launched()
        defer { quit(app) }
        await until { app.day != nil && FakeServer.asked.count >= 3 }
        try? await Task.sleep(for: .milliseconds(200))
        #expect(FakeServer.asked.sorted() == ["/api/me/day", "/api/me/next", "/api/me/profile"])
    }

    @MainActor @Test(arguments: ["12", "24"]) func timesFollowTheAccountsClockWithoutOpeningSettings(_ clock: String) async {
        #expect(TokenStore.write(FakeServer.token))
        FakeServer.start()
        FakeServer.answer("/api/me/profile", to: FakeServer.token, with: #"{"lang":"auto","clock":"\#(clock)"}"#)
        Clock.pref = clock == "12" ? "24" : "12"
        let app = AppModel(snapshot: true)
        app.paired = true
        defer { quit(app) }
        await app.refresh()
        await until { Clock.pref == clock }
        let afternoon = parseISODate("2026-08-27T10:36:00Z")!
        #expect(campusTime(afternoon).contains(clock == "12" ? "6:36" : "18:36"))

        let other = clock == "12" ? "false" : "true"
        FakeServer.answer(
            "/api/me/next", to: FakeServer.token, with: #"{"label":"D2","mode":"trip","places":[],"card":{"kind":"trip","h12":\#(other)}}"#)
        app.planFetched = nil
        await app.refresh()
        #expect(campusTime(afternoon).contains(clock == "12" ? "18:36" : "6:36"), "the clock was changed on another device")
        #expect(Clock.pref == clock, "what a card uses is not taken for the setting")
        app.forgetAccount()
        #expect(Clock.pref == "auto" && Clock.answered == nil)
    }

    @MainActor @Test func aClockPickedWhileTheProfileLoadsIsKept() async {
        #expect(TokenStore.write(FakeServer.token))
        FakeServer.start(holding: ["/api/me/profile"])
        let app = AppModel(snapshot: true)
        app.paired = true
        defer { quit(app) }
        Clock.pref = "12"
        await app.refresh()
        await until { FakeServer.waiting("/api/me/profile") == 1 }
        Clock.pref = "24"
        FakeServer.release("/api/me/profile")
        try? await Task.sleep(for: .milliseconds(200))
        #expect(Clock.pref == "24")
    }

    @MainActor @Test func theDayComesWithTheCardNotAfterIt() async {
        let app = await launched(holding: ["/api/me/next"])
        defer { quit(app) }
        await until { app.day != nil }
        #expect(app.day != nil && app.plan == nil)
        FakeServer.release("/api/me/next")
        await until { app.plan != nil }
        try? await Task.sleep(for: .milliseconds(200))
        #expect(FakeServer.asked.filter { $0 == "/api/me/day" }.count == 1)
    }

    @MainActor @Test func openingThePopoverJoinsTheRequestOnItsWay() async {
        let app = await launched(holding: ["/api/me/next"])
        defer { quit(app) }
        await until { FakeServer.asked.contains("/api/me/next") }
        app.popoverOpen = true
        try? await Task.sleep(for: .milliseconds(100))
        #expect(app.plan == nil)
        FakeServer.release("/api/me/next")
        await until { app.plan != nil }
        try? await Task.sleep(for: .milliseconds(200))
        #expect(app.plan != nil)
        #expect(FakeServer.asked.filter { $0 == "/api/me/next" }.count == 1)
    }
}

@Test func onlyARecentRequestOfTheLoopsOwnForTheSameThingIsJoined() {
    let now = Date()
    let flight = AppModel.Flight(target: .plan, nearby: false, looped: true, at: now)
    #expect(flight.answers(.plan, nearby: false, now: now.addingTimeInterval(9)))
    #expect(!flight.answers(.plan, nearby: false, now: now.addingTimeInterval(10)))
    #expect(!flight.answers(.plan, nearby: true, now: now))
    #expect(!flight.answers(.place(key: "mrt"), nearby: false, now: now))
    let rerun = AppModel.Flight(target: .plan, nearby: false, looped: false, at: now)
    #expect(!rerun.answers(.plan, nearby: false, now: now))
}
