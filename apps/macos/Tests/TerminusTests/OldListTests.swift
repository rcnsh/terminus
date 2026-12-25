import Foundation
import Testing

@testable import Terminus

private var token: String { FakeServer.token }
private let min15 = AppModel.listOldS
private var today: String { OfflineDay.sgtDate(ServerClock.now) }

private func iso(_ d: Date) -> String { ISO8601DateFormatter().string(from: d) }
private func card(staleAt: Date?) -> String {
    #"{"label":"D2","mode":"trip","places":[],"card":{"title":"D2"\#(staleAt.map { #","staleAt":"\#(iso($0))""# } ?? "")}}"#
}
private func answer(staleAt: Date?) -> NextAnswer {
    try! JSONDecoder().decode(NextAnswer.self, from: Data(card(staleAt: staleAt).utf8))
}
private func list(_ note: String) -> String {
    let rows = ["a", "b"].map {
        #"{"kind":"class","key":"\#($0)","label":"\#($0)","title":"\#($0)","status":"later","startsAt":"2026-08-27T02:00:00Z","removable":true}"#
    }
    return #"{"date":"\#(today)","items":[\#(rows.joined(separator: ","))],"note":"\#(note)"}"#
}

@Test func aListIsOldFifteenMinutesAfterItsAnswerOrOnceTheCardAboveItIs() {
    let now = parseISODate("2026-08-27T01:20:00Z")!
    let old = { (at: Date?, card: NextAnswer?) in AppModel.isListOld(answeredAt: at, at: now, under: card) }
    let stale = now.addingTimeInterval(-300)
    #expect(old(nil, nil) && old(nil, answer(staleAt: now.addingTimeInterval(60))))
    #expect(!old(now.addingTimeInterval(-min15 + 1), nil) && old(now.addingTimeInterval(-min15), nil))
    #expect(old(now.addingTimeInterval(-min15), answer(staleAt: now.addingTimeInterval(60))))
    #expect(!old(now.addingTimeInterval(-600), answer(staleAt: now.addingTimeInterval(60))))
    #expect(old(stale.addingTimeInterval(-1), answer(staleAt: stale)) && !old(stale.addingTimeInterval(1), answer(staleAt: stale)))
    let bare = try! JSONDecoder().decode(NextAnswer.self, from: Data(#"{"label":"D2"}"#.utf8))
    #expect(bare.isOld(at: now) && old(now, bare))
}

private func lastNights(asOf: Date, staleAt: Date?) -> String {
    let stale = staleAt.map { #","staleAt":"\#(iso($0))""# } ?? ""
    return #"{"label":"D2","mode":"trip","places":[],"asOf":"\#(iso(asOf))","card":{"title":"D2"\#(stale)}}"#
}

@Test(arguments: [-400, 21_600, nil] as [TimeInterval?]) func aListAnsweredAfterMidnightIsFreshUnderLastNightsCard(_ stale: TimeInterval?) {
    let midnight = parseISODate("2026-08-26T16:00:00Z")!
    let staleAt = stale.map { midnight.addingTimeInterval($0) }
    let card = try! JSONDecoder().decode(
        NextAnswer.self, from: Data(lastNights(asOf: midnight.addingTimeInterval(-1_800), staleAt: staleAt).utf8))
    let old = { (at: TimeInterval) in
        AppModel.isListOld(answeredAt: midnight.addingTimeInterval(at), at: midnight.addingTimeInterval(300), under: card)
    }
    #expect(card.isOld(at: midnight))
    let wentOld = min(stale ?? 0, 0)
    #expect(old(wentOld - 1) && !old(wentOld) && !old(wentOld + 1) && !old(299))
}

@Test func aListAnsweredBeforeTodaysCardWentOldStaysOld() {
    let now = parseISODate("2026-08-27T01:20:00Z")!
    let stale = now.addingTimeInterval(-300)
    let card = try! JSONDecoder().decode(NextAnswer.self, from: Data(lastNights(asOf: now.addingTimeInterval(-900), staleAt: stale).utf8))
    let old = { AppModel.isListOld(answeredAt: stale.addingTimeInterval($0), at: now, under: card) }
    #expect(old(-1) && !old(0) && !old(1))
}

@Test func aFastClockDoesNotMakeAListOld() {
    let answered = parseISODate("2026-08-27T01:00:00Z")!
    let fast = answered.addingTimeInterval(600 + 600)
    #expect(AppModel.isListOld(answeredAt: answered, at: fast, under: nil))
    #expect(!AppModel.isListOld(answeredAt: answered, at: ServerClock.now(local: fast, skew: -600), under: nil))
}

@MainActor @Test func onlyTheNextCardSaysTheListIsOld() {
    let app = AppModel(snapshot: true)
    let now = ServerClock.now
    app.answers = [.plan: answer(staleAt: now.addingTimeInterval(-60))]
    app.day = try! JSONDecoder().decode(DayPlan.self, from: Data(list("").utf8))
    app.day?.answeredAt = now.addingTimeInterval(-120)
    #expect(app.listIsOld(at: now))
    app.target = .place(key: "mrt")
    #expect(!app.listIsOld(at: now))
}

@MainActor @Test func theClockTurnsWhenTheListGoesOld() {
    let app = AppModel(snapshot: true)
    let now = ServerClock.now
    app.day = try! JSONDecoder().decode(DayPlan.self, from: Data(list("").utf8))
    app.day?.answeredAt = now.addingTimeInterval(5 - min15)
    #expect(abs(app.untilOld(at: now) - 5.1) < 0.01)
    #expect(app.untilOld(at: now.addingTimeInterval(5)) == 30)
}

extension TokenStoreTests {
    @MainActor private func reopened(cardStale: TimeInterval?, listAged: TimeInterval?) -> AppModel {
        #expect(TokenStore.write(token))
        let now = ServerClock.now
        if let cardStale {
            Kept.save(.next, Data(card(staleAt: now.addingTimeInterval(cardStale)).utf8), for: token, now: now.addingTimeInterval(-1_200))
        }
        if let listAged { Kept.save(.day, Data(list("kept").utf8), for: token, now: now.addingTimeInterval(-listAged)) }
        FakeServer.start(holding: ["/api/me/next", "/api/me/day"])
        FakeServer.answer("/api/me/next", to: token, with: card(staleAt: now.addingTimeInterval(600)))
        FakeServer.answer("/api/me/day", to: token, with: list("fresh"))
        let app = AppModel(snapshot: true)
        app.paired = true
        app.showKept()
        app.start(waiting: true)
        return app
    }

    @MainActor private func old(_ app: AppModel) -> Bool { app.listIsOld(at: ServerClock.now) }
    @MainActor private func bothAsked() async {
        await until { FakeServer.asked.contains("/api/me/next") && FakeServer.asked.contains("/api/me/day") }
    }

    @MainActor @Test func aListReopenedTwentyMinutesOnStaysOldUntilItsOwnAnswer() async {
        let app = reopened(cardStale: -300, listAged: 1_200)
        defer { quit(app) }
        #expect(app.today != nil && app.listIsOld(at: app.clock))
        await bothAsked()
        FakeServer.release("/api/me/next")
        await until { !app.planKept }
        #expect(app.day?.note == "kept" && !app.isOld(app.plan, at: ServerClock.now) && old(app))
        FakeServer.release("/api/me/day")
        await until { app.day?.note == "fresh" }
        #expect(!old(app))
    }

    @MainActor @Test func aListTenMinutesOldIsNormalOnceItsCardIsFresh() async throws {
        let app = reopened(cardStale: -300, listAged: 600)
        defer { quit(app) }
        #expect(old(app))
        await bothAsked()
        FakeServer.answer("/api/me/day", status: 500)
        FakeServer.release("/api/me/next")
        await until { !app.planKept }
        #expect(!old(app))
        FakeServer.release("/api/me/day")
        try await Task.sleep(for: .milliseconds(200))
        #expect(app.day?.note == "kept" && !old(app) && app.listIsOld(at: ServerClock.now.addingTimeInterval(301)))
    }

    @MainActor @Test func aCardStillGoodLeavesAnEarlierListNormalOnReopening() {
        let app = reopened(cardStale: 300, listAged: 600)
        defer { quit(app) }
        #expect(app.today != nil && !old(app))
    }

    @MainActor @Test(arguments: [true, false]) func yesterdaysListLeavesTodayAtMidnightWhileRunning(_ open: Bool) throws {
        let midnight = parseISODate("2026-08-26T16:00:00Z")!
        FakeServer.start()
        let app = AppModel(snapshot: true)
        defer { quit(app) }
        app.popoverOpen = open
        let night = lastNights(asOf: midnight.addingTimeInterval(-1_800), staleAt: midnight.addingTimeInterval(-900))
        app.answers = [.plan: try JSONDecoder().decode(NextAnswer.self, from: Data(night.utf8))]
        app.error = "Offline"
        let over = list("").replacingOccurrences(of: today, with: "2026-08-26").replacingOccurrences(
            of: "2026-08-27T02", with: "2026-08-26T02")
        app.day = try JSONDecoder().decode(DayPlan.self, from: Data(over.utf8))
        app.day?.answeredAt = midnight.addingTimeInterval(-600)
        app.clock = midnight.addingTimeInterval(-60)
        #expect(app.today?.items.count == 2 && !app.listIsOld(at: app.clock))
        #expect(abs(app.untilOld(at: midnight.addingTimeInterval(-20)) - 20.1) < 0.01)
        app.catchUpClock(at: midnight.addingTimeInterval(-1))
        #expect(app.today?.items.count == 2)
        app.catchUpClock(at: midnight.addingTimeInterval(0.1))
        #expect(app.today == nil)
        guard case .nothing = app.todayShows else { return #expect(Bool(false), "yesterday's rows are still shown") }
    }

    @MainActor @Test(arguments: [21_600, nil] as [TimeInterval?])
    func aListThatComesAfterMidnightIsNormalWhenItsCardFails(_ stale: TimeInterval?) async throws {
        let app = reopened(cardStale: nil, listAged: nil)
        defer { quit(app) }
        await bothAsked()
        let now = ServerClock.now
        let yesterday = lastNights(asOf: now.addingTimeInterval(-86_400), staleAt: stale.map { now.addingTimeInterval($0) })
        app.popoverOpen = true
        app.answers = [.plan: try JSONDecoder().decode(NextAnswer.self, from: Data(yesterday.utf8))]
        FakeServer.answer("/api/me/next", status: 500)
        FakeServer.release("/api/me/next")
        FakeServer.release("/api/me/day")
        await until(within: 5) { app.day?.note == "fresh" && !app.loading && app.error != nil }
        #expect(app.today != nil && app.isOld(app.plan, at: ServerClock.now))
        #expect(!old(app))
    }

    @MainActor @Test(arguments: [true, false]) func aFreshListIsNormalUnderACardThatFailed(_ listFirst: Bool) async throws {
        let app = reopened(cardStale: -300, listAged: 1_200)
        defer { quit(app) }
        await bothAsked()
        FakeServer.answer("/api/me/next", status: 500)
        if listFirst {
            FakeServer.release("/api/me/day")
            try await Task.sleep(for: .milliseconds(200))
            #expect(app.day?.note == "kept" && old(app))
            FakeServer.release("/api/me/next")
        } else {
            FakeServer.release("/api/me/next")
            await until { app.error != nil && !app.loading }
            #expect(app.day?.note == "kept" && old(app))
            FakeServer.release("/api/me/day")
        }
        await until(within: 5) { app.day?.note == "fresh" }
        #expect(app.error != nil && app.planKept && app.isOld(app.plan, at: ServerClock.now) && !old(app))
    }

    @MainActor @Test func aListIsStillOldWhenBothFailAndAfterAClassIsRemovedAndPutBack() async throws {
        let app = reopened(cardStale: -300, listAged: 1_200)
        defer { quit(app) }
        await bothAsked()
        for path in ["/api/me/next", "/api/me/day"] {
            FakeServer.answer(path, status: 500)
            FakeServer.release(path)
        }
        await until { app.error != nil && !app.loading }
        #expect(old(app))
        FakeServer.hold("/api/me/signal")
        FakeServer.answer("/api/me/signal", status: 500)
        app.removeFromToday(try #require(app.day?.items.first))
        #expect(app.day?.items.count == 1 && old(app))
        FakeServer.release("/api/me/signal")
        await until { app.removeFailed != nil }
        #expect(app.day?.items.count == 2 && old(app))
    }

    @MainActor @Test func theNextLaunchKnowsWhenTheListWasAnswered() async throws {
        let app = await launched()
        await until { app.day != nil }
        let answered = try #require(app.day?.answeredAt)
        app.stop()
        let again = AppModel(snapshot: true)
        defer { quit(again) }
        again.showKept(now: answered.addingTimeInterval(1_200))
        #expect(abs(try #require(again.day?.answeredAt).timeIntervalSince(answered)) < 0.01)
        #expect(again.listIsOld(at: again.clock))
        again.forgetAccount()
        #expect(again.day == nil)
    }

    @MainActor @Test func aKeptListAloneIsAgedByTheServersClock() throws {
        #expect(TokenStore.write(token))
        defer {
            _ = TokenStore.write(nil)
            try? FileManager.default.removeItem(at: dir)
        }
        let now = parseISODate("2026-08-27T01:20:00Z")!
        Kept.save(.day, Data(list("kept").utf8), for: token, now: now.addingTimeInterval(-600))
        let app = AppModel(snapshot: true)
        app.showKept(now: now)
        #expect(app.clock == now && app.day?.answeredAt == now.addingTimeInterval(-600))
    }
}
