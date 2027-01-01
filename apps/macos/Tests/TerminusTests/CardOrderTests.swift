import Foundation
import Testing

@testable import Terminus

private let step = "/api/me/step"
private let next = "/api/me/next"
private let signal = "/api/me/signal"
private let day = "/api/me/day"

@MainActor private final class MacCards: OrderedCards {
    let app: AppModel

    init(_ app: AppModel) { self.app = app }

    let asksAgain = true
    var hasLanded: Bool {
        get async {
            let paths = [step, next, signal]
            let open = await URLSession.shared.allTasks.filter { paths.contains($0.originalRequest?.url?.path ?? "") }
            return open.count == paths.map(FakeServer.waiting).reduce(0, +)
        }
    }

    var card: NextAnswer? { app.plan }
    var choice: BusChoice? { app.choice }
    var isOpen: Bool { !app.signalling && app.savedTimes == nil && app.choice?.isSending != true }

    private func path(_ name: String) -> String { ["save": step, "second": step, "button": signal][name] ?? next }

    func waiting(_ name: String) -> [UUID] { FakeServer.requests(path(name)) }

    func begin() async throws {
        let row = #"{"kind":"class","key":"k","label":"L","title":"L","status":"next","startsAt":"2026-08-27T02:00:00Z","removable":true}"#
        FakeServer.answer(day, to: FakeServer.token, with: #"{"date":"\#(OfflineDay.sgtDate(ServerClock.now))","items":[\#(row)]}"#)
        for path in [step, next, signal] {
            FakeServer.answer(path, to: FakeServer.token, with: try CardOrders.card("first", "old"))
            FakeServer.answer(path, status: 200)
            FakeServer.release(path)
        }
        await until { !app.signalling && !app.loading }
        app.forgetChoice()
        await app.timetableChanged()
        await until { app.day?.items.isEmpty == false }
        FakeServer.hold(step, next, signal)
    }

    func press(_ name: String) async throws -> Task<Void, Never>? {
        switch name {
        case "save", "second":
            let list = try #require(app.plan?.card?.compare)
            app.choose(list.rows[name == "save" ? 0 : 2].to, trip: try #require(list.trip))
        case "button": app.removeFromToday(try #require(app.day?.items.first))
        default: return Task { await app.refresh(waiting: false) }
        }
        return nil
    }

    func answer(_ name: String, _ request: UUID, _ how: String) throws {
        FakeServer.answer(path(name), status: ["refused": 409, "lost": 503, "fails": 503][how] ?? 200)
        FakeServer.release(request, saying: how == "refused" ? #"{"error":"no"}"# : try CardOrders.card(name, how))
        FakeServer.answer(path(name), status: 200)
    }
}

extension TokenStoreTests {
    @MainActor @Test func everyCardIsPlacedByWhenItWasAskedFor() async throws {
        let app = await launched()
        defer { quit(app) }
        await until { app.plan != nil && app.day != nil }
        app.stop()
        let wrong = try await CardOrders.wrong(on: MacCards(app), in: CardOrders.all())
        #expect(wrong.isEmpty, "\(wrong.count) wrong:\n\(wrong.joined(separator: "\n"))")
    }
}
