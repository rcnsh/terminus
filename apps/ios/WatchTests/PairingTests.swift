import Foundation
import Testing

@testable import TerminusWatch

private let pairing = "POST /api/pair"
private let logout = "POST /api/auth/logout"
private let next = "GET /api/me/next"

private enum PairServer {
    private struct Reply: Sendable {
        let status: Int
        let body: String
    }

    private struct State: Sendable {
        var asked: [(line: String, token: String?)] = []
        var waiting: [UUID] = []
        var replies: [UUID: Reply] = [:]
        var holdsPlan = false
    }

    private static let state = Mutex(State())
    private static let unreached = 0
    private static let favourite = #"{"label":"Home","mode":"trip","places":[]}"#

    static func start() { state.withLock { $0 = State() } }

    static var waiting: Int { state.withLock { $0.waiting.count } }
    static func asked(_ line: String) -> [String?] { state.withLock { $0.asked.filter { $0.line == line }.map(\.token) } }

    static func answerPairing(_ status: Int, _ body: String) {
        state.withLock { s in
            guard !s.waiting.isEmpty else { return }
            s.replies[s.waiting.removeFirst()] = Reply(status: status, body: body)
        }
    }

    static func holdPlan() { state.withLock { $0.holdsPlan = true } }
    static func losePlan() { answerPairing(unreached, "") }

    @Sendable static func load(_ request: URLRequest) async throws -> (Data, URLResponse) {
        let line = "\(request.httpMethod ?? "GET") \(request.url?.path ?? "")"
        let token = request.value(forHTTPHeaderField: "authorization")?.replacingOccurrences(of: "Bearer ", with: "")
        let id = UUID()
        let place = request.url?.query?.contains("place=") == true
        let holds = state.withLock { s in
            s.asked.append((line, token))
            let holds = line == pairing || (line == next && !place && s.holdsPlan)
            if holds { s.waiting.append(id) }
            return holds
        }
        let reply = holds ? try await held(id) : Reply(status: 200, body: line == next && place ? favourite : "{}")
        guard reply.status != unreached else { throw URLError(.notConnectedToInternet) }
        let http = HTTPURLResponse(url: request.url!, statusCode: reply.status, httpVersion: "HTTP/1.1", headerFields: nil)!
        return (Data(reply.body.utf8), http)
    }

    private static func held(_ id: UUID) async throws -> Reply {
        for _ in 0..<1000 {
            if let reply = state.withLock({ $0.replies.removeValue(forKey: id) }) { return reply }
            try await Task.sleep(for: .milliseconds(10))
        }
        throw URLError(.timedOut)
    }
}

@MainActor @Suite(.serialized) struct WatchPairingTests {
    @Test func noTestCanReachTheRealServer() {
        #expect(Servers.isLocal(Api.base))
    }

    private func code(_ c: String) -> WatchHandoff.Code { .init(code: c, lang: "en", clock: "auto", sentAt: Date()) }

    private func until(_ done: () -> Bool) async -> Bool {
        for _ in 0..<500 {
            if done() { return true }
            try? await Task.sleep(for: .milliseconds(10))
        }
        return false
    }

    private func signedInWatch(_ run: (WatchModel) async throws -> Void) async throws {
        let real = Api.load
        PairServer.start()
        Api.load = PairServer.load
        defer {
            TokenStore.clear()
            WatchSession.out = nil
            Api.load = real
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
            #expect(await until { PairServer.asked(logout) == ["old-token"] })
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
            #expect(await until { Set(PairServer.asked(logout)) == ["old-token", "new-token", "dropped-token"] })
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

    @Test func aPlanThatFailsLateLeavesAFavouritesCardAlone() async throws {
        try await signedInWatch { model in
            Kept.forget()
            defer { WidgetStore.error = nil }
            PairServer.holdPlan()
            let plan = Task { await model.load() }
            #expect(await until { PairServer.waiting == 1 })
            model.choose(.place(key: "home", label: "Home"))
            await model.load()
            #expect(model.answer?.label == "Home")
            #expect(model.error == nil)
            PairServer.losePlan()
            await plan.value
            #expect(WidgetStore.error != nil)
            #expect(model.error == nil)
        }
    }

    @Test func aPlanThatFailsSaysSoOnNext() async throws {
        try await signedInWatch { model in
            Kept.forget()
            defer { WidgetStore.error = nil }
            PairServer.holdPlan()
            let plan = Task { await model.load() }
            #expect(await until { PairServer.waiting == 1 })
            PairServer.losePlan()
            await plan.value
            #expect(model.error == L("Offline"))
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
