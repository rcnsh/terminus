import Foundation
import Testing

@testable import TerminusWatch

private let pairing = "POST /api/pair"
private let logout = "POST /api/auth/logout"

private final class PairServer: URLProtocol, @unchecked Sendable {
    private struct State: Sendable {
        var asked: [(line: String, token: String?)] = []
        var replies: [(status: Int, body: String)] = []
        var waiting: [PairServer] = []
    }

    private static let state = Mutex(State())

    static func start() -> URLSession {
        state.withLock { $0 = State() }
        let c = URLSessionConfiguration.ephemeral
        c.protocolClasses = [PairServer.self]
        return URLSession(configuration: c)
    }

    static var waiting: Int { state.withLock { $0.waiting.count } }
    static func asked(_ line: String) -> [String?] { state.withLock { $0.asked.filter { $0.line == line }.map(\.token) } }

    static func answerPairing(_ status: Int, _ body: String) {
        let first = state.withLock { $0.waiting.isEmpty ? nil : $0.waiting.removeFirst() }
        first?.answer(status, body)
    }

    private var line: String { "\(request.httpMethod ?? "GET") \(request.url?.path ?? "")" }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let token = request.value(forHTTPHeaderField: "authorization")?.replacingOccurrences(of: "Bearer ", with: "")
        let held = Self.state.withLock { s in
            s.asked.append((line, token))
            if line == pairing { s.waiting.append(self) }
            return line == pairing
        }
        if !held { answer(200, "{}") }
    }

    override func stopLoading() {}

    private func answer(_ status: Int, _ body: String) {
        let http = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: nil)!
        client?.urlProtocol(self, didReceive: http, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

@MainActor @Suite(.serialized) struct WatchPairingTests {
    private func code(_ c: String) -> WatchHandoff.Code { .init(code: c, lang: "en", clock: "auto", sentAt: Date()) }

    private func until(_ done: () -> Bool) async -> Bool {
        for _ in 0..<500 {
            if done() { return true }
            try? await Task.sleep(for: .milliseconds(10))
        }
        return false
    }

    private func signedInWatch(_ run: (WatchModel) async throws -> Void) async throws {
        let real = Api.session
        Api.session = PairServer.start()
        defer {
            TokenStore.clear()
            WatchSession.out = nil
            Api.session = real
        }
        try #require(TokenStore.save("old-token"))
        try await run(WatchModel())
    }

    @Test func signingOutWhileTheWatchIsBeingPairedHolds() async throws {
        try await signedInWatch { model in
            let paired = Task { await model.redeem(code("ABC234")) }
            #expect(await until { PairServer.waiting == 1 })
            #expect(model.pairing)
            model.signOut()
            #expect(!model.pairing)
            PairServer.answerPairing(200, #"{"token":"new-token"}"#)
            await paired.value
            #expect(TokenStore.read() == nil)
            #expect(!model.paired)
            #expect(model.pairError == nil)
            #expect(WatchSession.state == .init(signedIn: false, out: .you))
            #expect(await until { Set(PairServer.asked(logout)) == ["old-token", "new-token"] })
        }
    }

    @Test func aPairingThatFailsAfterSigningOutSaysNothing() async throws {
        try await signedInWatch { model in
            let paired = Task { await model.redeem(code("ABC234")) }
            #expect(await until { PairServer.waiting == 1 })
            model.signOut()
            PairServer.answerPairing(400, #"{"error":"that code is wrong or has expired"}"#)
            await paired.value
            #expect(model.pairError == nil)
            #expect(!model.paired)
        }
    }

    @Test func onlyACodeSentAfterSigningOutIsStillUsed() async throws {
        try await signedInWatch { model in
            let paired = Task { await model.redeem(code("ABC234")) }
            #expect(await until { PairServer.waiting == 1 })
            await model.redeem(code("DEF567"))
            model.signOut()
            PairServer.answerPairing(200, #"{"token":"new-token"}"#)
            await paired.value
            #expect(PairServer.asked(pairing).count == 1)
            #expect(TokenStore.read() == nil)

            let again = Task { await model.redeem(code("GHJ789")) }
            #expect(await until { PairServer.waiting == 1 })
            model.signOut()
            await model.redeem(code("KLM234"))
            PairServer.answerPairing(200, #"{"token":"dropped-token"}"#)
            #expect(await until { PairServer.waiting == 1 })
            #expect(model.pairing)
            PairServer.answerPairing(200, #"{"token":"wanted-token"}"#)
            await again.value
            #expect(TokenStore.read() == "wanted-token")
            #expect(model.paired)
            #expect(!model.pairing)
        }
    }

    @Test func aPairingTheKeychainRefusesIsEnded() async throws {
        try await signedInWatch { model in
            defer { TokenStore.keychain = .init() }
            let paired = Task { await model.redeem(code("ABC234")) }
            #expect(await until { PairServer.waiting == 1 })
            TokenStore.keychain.update = { _, _ in errSecItemNotFound }
            TokenStore.keychain.add = { _ in errSecNotAvailable }
            PairServer.answerPairing(200, #"{"token":"new-token"}"#)
            await paired.value
            #expect(!model.paired)
            #expect(model.pairError == L("Couldn't save. Try again."))
            #expect(await until { Set(PairServer.asked(logout)) == ["old-token", "new-token"] })
        }
    }

    @Test func aPairingLeftAloneReplacesTheOldAccount() async throws {
        try await signedInWatch { model in
            let paired = Task { await model.redeem(code("ABC234")) }
            #expect(await until { PairServer.waiting == 1 })
            PairServer.answerPairing(200, #"{"token":"new-token"}"#)
            await paired.value
            #expect(TokenStore.read() == "new-token")
            #expect(model.paired)
            #expect(await until { PairServer.asked(logout) == ["old-token"] })
        }
    }
}
