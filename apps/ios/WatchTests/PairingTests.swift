import CoreLocation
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
private let signal = "HEAD /manifest.webmanifest"

private final class HeldPlace: CLLocationManager, @unchecked Sendable {
    var held: CLLocation?

    init(accuracy: CLLocationAccuracy, age: TimeInterval) {
        held = CLLocation(
            coordinate: .init(latitude: 1.3039, longitude: 103.7746), altitude: 0, horizontalAccuracy: accuracy, verticalAccuracy: 1,
            timestamp: Date(timeIntervalSinceNow: -age))
        super.init()
    }

    override var location: CLLocation? { held }
    override var authorizationStatus: CLAuthorizationStatus { .authorizedWhenInUse }
    override func requestLocation() { delegate?.locationManager?(self, didFailWithError: CLError(.locationUnknown)) }
}

private enum PairServer {
    private struct Reply: Sendable {
        let status: Int
        let body: String
        var code = URLError.Code.notConnectedToInternet
    }

    private struct State: Sendable {
        var asked: [(line: String, token: String?)] = []
        var stepBody: Data?
        var lats: [String?] = []
        var queries: [String?] = []
        var languages: [String?] = []
        var bodies: [String: String] = [:]
        var held: Set<String> = [pairing]
        var waiting: [(id: UUID, ask: String)] = []
        var replies: [UUID: Reply] = [:]
        var isBack = false
        var parked = 0
    }

    private static let state = Mutex(State())
    private static let unreached = 0
    private static let home = #"{"label":"Home","mode":"trip","places":[]}"#

    static func start() { state.withLock { $0 = State() } }

    static var languages: [String?] { state.withLock { $0.languages } }
    static var queries: [String?] { state.withLock { $0.queries } }
    static var stepBody: Data? { state.withLock { $0.stepBody } }
    static var lats: [String?] { state.withLock { $0.lats } }
    static var waiting: Int { state.withLock { $0.waiting.count } }
    static func asked(_ line: String) -> [String?] { state.withLock { $0.asked.filter { $0.line == line }.map(\.token) } }

    private static func answer(_ ask: String, _ reply: Reply) {
        state.withLock { s in
            guard let i = s.waiting.firstIndex(where: { $0.ask == ask }) else { return }
            s.replies[s.waiting.remove(at: i).id] = reply
        }
    }

    private static func body(_ ask: String) -> String {
        state.withLock { $0.bodies[ask] } ?? (ask == favourite ? home : "{}")
    }

    static func answerPairing(_ status: Int, _ body: String) { answer(pairing, Reply(status: status, body: body)) }
    static func reply(_ ask: String, _ body: String) { state.withLock { $0.bodies[ask] = body } }
    static func refuse(_ ask: String) { answer(ask, Reply(status: 401, body: "{}")) }
    static func refuse(_ ask: String, saying why: String) { answer(ask, Reply(status: 409, body: #"{"error":"\#(why)"}"#)) }
    static func free(_ ask: String) { state.withLock { _ = $0.held.remove(ask) } }
    static func hold(_ ask: String) { state.withLock { _ = $0.held.insert(ask) } }
    static func lose(_ ask: String, _ code: URLError.Code = .notConnectedToInternet) {
        answer(ask, Reply(status: unreached, body: "", code: code))
    }
    private static func answerLast(_ ask: String, _ reply: Reply) {
        state.withLock { s in
            guard let i = s.waiting.lastIndex(where: { $0.ask == ask }) else { return }
            s.replies[s.waiting.remove(at: i).id] = reply
        }
    }
    static func loseLast(_ ask: String) { answerLast(ask, Reply(status: unreached, body: "")) }
    static func arriveLast(_ ask: String) { answerLast(ask, Reply(status: 200, body: body(ask))) }
    static var parked: Int { state.withLock { $0.parked } }
    static func connectionReturns() { state.withLock { ($0.isBack, $0.held) = (true, []) } }
    static func arrive(_ ask: String) { answer(ask, Reply(status: 200, body: body(ask))) }

    @Sendable static func load(_ request: URLRequest) async throws -> (Data, URLResponse) {
        let line = "\(request.httpMethod ?? "GET") \(request.url?.path ?? "")"
        let token = request.value(forHTTPHeaderField: "authorization")?.replacingOccurrences(of: "Bearer ", with: "")
        let id = UUID()
        let ask = line == next && request.url?.query?.contains("place=") == true ? favourite : line
        let holds = state.withLock { s in
            s.asked.append((line, token))
            if line == nearby { s.queries.append(request.url?.query) }
            s.languages.append(request.value(forHTTPHeaderField: "accept-language"))
            if line == step { s.stepBody = request.httpBody }
            if line == next {
                let query = request.url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false)?.queryItems }
                s.lats.append(query?.first { $0.name == "lat" }?.value)
            }
            let holds = s.held.contains(ask)
            if holds { s.waiting.append((id, ask)) }
            return holds
        }
        let reply = holds ? try await held(id) : Reply(status: 200, body: body(ask))
        guard reply.status != unreached else { throw URLError(reply.code) }
        let http = HTTPURLResponse(url: request.url!, statusCode: reply.status, httpVersion: "HTTP/1.1", headerFields: nil)!
        return (Data(reply.body.utf8), http)
    }

    @Sendable static func loadWhenBack(_ request: URLRequest) async throws -> (Data, URLResponse) {
        state.withLock { $0.parked += 1 }
        defer { state.withLock { $0.parked -= 1 } }
        while !state.withLock({ $0.isBack }) { try await Task.sleep(for: .milliseconds(10)) }
        return try await load(request)
    }

    private static func held(_ id: UUID) async throws -> Reply {
        for _ in 0..<10_000 {
            let (reply, isHeld) = state.withLock { s in (s.replies.removeValue(forKey: id), s.waiting.contains { $0.id == id }) }
            if let reply { return reply }
            guard isHeld else { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        throw URLError(.timedOut)
    }
}

@MainActor extension WatchTests {
    @Test func noTestCanReachTheRealServer() {
        #expect(Servers.isLocal(Api.base))
    }

    private func code(_ c: String) -> WatchHandoff.Code { .init(code: c, lang: "en", clock: "auto", sentAt: Date()) }

    private func until(for turns: Int = 3_000, _ done: () -> Bool) async -> Bool {
        for _ in 0..<turns {
            if done() { return true }
            try? await Task.sleep(for: .milliseconds(10))
        }
        return false
    }

    private func signedInWatch(_ run: (WatchModel) async throws -> Void) async throws {
        let (real, realWhenBack) = (Api.load, Api.loadWhenBack)
        PairServer.start()
        Api.load = PairServer.load
        Api.loadWhenBack = PairServer.loadWhenBack
        defer {
            TokenStore.clear()
            WatchSession.out = nil
            Api.load = real
            Api.loadWhenBack = realWhenBack
        }
        try #require(TokenStore.save("old-token"))
        let model = WatchModel()
        try await run(model)
        PairServer.connectionReturns()
        await model.whenBack?.value
        #expect(await until { !SignOuts.waiting })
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

    @Test(arguments: ["answer", "account"]) func aLateFailureLeavesWhatCameSinceAlone(since: String) async throws {
        try await signedInWatch { _ in
            Kept.forget()
            defer { Kept.forget() }
            let newer = try NextAnswer.decode(Data(card("New bus").utf8))
            WidgetStore.keep(newer, at: Date(timeIntervalSinceNow: -60))
            PairServer.hold(next)
            let plan = Task { await WatchPlan.refresh() }
            #expect(await until { PairServer.waiting == 1 })
            switch since {
            case "answer": WidgetStore.keep(newer)
            default:
                let at = WidgetStore.answerAt
                TokenStore.save("next-token")
                Shared.lastAnswer = newer.raw
                WidgetStore.answerAt = at
            }
            PairServer.lose(next)
            await plan.value
            #expect(WidgetStore.error == nil)
            #expect(WidgetStore.plan()?.0.refreshFailed == false)
        }
    }

    @Test func aFailedCheckOfTheKeptPlanIsRemembered() async throws {
        try await signedInWatch { model in
            Kept.forget()
            defer { Kept.forget() }
            WidgetStore.keep(try NextAnswer.decode(Data(card("Bus").utf8)), at: Date(timeIntervalSinceNow: -60))
            PairServer.hold(next)
            let plan = Task { await model.load() }
            #expect(await until { PairServer.waiting == 1 })
            PairServer.lose(next)
            await plan.value
            #expect(model.plan?.refreshFailed == true)
            #expect(WidgetStore.plan()?.0.refreshFailed == true)
        }
    }

    @Test func aFailedCheckRedrawsTheComplicationOnceWithoutAskingAgain() async throws {
        let (redraws, real) = (Mutex(0), WatchPlan.reload)
        WatchPlan.reload = { redraws.withLock { $0 += 1 } }
        defer { WatchPlan.reload = real }
        try await signedInWatch { model in
            Kept.forget()
            defer { Kept.forget() }
            var raw = try #require(
                JSONSerialization.jsonObject(with: Data(contentsOf: fixtures.appendingPathComponent("answers/place.json")))
                    as? [String: Any])
            var shown = try #require(raw["card"] as? [String: Any])
            raw["asOf"] = ISO8601DateFormatter().string(from: ServerClock.now)
            raw["refreshAt"] = nil
            shown["staleAt"] = ISO8601DateFormatter().string(from: ServerClock.now.addingTimeInterval(1_800))
            shown["nextChangeAt"] = ISO8601DateFormatter().string(from: ServerClock.now.addingTimeInterval(-30))
            raw["card"] = shown
            let kept = try NextAnswer.decode(JSONSerialization.data(withJSONObject: raw))
            WidgetStore.keep(kept, at: Date(timeIntervalSinceNow: -1_200))
            func sure() -> String? {
                Glance.of(paired: true, answer: WidgetStore.plan()?.0, error: WidgetStore.error, now: ServerClock.now).sure
            }
            #expect(sure() == L("Live"))
            PairServer.hold(next)
            for asked in 1...2 {
                let plan = Task { await model.load() }
                #expect(await until { PairServer.waiting == 1 })
                PairServer.lose(next)
                await plan.value
                #expect(redraws.withLock { $0 } == 1)
                #expect(sure() == nil)
                #expect(WatchPlan.due())
                let drawn = Task { await WatchPlan.refreshIfDue() }
                #expect(await !until(for: 20) { PairServer.asked(next).count > asked })
                drawn.cancel()
            }
            let failed = try #require(WidgetStore.failedAt)
            #expect(WatchPlan.justFailed(now: failed.addingTimeInterval(WidgetTiming.minReload - 1)))
            #expect(!WatchPlan.justFailed(now: failed.addingTimeInterval(WidgetTiming.minReload)))
            let again = Task { await model.load() }
            #expect(await until { PairServer.waiting == 1 })
            PairServer.reply(next, String(decoding: try #require(kept.raw), as: UTF8.self))
            PairServer.arrive(next)
            await again.value
            #expect(redraws.withLock { $0 } == 2)
            #expect(sure() == L("Live") && !WatchPlan.justFailed())
        }
    }

    private func show(_ name: String, on model: WatchModel, edit: (inout [String: Any]) -> Void = { _ in }) throws {
        let data = try Data(contentsOf: fixtures.appendingPathComponent("answers/\(name).json"))
        var raw = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        var card = try #require(raw["card"] as? [String: Any])
        edit(&card)
        raw["card"] = card
        raw["asOf"] = ISO8601DateFormatter().string(from: ServerClock.now)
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

    @Test func anErrorGoesWhenTheWatchFaceHasSinceKeptANewerCard() async throws {
        try await signedInWatch { model in
            defer { Kept.forget() }
            PairServer.hold(next)
            let plan = Task { await model.load() }
            #expect(await until { PairServer.waiting == 1 })
            PairServer.lose(next)
            await plan.value
            #expect(model.error == L("Offline"))
            model.reopened()
            #expect(model.error == L("Offline"))
            try show("riding", on: model)
            #expect(model.error == nil)
        }
    }

    @Test func aFinishedDayIsGoneTheNextDay() async throws {
        try await signedInWatch { model in
            let (a, now) = try golden("rest")
            func shows(_ now: Date) -> NowShows {
                .of(nearby: false, answer: a, onPlan: true, paired: true, error: nil, loading: false, day: nil, now: now)
            }
            guard case .dayDone = shows(now) else {
                Issue.record("not shown on its own day")
                return
            }
            guard case .checking = shows(now.addingTimeInterval(24 * 3_600)) else {
                Issue.record("yesterday's card is still shown")
                return
            }
        }
    }

    private var home: WatchModel.View { .place(key: "home", label: "Home") }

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

    @Test(arguments: [(10.0, 300.0, false), (10.0, 90.0, true), (3_000.0, 300.0, true)])
    func aFixThatOnlyGrewOldIsLeftOutOfNearby(accuracy: Double, age: TimeInterval, isSent: Bool) async throws {
        let real = Locator.shared
        defer {
            Locator.shared = real
            WidgetStore.forgetLocation()
        }
        Locator.shared = Locator(manager: HeldPlace(accuracy: accuracy, age: age), grace: .milliseconds(50))
        try await signedInWatch { model in
            PairServer.reply(nearby, #"{"origin":{"kind":"here"},"stops":[]}"#)
            model.choose(.nearby)
            await model.load()
            #expect(PairServer.queries.map { $0?.contains("lat=") ?? false } == [isSent])
        }
    }

    @Test func aFirstCoarseFixThatComesLateIsSentByTheNextLoad() async throws {
        let real = Locator.shared
        defer {
            Locator.shared = real
            WidgetStore.forgetLocation()
        }
        let place = HeldPlace(accuracy: 2_000, age: 0)
        let late = place.held
        place.held = nil
        Locator.shared = Locator(manager: place, grace: .milliseconds(50))
        try await signedInWatch { model in
            PairServer.reply(nearby, #"{"origin":{"kind":"here"},"stops":[]}"#)
            model.choose(.nearby)
            await model.load()
            place.held = late
            await model.load()
            #expect(PairServer.queries.map { $0?.contains("lat=") ?? false } == [false, true])
        }
    }

    @Test func aNearbyReplyTurnsOldOnlyWhenTheNextOneDoesNotCome() async throws {
        try await signedInWatch { model in
            let board =
                #"[{"svc":"D1","etaS":80,"quality":"live"},{"svc":"K","etaS":50,"quality":"live"},{"svc":"D2","etaS":null,"quality":"scheduled"}]"#
            PairServer.reply(
                nearby, #"{"origin":{"kind":"here"},"stops":[{"stop":{"code":"YIH","name":"YIH"},"available":true,"board":\#(board)}]}"#)
            model.choose(.nearby)
            await model.load()
            let (stops, got) = (try #require(model.nearby), try #require(model.nearbyAt))
            @MainActor func at(_ s: TimeInterval) -> [String] {
                model.counted(stops, got.addingTimeInterval(s))[0].board.map { "\($0.etaS ?? -1) \($0.quality)" }
            }
            #expect(model.nextLoad() == 60)
            #expect(at(29) == ["80 live", "50 live", "-1 scheduled"])
            #expect(at(31) == ["49 live", "19 live", "-1 scheduled"])
            #expect(at(59) == ["21 live", "-1 scheduled", "-1 scheduled"], "gone while the answer is still good")
            #expect(at(61) == ["19 live", "-1 scheduled", "-1 scheduled"], "the next reply is on its way")
            #expect(at(74) == ["6 live", "-1 scheduled", "-1 scheduled"])
            PairServer.hold(nearby)
            let next = Task { await model.load() }
            #expect(await until { PairServer.waiting == 1 })
            PairServer.lose(nearby, .timedOut)
            await next.value
            #expect(model.nearbyAt == got && model.error != nil)
            #expect(at(76) == ["4 stale", "-1 unknown", "-1 unknown"])
        }
    }

    @Test func aLateNearbyReplyDoesNotReplaceANewerOne() async throws {
        let from = { (origin: String, stop: String) in
            #"{"origin":\#(origin),"stops":[{"stop":{"code":"\#(stop)","name":"\#(stop)"},"board":[]}]}"#
        }
        let home = #"{"kind":"home","label":"Near home","text":"Near home · PGP","why":"Location unavailable"}"#
        try await signedInWatch { model in
            PairServer.hold(nearby)
            model.choose(.nearby)
            PairServer.reply(nearby, from(home, "PGP"))
            let old = Task { await model.load() }
            #expect(await until { PairServer.waiting == 1 })
            PairServer.free(nearby)
            PairServer.reply(nearby, from(#"{"kind":"here"}"#, "UTOWN"))
            await model.load()
            #expect(model.nearHome == nil)
            PairServer.reply(nearby, from(home, "PGP"))
            PairServer.arrive(nearby)
            await old.value
            #expect(model.nearHome == nil)
            #expect(model.nearby?.map(\.stop.code) == ["UTOWN"])
            await model.load()
            #expect(model.nearHome?.text == "Near home · PGP")
        }
    }

    @Test(arguments: [false, true]) func aLateNearbyFailureSaysNothingOverANewerListButStillSignsOut(isRefused: Bool) async throws {
        try await signedInWatch { model in
            PairServer.hold(nearby)
            model.choose(.nearby)
            PairServer.reply(nearby, #"{"origin":{"kind":"here"},"stops":[]}"#)
            let old = Task { await model.load() }
            #expect(await until { PairServer.waiting == 1 })
            PairServer.free(nearby)
            await model.load()
            #expect(model.nearby != nil)
            if isRefused { PairServer.refuse(nearby) } else { PairServer.lose(nearby) }
            await old.value
            #expect(model.error == nil)
            #expect(model.paired != isRefused)
        }
    }

    private func card(_ label: String) -> String {
        #"{"label":"\#(label)","mode":"trip","places":[],"card":{"kind":"trip","title":"\#(label)"}}"#
    }

    @Test func aCardAskedForBeforeAChoiceDoesNotReplaceItsReply() async throws {
        try await signedInWatch { model in
            Kept.forget()
            defer { Kept.forget() }
            PairServer.reply(next, card("Old bus"))
            PairServer.reply(step, card("New bus"))
            PairServer.hold(next)
            let plan = Task { await model.load() }
            #expect(await until { PairServer.waiting == 1 })
            model.choose(nil, trip: "place:home")
            #expect(await until { !model.signalling })
            #expect(model.plan?.label == "New bus")
            PairServer.arrive(next)
            await plan.value
            #expect(model.plan?.label == "New bus")
            #expect(WidgetStore.plan()?.0.label == "New bus")
        }
    }

    @Test func aFavouriteAskedForBeforeAChoiceDoesNotReplaceItsReply() async throws {
        try await signedInWatch { model in
            PairServer.reply(favourite, card("Old bus"))
            PairServer.reply(step, card("New bus"))
            PairServer.hold(favourite)
            model.choose(home)
            let place = Task { await model.load() }
            #expect(await until { PairServer.waiting == 1 })
            model.choose(nil, trip: "place:home")
            #expect(await until { !model.signalling })
            #expect(model.answer?.label == "New bus")
            PairServer.arrive(favourite)
            await place.value
            #expect(model.answer?.label == "New bus")
        }
    }

    @Test(arguments: ["sign-out", "removed elsewhere", "pairing"], ["reply", "lost reply", "read-back"])
    func theBusesOpenForTheNextAccount(after leaving: String, before moment: String) async throws {
        try await signedInWatch { model in
            Kept.forget()
            defer { Kept.forget() }
            PairServer.reply(next, onNext(nil))
            await model.load()
            PairServer.hold(step)
            model.choose(try #require(model.plan?.card?.compare?.rows[0].to), trip: "class")
            #expect(await until { PairServer.waiting == 1 })
            if moment == "read-back" {
                PairServer.hold(next)
                PairServer.lose(step, .timedOut)
                #expect(await until { model.choice?.isChecking == true && PairServer.waiting == 1 })
            }
            var pairing: Task<Void, Never>?
            switch leaving {
            case "sign-out": model.signOut()
            case "removed elsewhere":
                WatchSession.rejected("old-token")
                model.syncSignedOut()
            default:
                pairing = Task { await model.redeem(code("ABC234")) }
                #expect(await until { PairServer.waiting == 2 })
                PairServer.answerPairing(200, #"{"token":"new-token"}"#)
                #expect(await until { TokenStore.read() == "new-token" && PairServer.asked(next).contains("new-token") })
            }
            #expect(!model.signalling && model.choice == nil)
            switch moment {
            case "reply":
                PairServer.reply(step, onNext("01:14"))
                PairServer.arrive(step)
            case "lost reply": PairServer.lose(step, .timedOut)
            default: PairServer.arrive(next)
            }
            #expect(await until { PairServer.hasLanded })
            #expect(await !until(for: 10) { model.signalling || model.choice != nil })
            #expect(model.savedTimes == nil)
            #expect(PairServer.asked(next).filter { $0 == "old-token" }.count == (moment == "read-back" ? 2 : 1))
            guard leaving == "pairing" else { return #expect(!model.paired) }
            if moment == "read-back" {
                #expect(await until { PairServer.waiting == 1 })
                PairServer.arrive(next)
            }
            await pairing?.value
            #expect(await until { model.plan?.card?.compare != nil })
            model.choose(try #require(model.plan?.card?.compare?.rows[0].to), trip: "class")
            #expect(model.signalling)
            #expect(await until { PairServer.waiting == 1 })
            PairServer.reply(step, onNext("01:14"))
            PairServer.arrive(step)
            #expect(await until { !model.signalling })
            #expect(model.choice == nil)
        }
    }

    @Test func aSignedInWatchAsksInItsOwnLanguage() async throws {
        let before = Lang.pref
        defer { Lang.pref = before }
        Lang.pref = "auto"
        let own = Lang.header
        for pinned in ["zh", "en"] {
            Lang.pref = pinned
            try await signedInWatch { model in
                model.choose(home)
                await model.load()
                #expect(PairServer.languages == [own])
                #expect(Lang.zh == (pinned == "zh"))
            }
        }
        Lang.pref = "zh"
        #expect(Lang.header(signedIn: false) == "zh-Hans")
    }

    private func stopImage(_ model: WatchModel, _ destinations: [String]) async throws -> Data {
        let rows = destinations.map { #"{"svc":"151","etaS":300,"quality":"live","running":true,"dest":"\#($0)","towards":["\#($0)"]}"# }
        PairServer.reply(
            nearby,
            #"{"stops":[{"stop":{"code":"16009","name":"16009"},"walkS":60,"available":true,"board":[\#(rows.joined(separator: ","))]}]}"#)
        model.choose(.nearby)
        await model.load()
        #expect(model.nearby?.first?.board.count == destinations.count)
        let list = NearbyList(now: try #require(model.nearbyAt)).frame(width: 180).environment(model)
        return try #require(ImageRenderer(content: list).uiImage?.pngData())
    }

    @Test func bothRowsOfOneServiceAreDrawn() async throws {
        try await signedInWatch { model in
            let both = try await stopImage(model, ["Hougang", "Bukit Merah"])
            let first = try await stopImage(model, ["Hougang", "Hougang"])
            #expect(both != first)
        }
    }

    @Test func aChoiceSendsThePlacesAgedAccuracy() async throws {
        try await signedInWatch { model in
            let anHourAgo = Date(timeIntervalSinceNow: -3_600)
            WidgetStore.saveLocation(lat: 1.2927, lon: 103.7803, acc: 10, at: anHourAgo, savedAt: anHourAgo)
            defer { WidgetStore.forgetLocation() }
            model.choose(nil, trip: "place:home")
            #expect(await until { !model.signalling })
            let body = try #require(PairServer.stepBody)
            let sent = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
            #expect(try #require(sent["acc"] as? Int) >= 4_690)
        }
    }

    private func comparing(_ chosen: String?) -> String {
        let row = { (board: String) in
            let to = #"{"svc":"D2","stop":"PGP","board":"2026-08-27T\#(board):00Z"}"#
            return #"{"label":"\#(board)","to":\#(to),"selected":\#(board == chosen ?? "01:38"),"recommended":\#(board == "01:38"),"#
                + #""leaveAt":"2036-08-27T00:00:00Z","journey":{"bus":{"svc":"D2","stop":"PGP","board":"\#(board)"}}}"#
        }
        let to = chosen.map { #"{"svc":"D2","stop":"PGP","board":"2026-08-27T\#($0):00Z"}"# } ?? "null"
        let rows = ["01:14", "01:38", "01:50"].map(row).joined(separator: ",")
        return #"{"label":"Home","mode":"trip","places":[],"card":{"kind":"trip","title":"Home","#
            + #""compare":{"trip":"place:home","chosen":\#(to),"rows":[\#(rows)]}}}"#
    }

    @Test func aLostChoiceIsReadBackBeforeItIsSaidToHaveFailed() async throws {
        for saved in [true, false] {
            try await signedInWatch { model in
                PairServer.reply(favourite, comparing(nil))
                model.choose(home)
                await model.load()
                let list = try #require(model.answer?.card?.compare)
                PairServer.hold(step)
                model.choose(list.rows[0].to, trip: "place:home")
                #expect(await until { PairServer.waiting == 1 })
                #expect(model.choice?.state == .saving)
                #expect(model.answer?.card?.compare?.chosen == nil)
                PairServer.reply(favourite, comparing(saved ? "01:14" : nil))
                PairServer.lose(step)
                #expect(await until { !model.signalling })
                #expect(model.choice?.state == (saved ? nil : .failed(nil)))
                #expect(model.answer?.card?.compare?.rows.first(where: \.selected)?.label == (saved ? "01:14" : "01:38"))
                #expect(model.error == nil)
                #expect(PairServer.asked(step).count == 1)
            }
        }
    }

    @Test func aChoiceThatCannotBeReadBackIsUnconfirmedUntilACardComes() async throws {
        try await signedInWatch { model in
            PairServer.reply(favourite, comparing(nil))
            model.choose(home)
            await model.load()
            let to = try #require(model.answer?.card?.compare?.rows[0].to)
            PairServer.hold(step)
            PairServer.hold(favourite)
            model.choose(to, trip: "place:home")
            #expect(await until { PairServer.waiting == 1 })
            PairServer.lose(step)
            #expect(await until { model.choice?.isChecking == true && PairServer.waiting == 1 })
            PairServer.lose(favourite, .timedOut)
            #expect(await until { !model.signalling })
            #expect(model.choice?.isUnsure == true)
            #expect(model.savedTimes == .old)
            model.choose(to, trip: "place:home")
            #expect(PairServer.asked(step).count == 1)
            PairServer.reply(favourite, comparing("01:14"))
            let again = Task { await model.load() }
            #expect(await until { PairServer.waiting == 1 })
            PairServer.arrive(favourite)
            await again.value
            #expect(model.choice == nil)
            #expect(model.savedTimes == nil)
            #expect(PairServer.asked(step).count == 1)
        }
    }

    private func offlineOnHome(_ model: WatchModel, savedAs chosen: String?) async throws {
        PairServer.reply(favourite, comparing(nil))
        model.choose(home)
        await model.load()
        let to = try #require(model.answer?.card?.compare?.rows[0].to)
        PairServer.hold(step)
        PairServer.hold(favourite)
        model.choose(to, trip: "place:home")
        #expect(await until { PairServer.waiting == 1 })
        PairServer.lose(step)
        #expect(await until { model.choice?.isChecking == true && PairServer.waiting == 1 })
        PairServer.lose(favourite)
        #expect(await until { !model.signalling })
        #expect(await until { PairServer.parked == 1 })
        PairServer.reply(favourite, comparing(chosen))
    }

    @Test(arguments: ["01:14", nil]) func theWatchRefreshesOnceWhenTheConnectionReturns(_ chosen: String?) async throws {
        try await signedInWatch { model in
            try await offlineOnHome(model, savedAs: chosen)
            #expect(model.choice?.isUnsure == true)
            #expect(model.savedTimes == .offline)
            #expect(!model.loading)
            let asked = PairServer.asked(next).count
            PairServer.connectionReturns()
            #expect(await until { model.savedTimes == nil })
            #expect(model.choice?.state == (chosen == nil ? .failed(nil) : nil))
            #expect(model.error == nil)
            #expect(await until { model.whenBack == nil && PairServer.hasLanded })
            try await Task.sleep(for: .milliseconds(200))
            #expect(PairServer.asked(signal) == [nil], "one light request, without the account")
            #expect(PairServer.asked(next).count == asked + 1)
            #expect(PairServer.asked(step).count == 1)
            #expect(PairServer.parked == 0)
        }
    }

    @Test func aRefreshThatGetsThroughFirstReplacesTheWaitingOne() async throws {
        try await signedInWatch { model in
            try await offlineOnHome(model, savedAs: "01:14")
            let asked = PairServer.asked(next).count
            let poll = Task { await model.load() }
            #expect(await until { PairServer.waiting == 1 })
            PairServer.arrive(favourite)
            await poll.value
            #expect(model.choice == nil && model.savedTimes == nil)
            #expect(await until { PairServer.parked == 0 })
            #expect(PairServer.asked(next).count == asked + 1)
            #expect(PairServer.asked(signal).isEmpty)
        }
    }

    @Test func nextRefreshesOnceFromWhereTheRiderIsWhenTheConnectionReturns() async throws {
        try await signedInWatch { model in
            Kept.forget()
            defer {
                Kept.forget()
                WidgetStore.forgetLocation()
            }
            WidgetStore.saveLocation(lat: 1.2927, lon: 103.7803, acc: 10, at: Date())
            PairServer.hold(next)
            let first = Task { await model.load() }
            #expect(await until { PairServer.waiting == 1 })
            PairServer.lose(next)
            await first.value
            #expect(model.savedTimes == .offline)
            #expect(await until { PairServer.parked == 1 })
            PairServer.reply(next, card("Home"))
            WidgetStore.saveLocation(lat: 1.3049, lon: 103.7734, acc: 10, at: Date())
            PairServer.connectionReturns()
            #expect(await until { model.plan != nil && model.savedTimes == nil })
            #expect(PairServer.lats == ["1.2927", "1.3049"])
            #expect(PairServer.asked(signal).count == 1)
        }
    }

    @Test(arguments: [URLError.Code.timedOut, .cannotConnectToHost]) func oneFailedRefreshOnAWorkingConnectionIsNotOffline(
        _ code: URLError.Code
    ) async throws {
        try await signedInWatch { model in
            PairServer.reply(favourite, comparing(nil))
            model.choose(home)
            await model.load()
            PairServer.hold(favourite)
            let poll = Task { await model.load() }
            #expect(await until { PairServer.waiting == 1 })
            PairServer.lose(favourite, code)
            await poll.value
            #expect(model.savedTimes == .old)
            #expect(PairServer.parked == 0)
        }
    }

    @Test func aChoiceSavedLateEndsItsOwnFailure() async throws {
        try await signedInWatch { model in
            PairServer.reply(favourite, comparing(nil))
            PairServer.reply(step, comparing(nil))
            model.choose(home)
            await model.load()
            model.choose(try #require(model.answer?.card?.compare?.rows[0].to), trip: "place:home")
            #expect(await until { !model.signalling })
            let failed = model.choice
            #expect(failed?.state == .failed(nil))
            await model.load()
            #expect(model.choice == failed)
            PairServer.reply(favourite, comparing("01:14"))
            await model.load()
            #expect(model.choice == nil)
        }
    }

    @Test func aCardAskedForBeforeALostChoiceDoesNotSettleIt() async throws {
        try await signedInWatch { model in
            Kept.forget()
            defer { Kept.forget() }
            let card = { (chosen: String?) in comparing(chosen).replacingOccurrences(of: "place:home", with: "class") }
            PairServer.reply(next, card(nil))
            await model.load()
            let to = try #require(model.plan?.card?.compare?.rows[0].to)
            WidgetStore.error = L("Unexpected response from terminus")
            PairServer.hold(next)
            let early = Task { await model.load() }
            #expect(await until { PairServer.waiting == 1 })
            PairServer.hold(step)
            model.choose(to, trip: "class")
            #expect(await until { PairServer.waiting == 2 })
            PairServer.lose(step)
            #expect(await until { model.choice?.isChecking == true && PairServer.asked(next).count == 3 })
            PairServer.loseLast(next)
            #expect(await until { model.choice?.isUnsure == true })
            let later = Task { await model.load() }
            #expect(await until { PairServer.waiting == 2 })
            PairServer.arrive(next)
            await early.value
            #expect(model.choice?.isUnsure == true)
            PairServer.reply(next, card("01:14"))
            PairServer.arrive(next)
            await later.value
            #expect(model.choice == nil)
        }
    }

    private func onNext(_ chosen: String?) -> String { comparing(chosen).replacingOccurrences(of: "place:home", with: "class") }

    private func losing(_ model: WatchModel, on view: WatchModel.View, _ ask: String, _ card: (String?) -> String) async throws {
        PairServer.reply(ask, card(nil))
        model.choose(view)
        await model.load()
        let list = try #require(model.answer?.card?.compare)
        WidgetStore.answerAt = Date(timeIntervalSinceNow: -60)
        PairServer.hold(step)
        PairServer.hold(ask)
        model.choose(list.rows[0].to, trip: try #require(list.trip))
        #expect(await until { PairServer.waiting == 1 })
        PairServer.lose(step)
        #expect(await until { model.choice?.isChecking == true && PairServer.waiting == 1 })
    }

    @Test(arguments: ["01:14", nil], [true, false])
    func aNewerCardOnScreenDecidesOverTheReadBackItOvertook(_ saved: String?, _ readBackFails: Bool) async throws {
        for (view, ask, card) in [(home, favourite, comparing), (.plan, next, onNext)] as [(WatchModel.View, String, (String?) -> String)] {
            try await signedInWatch { model in
                Kept.forget()
                defer { Kept.forget() }
                try await losing(model, on: view, ask, card)
                let newer = Task { await model.load() }
                #expect(await until { PairServer.waiting == 2 })
                PairServer.reply(ask, card(saved))
                PairServer.arriveLast(ask)
                await newer.value
                let settled = model.choice
                #expect(settled?.state == (saved == nil ? .failed(nil) : nil))
                PairServer.reply(ask, card(nil))
                if readBackFails { PairServer.lose(ask) } else { PairServer.arrive(ask) }
                #expect(await until { !model.signalling })
                #expect(model.choice == settled)
                #expect(model.answer?.card?.compare?.rows.first(where: \.selected)?.label == saved ?? "01:38")
                #expect(model.error == nil)
                #expect(model.savedTimes == nil)
                #expect(PairServer.parked == 0)
                #expect(PairServer.asked(step).count == 1)
            }
        }
    }

    @Test func aRefreshAfterALostChoiceDoesNotWaitForAnEarlierOne() async throws {
        try await signedInWatch { model in
            Kept.forget()
            defer { Kept.forget() }
            PairServer.reply(next, onNext(nil))
            await model.load()
            WidgetStore.answerAt = Date(timeIntervalSinceNow: -60)
            PairServer.hold(next)
            let early = Task { await model.load() }
            #expect(await until { PairServer.waiting == 1 })
            PairServer.hold(step)
            model.choose(try #require(model.plan?.card?.compare?.rows[0].to), trip: "class")
            #expect(await until { PairServer.waiting == 2 })
            PairServer.lose(step)
            #expect(await until { model.choice?.isChecking == true && PairServer.asked(next).count == 3 })
            let later = Task { await model.load() }
            #expect(await until { PairServer.waiting == 3 })
            PairServer.arrive(next)
            await early.value
            #expect(model.choice?.isChecking == true)
            PairServer.reply(next, onNext("01:14"))
            PairServer.arriveLast(next)
            await later.value
            #expect(model.choice == nil)
            #expect(!model.signalling, "nothing waits for the read-back it overtook")
            PairServer.reply(next, onNext(nil))
            PairServer.arrive(next)
            #expect(await until { PairServer.hasLanded })
            #expect(await !until(for: 10) { model.choice != nil })
            #expect(model.plan?.card?.compare?.rows.first(where: \.selected)?.label == "01:14")
        }
    }

    @Test(arguments: [true, false]) func aCardTheComplicationFetchedSinceTheLossCountsAsReached(isSaved: Bool) async throws {
        try await signedInWatch { model in
            Kept.forget()
            defer { Kept.forget() }
            PairServer.reply(next, onNext(nil))
            await model.load()
            PairServer.hold(next)
            PairServer.hold(step)
            model.choose(try #require(model.plan?.card?.compare?.rows[0].to), trip: "class")
            #expect(await until { PairServer.waiting == 1 })
            PairServer.lose(step)
            #expect(await until { model.choice?.isChecking == true && PairServer.waiting == 1 })
            PairServer.lose(next)
            #expect(await until { model.choice?.isUnsure == true && !model.signalling })
            #expect(model.savedTimes == .offline)
            let asked = PairServer.asked(next).count
            WidgetStore.error = nil
            WidgetStore.keep(try NextAnswer.decode(Data(onNext(isSaved ? "01:14" : nil).utf8)))
            await model.load()
            #expect(PairServer.asked(next).count == asked, "a card this new is not asked for again")
            #expect(model.savedTimes == nil)
            #expect(model.choice?.state == (isSaved ? nil : .failed(nil)))
            #expect(model.whenBack == nil)
        }
    }

    @Test(arguments: [true, false]) func aNewerCardTheComplicationKeptDecidesOverTheReadBack(isSaved: Bool) async throws {
        try await signedInWatch { model in
            Kept.forget()
            defer { Kept.forget() }
            try await losing(model, on: .plan, next, onNext)
            WidgetStore.keep(try NextAnswer.decode(Data(onNext(isSaved ? "01:14" : nil).utf8)))
            PairServer.reply(next, onNext(isSaved ? nil : "01:14"))
            PairServer.arrive(next)
            #expect(await until { !model.signalling })
            #expect(model.plan?.card?.compare?.chosen == nil ? !isSaved : isSaved)
            #expect(model.choice?.state == (isSaved ? nil : .failed(nil)))
            #expect(model.savedTimes == nil)
        }
    }

    @Test(arguments: [-3_600.0, 0, 3_600]) func freshCardsOpenTheBusesHoweverTheClockWasSet(by shift: TimeInterval) async throws {
        try await signedInWatch { model in
            Kept.forget()
            defer { Kept.forget() }
            func clockIsSet() { WidgetStore.answerAt = WidgetStore.answerAt?.addingTimeInterval(-shift) }
            PairServer.reply(next, onNext(nil))
            await model.load()
            PairServer.hold(next)
            PairServer.hold(step)
            model.choose(try #require(model.plan?.card?.compare?.rows[0].to), trip: "class")
            #expect(await until { PairServer.waiting == 1 })
            PairServer.lose(step)
            #expect(await until { model.choice?.isChecking == true && PairServer.waiting == 1 })
            PairServer.lose(next)
            #expect(await until { model.choice?.isUnsure == true && !model.signalling })
            #expect(model.savedTimes == .offline)
            clockIsSet()
            for (count, chosen) in ["01:14", nil].enumerated() {
                let fresh = Task { await model.load() }
                #expect(await until { PairServer.waiting == 1 }, "refresh \(count + 1) is asked for")
                PairServer.reply(next, onNext(chosen))
                PairServer.arrive(next)
                await fresh.value
                #expect(model.savedTimes == nil && model.choice == nil)
                #expect(model.plan?.card?.compare?.rows.first(where: \.selected)?.label == chosen ?? "01:38")
                WidgetStore.answerAt = Date(timeIntervalSinceNow: -60)
                if shift < 0 { clockIsSet() }
            }
        }
    }

    @Test func aCardKeptBeforeARestartDoesNotHoldBackNewerOnes() async throws {
        try await signedInWatch { model in
            Kept.forget()
            defer { Kept.forget() }
            let ahead = CardOrder.Place(ns: CardOrder.sinceBootNs + 3_600_000_000_000)
            WidgetStore.keep(try NextAnswer.decode(Data(onNext(nil).utf8)), asked: ahead, at: Date(timeIntervalSinceNow: -60))
            PairServer.reply(next, onNext("01:14"))
            await model.load()
            #expect(model.plan?.card?.compare?.rows.first(where: \.selected)?.label == "01:14")
            #expect(WidgetStore.askedAt > .start)
        }
    }

    @Test func aRefusedChoiceSaysWhyBesideItself() async throws {
        try await signedInWatch { model in
            PairServer.hold(step)
            PairServer.reply(favourite, try CardOrders.card("home", "old", trip: "place:home"))
            model.choose(home)
            await model.load()
            let before = PairServer.asked(next)
            model.choose(try #require(model.answer?.card?.compare).rows[0].to, trip: "place:home")
            #expect(await until { PairServer.waiting == 1 })
            PairServer.refuse(step, saying: "That bus has gone")
            #expect(await until { !model.signalling })
            #expect(model.choice?.state == .failed("That bus has gone."))
            #expect(model.error == nil)
            #expect(PairServer.asked(next) == before)
            model.forgetChoice()
            #expect(model.choice == nil)
        }
    }

    @Test func aRefusalIsSaidUnderACardWhoseOtherBusesHaveLeft() throws {
        let a = try JSONDecoder().decode(NextAnswer.self, from: Data(try CardOrders.card("first", "old").utf8))
        let list = try #require(a.card?.compare)
        let left = try #require(list.rows.compactMap(\.leaveAt).max())
        var choice = BusChoice(target: .plan, trip: try #require(list.trip), to: list.rows[0].to)
        #expect(a.leftUnsaid(choice, at: left) == nil, "it is still being saved")
        choice.state = .failed("That bus has gone.")
        #expect(a.leftUnsaid(choice, at: left) == choice.said(over: list))
        #expect(a.leftUnsaid(choice, at: left.addingTimeInterval(-1)) == nil, "the button says it")
        #expect(a.leftUnsaid(BusChoice(target: .plan, trip: "place:home", to: nil, state: .failed(nil)), at: left) == nil)
    }

    @Test func aChoiceThatFailsLateSaysNothingOnNext() async throws {
        try await signedInWatch { model in
            PairServer.hold(step)
            model.choose(home)
            model.choose(nil, trip: "place:home")
            #expect(await until { PairServer.waiting == 1 })
            model.choose(.plan)
            PairServer.lose(step)
            #expect(await until { !model.signalling })
            #expect(model.error == nil)
        }
    }

    @Test func aFailureIsSaidOnceWhereTheRiderIs() async throws {
        try await signedInWatch { model in
            PairServer.hold(step)
            PairServer.reply(favourite, try CardOrders.card("home", "old", trip: "place:home"))
            model.choose(home)
            await model.load()
            for isAway in [false, true] {
                model.choose(home)
                model.choose(try #require(model.answer?.card?.compare).rows[0].to, trip: "place:home")
                #expect(await until { PairServer.waiting == 1 })
                if isAway { model.choose(.nearby) }
                #expect(model.lostElsewhere() == nil, "it is still being saved")
                PairServer.refuse(step, saying: "That bus has gone.")
                #expect(await until { !model.signalling })
                let said = model.lostElsewhere()
                #expect(said?.hasPrefix("That bus has gone. ") == (isAway ? true : nil))
                model.choose(.nearby)
                #expect(model.lostElsewhere() == nil, "it is told once, wherever that was")
                model.forgetChoice()
                PairServer.hold(step)
            }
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

extension PairServer {
    static var hasLanded: Bool { Api.inFlight.withLock { $0 } == waiting }

    static func requests(_ ask: String) -> [UUID] { state.withLock { $0.waiting.filter { $0.ask == ask }.map(\.id) } }

    static func answer(_ id: UUID, _ status: Int, _ body: String) {
        state.withLock { s in
            s.waiting.removeAll { $0.id == id }
            s.replies[id] = Reply(status: status, body: body, code: .timedOut)
        }
    }
}

@MainActor private final class WatchCards: OrderedCards {
    private var model: WatchModel
    private let view: WatchModel.View
    private let ends: CardOrders.Ends
    var pair: TimeInterval?
    private var away: WatchModel.View { view == .plan ? .place(key: "home", label: "Home") : .plan }
    private var loads: [Task<Void, Never>] = []

    init(_ model: WatchModel, on view: WatchModel.View, ends: CardOrders.Ends = .boarding) {
        (self.model, self.view, self.ends) = (model, view, ends)
    }

    let asksAgain = false
    var hasLanded: Bool { PairServer.hasLanded && (model.choice?.isSending != true || PairServer.waiting > 0) }

    var card: NextAnswer? { model.answer }
    var choice: BusChoice? { model.choice?.target == model.view.target ? model.choice : nil }
    var failure: String? { model.error }
    var isOpen: Bool { !model.signalling && model.savedTimes == nil && model.choice?.isSending != true }

    private func ask(_ name: String) -> String {
        name == "save" || name == "second" ? step : (view == .plan) == (name == "there") ? favourite : next
    }

    func told() -> String? { model.lostChoiceSaid() }
    func waiting(_ name: String) -> [UUID] { PairServer.requests(ask(name)) }

    func begin(leaving: Bool) async throws {
        let left = waiting("save") + waiting("again") + waiting("there")
        for request in left { PairServer.answer(request, 0, "") }
        if !left.isEmpty { _ = await CardOrders.until { Api.inFlight.withLock { $0 } == 0 } }
        Kept.forget()
        model = WatchModel()
        model.choose(view)
        PairServer.hold(step)
        PairServer.hold(ask("first"))
        PairServer.hold(ask("there"))
        let load = try await press("first")
        _ = await CardOrders.until { !waiting("first").isEmpty }
        try answer("first", try #require(waiting("first").first), "old")
        await load?.value
    }

    func press(_ name: String) async throws -> Task<Void, Never>? {
        guard name == "save" || name == "second" else {
            WidgetStore.answerAt = Date(timeIntervalSinceNow: -60)
            if name == "there" || name == "back" {
                for load in loads { load.cancel() }
                loads = []
                model.choose(name == "there" ? away : view)
            }
            let load = Task { [model] in await model.load() }
            loads.append(load)
            return load
        }
        let list = try #require(model.answer?.card?.compare)
        model.choose(list.rows[name == "save" ? 0 : 2].to, trip: try #require(list.trip))
        return nil
    }

    func answer(_ name: String, _ request: UUID, _ how: String) throws {
        let body =
            how == "refused"
            ? #"{"error":"no"}"#
            : try CardOrders.card(
                name, how, trip: ask(name) == favourite || (view != .plan && ask(name) == step) ? "place:home" : CardOrders.here,
                ends: ends, pair: pair)
        PairServer.answer(request, ["refused": 409, "lost": 0, "landed": 0, "fails": 0][how] ?? 200, body)
    }
}

@MainActor extension WatchTests {
    private func finishesAway(_ order: [String]) -> Bool { order.starts(with: ["refresh asked", "there asked"]) { $0.hasPrefix($1) } }

    @Test(arguments: [WatchModel.View.plan, .place(key: "home", label: "Home")])
    func everyCardIsPlacedByWhenItWasAskedFor(on view: WatchModel.View) async throws {
        try await signedInWatch { model in
            defer { Kept.forget() }
            let orders = try CardOrders.all().filter { order in
                !order.contains { $0.hasPrefix("button") }
                    && (view == .plan ? !finishesAway(order) : !order.contains { $0.contains(" idle:") })
            }
            let wrong = try await CardOrders.wrong(on: WatchCards(model, on: view), in: orders)
            #expect(wrong.isEmpty, "\(wrong.count) wrong:\n\(wrong.joined(separator: "\n"))")
        }
    }

    @Test func aChoiceEndsWhenItsRowSays() async throws {
        try await signedInWatch { model in
            defer { Kept.forget() }
            let wrong = try await CardOrders.wrong(on: WatchCards(model, on: .plan, ends: .leaving), in: CardOrders.timed())
            #expect(wrong.isEmpty, "\(wrong.count) wrong:\n\(wrong.joined(separator: "\n"))")
        }
    }
}
