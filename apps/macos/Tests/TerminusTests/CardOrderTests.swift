import Foundation
import Testing

@testable import Terminus

private let step = "/api/me/step"
private let next = "/api/me/next"
private let signal = "/api/me/signal"
private let day = "/api/me/day"

@MainActor private final class MacCards: OrderedCards {
    let app: AppModel
    private var isLeaving = false
    private let home: Target
    private let there: Target
    private let ends: CardOrders.Ends
    var pair: TimeInterval?

    init(_ app: AppModel, on home: Target = .plan, ends: CardOrders.Ends) {
        (self.app, self.home, there, self.ends) = (app, home, home == .plan ? .place(key: "home") : .plan, ends)
    }

    let asksAgain = true
    var hasLanded: Bool { get async { await FakeServer.hasLanded(step, next, signal) } }

    var card: NextAnswer? { app.shown }
    var choice: BusChoice? { app.choice?.target == app.target ? app.choice : nil }
    var failure: String? { app.answerProblem ?? app.problem }
    var isOpen: Bool { !app.signalling && app.savedTimes == nil && app.choice?.isSending != true }

    private func path(_ name: String) -> String { ["save": step, "second": step, "button": signal][name] ?? next }

    func told() -> String? { app.lostChoiceSaid() }
    func waiting(_ name: String) -> [UUID] { FakeServer.requests(path(name)) }

    private func card(_ name: String, _ how: String) throws -> String {
        try CardOrders.card(name, how, trip: (name == "there") == (home == .plan) ? "place:home" : CardOrders.here, ends: ends, pair: pair)
    }

    private func goes(to target: Target, showing name: String) async throws {
        FakeServer.answer(next, to: FakeServer.token, with: try card(name, "old"))
        if app.target == target { await app.timetableChanged() } else { app.select(target) }
        await until { !app.loading && app.shown?.dest?.label.contains("[\(name)]") == true }
        app.stop()
    }

    func begin(leaving: Bool) async throws {
        let row = #"{"kind":"class","key":"k","label":"L","title":"L","status":"next","startsAt":"2026-08-27T02:00:00Z","removable":true}"#
        FakeServer.answer(day, to: FakeServer.token, with: #"{"date":"\#(OfflineDay.sgtDate(ServerClock.now))","items":[\#(row)]}"#)
        isLeaving = leaving
        for path in [step, next, signal] {
            FakeServer.answer(path, to: FakeServer.token, with: try card("first", "old"))
            FakeServer.answer(path, status: 200)
            FakeServer.release(path)
        }
        await until { !app.signalling && !app.loading }
        app.forgetChoice()
        if leaving { try await goes(to: there, showing: "before") }
        try await goes(to: home, showing: "first")
        await until { app.day?.items.isEmpty == false }
        FakeServer.hold(step, next, signal)
    }

    func press(_ name: String) async throws -> Task<Void, Never>? {
        switch name {
        case "save", "second":
            let list = try #require(app.shown?.card?.compare)
            app.choose(list.rows[name == "save" ? 0 : 2].to, trip: try #require(list.trip))
        case "there": app.select(there)
        case "back": app.select(home)
        case "refresh" where isLeaving: app.start()
        case "button": app.removeFromToday(try #require(app.day?.items.first))
        default: return Task { await app.refresh(waiting: false) }
        }
        return nil
    }

    func answer(_ name: String, _ request: UUID, _ how: String) throws {
        FakeServer.answer(path(name), status: ["refused": 409, "lost": 503, "landed": 503, "fails": 503][how] ?? 200)
        FakeServer.release(request, saying: how == "refused" ? #"{"error":"no"}"# : try card(name, how))
        FakeServer.answer(path(name), status: 200)
    }
}

extension TokenStoreTests {
    @MainActor @Test func everyCardIsPlacedByWhenItWasAskedFor() async throws { try await takes(.plan, CardOrders.all()) }

    @MainActor @Test func aFavouritesCardsAreJudgedApartFromNext() async throws {
        try await takes(.place(key: "home"), CardOrders.trips())
    }

    @MainActor @Test func aChoiceEndsWhenItsRowSays() async throws { try await takes(.plan, CardOrders.timed(), ends: .leaving) }

    @MainActor private func takes(_ home: Target, _ orders: [[String]], ends: CardOrders.Ends = .boarding) async throws {
        let app = await launched()
        defer { quit(app) }
        await until { app.plan != nil && app.day != nil }
        app.stop()
        let wrong = try await CardOrders.wrong(on: MacCards(app, on: home, ends: ends), in: orders)
        #expect(wrong.isEmpty, "\(wrong.count) wrong:\n\(wrong.joined(separator: "\n"))")
    }
}
