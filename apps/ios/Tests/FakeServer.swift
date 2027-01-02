import Foundation
import XCTest

@testable import Terminus

final class FakeServer: URLProtocol, @unchecked Sendable {
    struct Reply: Sendable {
        var status = 200
        var body = "{}"
        var headers: [String: String] = [:]
        var zhBody: String?
    }

    struct Asked: Equatable, Sendable {
        let line: String
        let query: String?
        let ifMatch: String?
        let token: String?
        let body: String?
        let isFast: Bool
    }

    private struct Out: Sendable {
        let line: String
        var isHeld = false
    }

    private struct State: Sendable {
        var asked: [Asked] = []
        var replies: [String: Reply] = [:]
        var held: Set<String> = []
        var heldFrom = ""
        var failing: [String: URLError.Code] = [:]
        var refused: Set<String> = []
        var late: Set<String> = []
        var waiting: [FakeServer] = []
        var out: [UUID: Out] = [:]
    }

    private static let state = Mutex(State())
    private static let sentAs = "x-fake-server-request"
    private let id = UUID()
    private typealias Load = @Sendable (URLRequest) async throws -> (Data, URLResponse)
    nonisolated(unsafe) private static var real: (session: URLSession, load: Load, loadWhenBack: Load)?
    @MainActor static var patience: TimeInterval = 30

    @MainActor static func start(_ replies: [String: Reply] = [:]) {
        AppModel.pollGap = 3_600
        Push.unregister = {}
        state.withLock { $0 = State(replies: replies, out: $0.out) }
        guard real == nil else { return }
        real = (Api.session, Api.load, Api.loadWhenBack)
        let c = URLSessionConfiguration.ephemeral
        c.protocolClasses = [FakeServer.self]
        let session = URLSession(configuration: c)
        Api.session = session
        Api.load = { try await sends($0, on: session) }
        Api.loadWhenBack = Api.load
    }

    static func stop() {
        releaseAll()
        if let real { (Api.session, Api.load, Api.loadWhenBack) = real }
        real = nil
    }

    private static func sends(_ request: URLRequest, on session: URLSession) async throws -> (Data, URLResponse) {
        let (id, line) = (UUID(), line(of: request))
        var request = request
        request.setValue(id.uuidString, forHTTPHeaderField: sentAs)
        state.withLock { $0.out[id] = Out(line: line) }
        defer { state.withLock { $0.out[id] = nil } }
        while state.withLock({ $0.late.contains(line) }) { try await Task.sleep(for: .milliseconds(10)) }
        return try await session.data(for: request)
    }

    static var stillOut: [String] { state.withLock { $0.out.values.filter { !$0.isHeld }.map(\.line).sorted() } }
    static func delay(_ line: String) { _ = state.withLock { $0.late.insert(line) } }
    static func arrive(_ line: String) { _ = state.withLock { $0.late.remove(line) } }

    static var asked: [String] { state.withLock { $0.asked.map(\.line) } }
    static func asked(_ line: String) -> [Asked] { state.withLock { $0.asked.filter { $0.line == line } } }
    static func asked(with token: String) -> [String] { state.withLock { $0.asked.filter { $0.token == token }.map(\.line) } }
    static var bodies: [String] { state.withLock { $0.asked.compactMap(\.body) } }
    static func forget() { state.withLock { $0.asked = [] } }
    static func reply(_ line: String, _ reply: Reply) { state.withLock { $0.replies[line] = reply } }
    static func fail(_ line: String, _ code: URLError.Code?) { state.withLock { $0.failing[line] = code } }
    static func refuse(_ token: String) { _ = state.withLock { $0.refused.insert(token) } }
    static func accept(_ token: String) { _ = state.withLock { $0.refused.remove(token) } }
    static func hold(_ line: String) { _ = state.withLock { $0.held.insert(line) } }
    static func holdOnly(tokensStarting prefix: String) { state.withLock { $0.heldFrom = prefix } }

    static func release(_ line: String) {
        let ready = state.withLock { s in
            s.held.remove(line)
            let ready = s.waiting.filter { $0.line == line }
            s.waiting.removeAll { $0.line == line }
            return ready
        }
        for r in ready { r.answer() }
    }

    static func waiting(_ line: String) -> Int { state.withLock { $0.waiting.filter { $0.line == line }.count } }

    static func requests(_ line: String) -> [UUID] { state.withLock { $0.waiting.filter { $0.line == line }.map(\.id) } }

    static func release(_ request: UUID) {
        let one = state.withLock { s in
            s.waiting.firstIndex { $0.id == request }.map { s.waiting.remove(at: $0) }
        }
        one?.answer()
    }

    static func release(_ line: String, nth n: Int) {
        let one = state.withLock { s in
            let ours = s.waiting.indices.filter { s.waiting[$0].line == line }
            return ours.indices.contains(n) ? s.waiting.remove(at: ours[n]) : nil
        }
        one?.answer()
    }

    private static func releaseAll() {
        state.withLock { $0.late = [] }
        for line in state.withLock({ $0.held }) { release(line) }
    }

    @MainActor static func until(
        _ what: String, saw: @autoclosure () -> String = "", file: StaticString = #filePath, line: UInt = #line, _ done: () -> Bool
    ) async {
        for _ in 0..<2_000 {
            if done() { return }
            try? await Task.sleep(for: .milliseconds(10))
        }
        let held = state.withLock { $0.waiting.map(\.line).sorted() }
        XCTFail("never: \(what). \(saw()) Held: \(held). Still out: \(stillOut). Last asked: \(asked.suffix(5)).", file: file, line: line)
    }

    static func midday() -> TimeInterval {
        parseISODate(OfflineDay.sgtDate(Date()) + "T12:00:00+08:00")!.timeIntervalSinceNow
    }

    static func whileHeld() async { try? await Task.sleep(for: .milliseconds(300)) }

    @MainActor static func quiet(for s: TimeInterval = 0, turns: Int = 10) async {
        var last = asked.count
        var (since, idleTurns, busyTurns) = (Date(), 0, 0)
        let end = Date().addingTimeInterval(patience)
        while idleTurns < turns || Date().timeIntervalSince(since) < s {
            try? await Task.sleep(for: .milliseconds(10))
            let (asked, out) = (asked, stillOut)
            idleTurns += 1
            guard asked.count != last || !out.isEmpty else { continue }
            busyTurns += 1
            guard busyTurns < 200 || Date() < end else {
                let what = out.isEmpty ? "still asking for \(Set(asked.suffix(5)).sorted())" : "still out: \(out)"
                return XCTFail("never quiet, \(what)")
            }
            (last, since, idleTurns) = (asked.count, Date(), 0)
        }
    }

    private static func line(of request: URLRequest) -> String { "\(request.httpMethod ?? "GET") \(request.url?.path ?? "")" }
    private var line: String { Self.line(of: request) }
    private var key: UUID { request.value(forHTTPHeaderField: Self.sentAs).flatMap(UUID.init) ?? id }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let asked = Asked(
            line: line, query: request.url?.query, ifMatch: request.value(forHTTPHeaderField: "if-match"),
            token: request.value(forHTTPHeaderField: "authorization")?.replacingOccurrences(of: "Bearer ", with: ""),
            body: request.httpBodyStream.map(Self.text), isFast: request.timeoutInterval < 10)
        let wait = Self.state.withLock { s in
            s.asked.append(asked)
            if key == id { s.out[id] = Out(line: line) }
            guard s.held.contains(line), (asked.token ?? "").hasPrefix(s.heldFrom) else { return false }
            s.waiting.append(self)
            s.out[key]?.isHeld = true
            return true
        }
        if !wait { answer() }
    }

    private func answer() {
        Self.state.withLock { $0.out[key]?.isHeld = false }
        if let code = Self.state.withLock({ $0.failing[line] }) {
            client?.urlProtocol(self, didFailWithError: URLError(code))
            return
        }
        let token = request.value(forHTTPHeaderField: "authorization")?.replacingOccurrences(of: "Bearer ", with: "")
        let refused = Self.state.withLock { s in token.map(s.refused.contains) ?? false }
        let reply = refused ? Reply(status: 401, body: #"{"error":"sign in"}"#) : Self.state.withLock { $0.replies[line] } ?? Reply()
        let asked = request.value(forHTTPHeaderField: "accept-language")
        let lang = asked.map { ["content-language": $0] } ?? [:]
        let body = asked?.hasPrefix("zh") == true ? reply.zhBody ?? reply.body : reply.body
        let http = HTTPURLResponse(
            url: request.url!, statusCode: reply.status, httpVersion: "HTTP/1.1", headerFields: lang.merging(reply.headers) { $1 })!
        client?.urlProtocol(self, didReceive: http, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {
        Self.state.withLock { s in
            s.out[id] = nil
            s.waiting.removeAll { $0 === self }
        }
    }

    private static func text(_ stream: InputStream) -> String {
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while case let n = stream.read(&buffer, maxLength: buffer.count), n > 0 { data.append(buffer, count: n) }
        return String(decoding: data, as: UTF8.self)
    }
}

extension FakeServer {
    static let next = "GET /api/me/next"
    static let day = "GET /api/me/day"
    static let me = "GET /api/me"
    static let profile = "GET /api/me/profile"
    static let devices = "GET /api/me/devices"
    static let lines = "GET /api/lines"
    static let stops = "GET /api/me/stops"
    static let campus = "GET /api/campus"
    static let push = "POST /api/me/push"
    static let ticket = "POST /api/me/restore-ticket"
    static let logout = "POST /api/auth/logout"
    static let previewImport = "POST /api/me/import/preview"
    static let applyImport = "POST /api/me/import/apply"

    @MainActor static var account: [String: Reply] {
        [
            next: Reply(body: #"{"label":"D2","mode":"trip","places":[]}"#),
            day: Reply(body: #"{"date":"\#(OfflineDay.sgtDate(ServerClock.now))","items":[]}"#),
            me: Reply(body: #"{"devices":1}"#),
            ticket: Reply(body: #"{"ticket":"ticket"}"#),
            profile: Reply(
                body: #"{"lang":"\#(Prefs.shared.lang)","clock":"\#(Prefs.shared.clock)","pinnedStops":[]}"#, headers: ["etag": "\"p1\""]),
            devices: Reply(body: #"{"devices":[]}"#),
            lines: Reply(body: #"{"lines":{"D2":{"out":3,"outText":"3 buses out"}}}"#),
            stops: Reply(body: #"{"stops":[]}"#),
            previewImport: .previewThatAdds(),
            campus: Reply(body: campus(zh: false), zhBody: campus(zh: true)),
        ]
    }

    private static func campus(zh: Bool) -> String { String(decoding: SetupFiles.campus(zh: zh)!.data, as: UTF8.self) }

    static func newAccount(_ token: String) -> [String: Reply] {
        let profile = String(decoding: SetupFiles.profile!.data, as: UTF8.self)
        return [
            "POST /api/auth/anon": Reply(
                status: 201,
                body:
                    #"{"token":"\#(token)","me":{"devices":1,"onboarding":"full"},"profile":\#(profile),"profileVersion":"\"0\""}"#
            ),
            "PUT /api/me/profile": Reply(body: profile, headers: ["etag": "\"1\""]),
            previewImport: .previewThatAdds(),
        ]
    }

    @MainActor static func signIn(_ replies: [String: Reply]? = nil) async {
        start(replies ?? account)
        await untilNowIsUp { AppModel.shared.signedIn(token: "test-token") }
        await quiet()
        forget()
    }

    @MainActor static func untilNowIsUp(_ signIn: () -> Void) async {
        let app = AppModel.shared
        app.onScreen = false
        signIn()
        for _ in 0..<100 where !app.onScreen { try? await Task.sleep(for: .milliseconds(10)) }
        app.onScreen = true
    }

    @MainActor static func signedOut(_ token: String) async {
        await until("\(token) is signed out") {
            asked(logout).contains { $0.token == token } && !TokenStore.ended.contains(token)
        }
        await quiet()
    }

    @MainActor static func signOut() async {
        AppModel.shared.clearLocal()
        release(logout)
        for _ in 0..<500 where SignOuts.waiting { try? await Task.sleep(for: .milliseconds(10)) }
        await quiet(for: 0.1)
        stop()
    }
}
