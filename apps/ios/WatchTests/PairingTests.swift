import Foundation
import SwiftUI
import Testing

@testable import TerminusWatch

private let pairing = "POST /api/pair"
private let logout = "POST /api/auth/logout"
private let next = "GET /api/me/next"
private let favourite = "GET /api/me/next?place"
private let nearby = "GET /api/me/nearby"
private let step = "POST /api/me/step"

private enum PairServer {
    private struct Reply: Sendable {
        let status: Int
        let body: String
    }

    private struct State: Sendable {
        var asked: [(line: String, token: String?)] = []
        var stepBody: Data?
        var held: Set<String> = [pairing]
        var waiting: [(id: UUID, ask: String)] = []
        var replies: [UUID: Reply] = [:]
    }

    private static let state = Mutex(State())
    private static let unreached = 0
    private static let home = #"{"label":"Home","mode":"trip","places":[]}"#

    static func start() { state.withLock { $0 = State() } }

    static var stepBody: Data? { state.withLock { $0.stepBody } }
    static var waiting: Int { state.withLock { $0.waiting.count } }
    static func asked(_ line: String) -> [String?] { state.withLock { $0.asked.filter { $0.line == line }.map(\.token) } }

    private static func answer(_ ask: String, _ reply: Reply) {
        state.withLock { s in
            guard let i = s.waiting.firstIndex(where: { $0.ask == ask }) else { return }
            s.replies[s.waiting.remove(at: i).id] = reply
        }
    }

    private static func body(_ ask: String) -> String { ask == favourite ? home : "{}" }

    static func answerPairing(_ status: Int, _ body: String) { answer(pairing, Reply(status: status, body: body)) }
    static func hold(_ ask: String) { state.withLock { _ = $0.held.insert(ask) } }
    static func lose(_ ask: String) { answer(ask, Reply(status: unreached, body: "")) }
    static func arrive(_ ask: String) { answer(ask, Reply(status: 200, body: body(ask))) }

    @Sendable static func load(_ request: URLRequest) async throws -> (Data, URLResponse) {
        let line = "\(request.httpMethod ?? "GET") \(request.url?.path ?? "")"
        let token = request.value(forHTTPHeaderField: "authorization")?.replacingOccurrences(of: "Bearer ", with: "")
        let id = UUID()
        let ask = line == next && request.url?.query?.contains("place=") == true ? favourite : line
        let holds = state.withLock { s in
            s.asked.append((line, token))
            if line == step { s.stepBody = request.httpBody }
            let holds = s.held.contains(ask)
            if holds { s.waiting.append((id, ask)) }
            return holds
        }
        let reply = holds ? try await held(id) : Reply(status: 200, body: body(ask))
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
            PairServer.hold(next)
            let plan = Task { await model.load() }
            #expect(await until { PairServer.waiting == 1 })
            model.choose(.place(key: "home", label: "Home"))
            await model.load()
            #expect(model.answer?.label == "Home")
            #expect(model.error == nil)
            PairServer.lose(next)
            await plan.value
            #expect(WidgetStore.error != nil)
            #expect(model.error == nil)
        }
    }

    @Test func aPlanThatFailsSaysSoOnNext() async throws {
        try await signedInWatch { model in
            Kept.forget()
            defer { WidgetStore.error = nil }
            PairServer.hold(next)
            let plan = Task { await model.load() }
            #expect(await until { PairServer.waiting == 1 })
            PairServer.lose(next)
            await plan.value
            #expect(model.error == L("Offline"))
        }
    }

    private func show(_ name: String, on model: WatchModel, edit: (inout [String: Any]) -> Void = { _ in }) throws {
        let data = try Data(contentsOf: fixtures.appendingPathComponent("answers/\(name).json"))
        var raw = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        var card = try #require(raw["card"] as? [String: Any])
        edit(&card)
        raw["card"] = card
        WidgetStore.keep(try NextAnswer.decode(JSONSerialization.data(withJSONObject: raw)), at: Date(timeIntervalSinceNow: -3_600))
        model.reopened()
    }

    private func headHeight(_ model: WatchModel) throws -> CGFloat {
        let head = CardHead(shows: model.shows, now: ServerClock.now).frame(width: 180).environment(model)
        return try #require(ImageRenderer(content: head).uiImage).size.height
    }

    @Test(arguments: ["rest", "free"]) func anOldFinishedDayIsMarkedOld(name: String) async throws {
        try await signedInWatch { model in
            defer { Kept.forget() }
            try show(name, on: model)
            guard case .plain(_, old: true) = model.shows else {
                Issue.record("not marked old")
                return
            }
        }
    }

    @Test func anOldRideDrawsNoPhaseProgressOrWarning() async throws {
        try await signedInWatch { model in
            defer { Kept.forget() }
            try show("riding", on: model) { $0["warning"] = "Late" }
            let ride = try headHeight(model)
            try show("riding", on: model) { card in
                for key in ["ride", "phaseText", "warning", "notice"] { card[key] = nil }
            }
            #expect(try ride == headHeight(model))
        }
    }

    @Test func anOldCardSaysItIsOldOnceTheLoadFails() async throws {
        try await signedInWatch { model in
            defer { Kept.forget() }
            try show("riding", on: model)
            #expect(model.oldWords == L("Updating times…"))
            PairServer.hold(next)
            let plan = Task { await model.load() }
            #expect(await until { PairServer.waiting == 1 })
            PairServer.lose(next)
            await plan.value
            #expect(model.oldWords == L("These times are old"))
        }
    }

    private let home = WatchModel.View.place(key: "home", label: "Home")

    @Test func aFavouriteThatLoadsLateLeavesNextsErrorAlone() async throws {
        try await signedInWatch { model in
            Kept.forget()
            defer { WidgetStore.error = nil }
            PairServer.hold(favourite)
            PairServer.hold(next)
            model.choose(home)
            let place = Task { await model.load() }
            #expect(await until { PairServer.waiting == 1 })
            model.choose(.plan)
            let plan = Task { await model.load() }
            #expect(await until { PairServer.waiting == 2 })
            PairServer.lose(next)
            await plan.value
            #expect(model.error == L("Offline"))
            PairServer.arrive(favourite)
            await place.value
            #expect(model.placeAnswers["home"]?.label == "Home")
            #expect(model.error == L("Offline"))
        }
    }

    @Test func aFavouriteThatFailsSaysSoOnItsCard() async throws {
        try await signedInWatch { model in
            PairServer.hold(favourite)
            model.choose(home)
            let place = Task { await model.load() }
            #expect(await until { PairServer.waiting == 1 })
            PairServer.lose(favourite)
            await place.value
            #expect(model.error == L("Offline"))
        }
    }

    @Test func aFavouriteThatFailsLateSaysNothingOnNext() async throws {
        try await signedInWatch { model in
            PairServer.hold(favourite)
            model.choose(home)
            let place = Task { await model.load() }
            #expect(await until { PairServer.waiting == 1 })
            model.choose(.plan)
            PairServer.lose(favourite)
            await place.value
            #expect(model.error == nil)
        }
    }

    @Test func nearbyStopsThatFailLateSayNothingOnNext() async throws {
        try await signedInWatch { model in
            PairServer.hold(nearby)
            model.choose(.nearby)
            let stops = Task { await model.load() }
            #expect(await until { PairServer.waiting == 1 })
            model.choose(.plan)
            PairServer.lose(nearby)
            await stops.value
            #expect(model.error == nil)
        }
    }

    private func later() throws -> Step {
        try JSONDecoder().decode(
            Step.self, from: Data(#"{"trip":"place:home","earlierLabel":"Earlier","laterLabel":"Later","bestLabel":"Best"}"#.utf8))
    }

    @Test func aStepSendsThePlacesAgedAccuracy() async throws {
        try await signedInWatch { model in
            let anHourAgo = Date(timeIntervalSinceNow: -3_600)
            WidgetStore.saveLocation(lat: 1.2927, lon: 103.7803, acc: 10, at: anHourAgo, savedAt: anHourAgo)
            defer { WidgetStore.forgetLocation() }
            model.step(try later(), to: nil, dir: "later")
            #expect(await until { !model.signalling })
            let body = try #require(PairServer.stepBody)
            let sent = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
            #expect(try #require(sent["acc"] as? Int) >= 4_690)
        }
    }

    @Test func aStepThatFailsSaysSoOnItsCard() async throws {
        try await signedInWatch { model in
            let pressed = try later()
            PairServer.hold(step)
            model.choose(home)
            model.step(pressed, to: nil, dir: "later")
            #expect(await until { PairServer.waiting == 1 })
            PairServer.lose(step)
            #expect(await until { !model.signalling })
            #expect(model.error == L("Offline"))
        }
    }

    @Test func aStepThatFailsLateSaysNothingOnNext() async throws {
        try await signedInWatch { model in
            let pressed = try later()
            PairServer.hold(step)
            model.choose(home)
            model.step(pressed, to: nil, dir: "later")
            #expect(await until { PairServer.waiting == 1 })
            model.choose(.plan)
            PairServer.lose(step)
            #expect(await until { !model.signalling })
            #expect(model.error == nil)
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
