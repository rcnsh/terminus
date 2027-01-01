import Foundation
import Testing

@testable import Terminus

private func decoded(_ data: Data) throws -> DayPlan { try JSONDecoder().decode(DayPlan.self, from: data) }

@MainActor @Test func aListAndACardAreTakenByWhenEachWasAskedFor() throws {
    var (state, cards) = (TodayState(unansweredUndo: .stands), CardOrder())
    let wrong = try TodayOrders.wrong(
        list: { state.show(try decoded($0), asked: $1, place: $2) }, card: { if cards.takes($1, on: .plan) { state.hear($0, asked: $1) } },
        row: { state.day?.items.first },
        begin: {
            (state, cards) = (TodayState(unansweredUndo: .stands), CardOrder())
            state.show(try decoded(try TodayOrders.list("leaves")), asked: 1)
        })
    #expect(wrong.isEmpty, "\(wrong.count) wrong:\n\(wrong.joined(separator: "\n"))")
}

@Test func theKeptListSaysWhatTheScreenSaid() throws {
    var state = TodayState(unansweredUndo: .stands)
    let raw = try TodayOrders.list("leaves")
    state.show(try decoded(raw), asked: 1)
    let quiet = try #require(state.day)
    #expect(DayPlan.raw(raw, saying: quiet.items) == raw)
    state.hear(try TodayOrders.card("arrived"), asked: CardOrder.next())
    let heard = try #require(state.day)
    let arrived = DayPlan.raw(raw, saying: heard.items)
    let row = try #require(try decoded(arrived).items.first)
    #expect(row.line == TodayOrders.arrived && row.arrived && row.leave == nil)
    state.hear(try TodayOrders.card("left"), asked: CardOrder.next())
    let gone = try #require(state.day)
    let left = try #require(try decoded(DayPlan.raw(arrived, saying: gone.items)).items.first)
    #expect(left.line == TodayOrders.leaves && !left.arrived)
}

extension TokenStoreTests {
    @MainActor @Test func aListFromBeforeTheArrivalNeverPutsTheDepartureBack() async throws {
        let (next, day) = ("/api/me/next", "/api/me/day")
        let app = await launched()
        defer { quit(app) }
        await until { app.plan != nil && app.day != nil }
        let today = OfflineDay.sgtDate(ServerClock.now)
        let list = String(decoding: try TodayOrders.list("leaves", on: today), as: UTF8.self)
        let arrival = String(decoding: try TodayOrders.reply("arrived", on: today), as: UTF8.self)
        for isListFirst in [true, false] {
            await until { !app.loading }
            FakeServer.hold(next, day)
            let refresh = Task { await app.timetableChanged() }
            await until { !FakeServer.requests(next).isEmpty && !FakeServer.requests(day).isEmpty }
            let (lists, cards) = (FakeServer.requests(day), FakeServer.requests(next))
            if isListFirst { for one in lists { FakeServer.release(one, saying: list) } }
            for one in cards { FakeServer.release(one, saying: arrival) }
            if !isListFirst { for one in lists { FakeServer.release(one, saying: list) } }
            FakeServer.answer(next, to: FakeServer.token, with: arrival)
            FakeServer.answer(day, to: FakeServer.token, with: list)
            FakeServer.release(next)
            FakeServer.release(day)
            await refresh.value
            await until { app.day?.items.first?.arrived == true }
            #expect(app.day?.items.first?.line == TodayOrders.arrived, "list first: \(isListFirst)")
        }
    }
}
