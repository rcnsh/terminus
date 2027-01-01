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
    }

    private struct State: Sendable {
        var asked: [(line: String, token: String?)] = []
        var stepBody: Data?
        var queries: [String?] = []
        var languages: [String?] = []
        var bodies: [String: String] = [:]
        var held: Set<String> = [pairing]
        var waiting: [(id: UUID, ask: String)] = []
        var replies: [UUID: Reply] = [:]
    }

    private static let state = Mutex(State())
    private static let unreached = 0
    private static let home = #"{"label":"Home","mode":"trip","places":[]}"#

    static func start() { state.withLock { $0 = State() } }

    static var languages: [String?] { state.withLock { $0.languages } }
    static var queries: [String?] { state.withLock { $0.queries } }
    static var stepBody: Data? { state.withLock { $0.stepBody } }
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
    static func free(_ ask: String) { state.withLock { _ = $0.held.remove(ask) } }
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
            if line == nearby { s.queries.append(request.url?.query) }
            s.languages.append(request.value(forHTTPHeaderField: "accept-language"))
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

@MainActor extension WatchTests {
    @Test func noTestCanReachTheRealServer() {
        #expect(Servers.isLocal(Api.base))
    }

    private func code(_ c: String) -> WatchHandoff.Code { .init(code: c, lang: "en", clock: "auto", sentAt: Date()) }

    private func until(for turns: Int = 500, _ done: () -> Bool) async -> Bool {
        for _ in 0..<turns {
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

    @Test(arguments: ["answer", "press", "account"]) func aLateFailureLeavesWhatCameSinceAlone(since: String) async throws {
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
            case "press": WidgetStore.pressCards += 1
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

    @Test func theButtonsWorkAgainAfterASignOutDuringAChoice() async throws {
        for signsOut in [true, false] {
            try await signedInWatch { model in
                PairServer.hold(step)
                model.choose(nil, trip: "place:home")
                #expect(await until { PairServer.waiting == 1 })
                #expect(model.signalling)
                if signsOut {
                    model.signOut()
                    PairServer.arrive(step)
                    #expect(await until { PairServer.asked(logout) == ["old-token"] })
                } else {
                    PairServer.refuse(step)
                }
                #expect(await until { !model.paired })
                #expect(!model.signalling)
            }
        }
    }

    @Test func theButtonsWorkAgainAfterAPairingDuringAChoice() async throws {
        try await signedInWatch { model in
            PairServer.hold(step)
            model.choose(nil, trip: "place:home")
            #expect(await until { PairServer.waiting == 1 })
            let paired = Task { await model.redeem(code("ABC234")) }
            #expect(await until { PairServer.waiting == 2 })
            PairServer.answerPairing(200, #"{"token":"new-token"}"#)
            await paired.value
            PairServer.arrive(step)
            #expect(model.paired)
            #expect(!model.signalling)
            #expect(await until { PairServer.asked(logout) == ["old-token"] })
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

    @Test func aChoiceThatFailsSaysSoOnItsCard() async throws {
        try await signedInWatch { model in
            PairServer.hold(step)
            model.choose(home)
            model.choose(nil, trip: "place:home")
            #expect(await until { PairServer.waiting == 1 })
            PairServer.lose(step)
            #expect(await until { !model.signalling })
            #expect(model.error == L("Offline"))
        }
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
