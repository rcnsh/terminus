import Foundation
import Testing

@testable import Terminus

private let noon = parseISODate("2026-08-27T04:00:00Z")!
private let fixtures = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../fixtures/answers")
    .standardized
private var token: String { FakeServer.token }

extension TokenStoreTests {
    @MainActor private func first(day: String?, at now: Date = noon) throws -> AppModel {
        #expect(TokenStore.write(token))
        if let day { Kept.save(.day, Data(day.utf8), for: token, now: noon) }
        let app = AppModel(snapshot: true)
        app.showKept(now: now)
        if day != nil { app.clock = now }
        return app
    }

    private func shows(_ s: AppModel.TodayShows) -> String {
        switch s {
        case .rows: "rows"
        case .skeleton: "skeleton"
        case .nothing: "nothing"
        }
    }

    @MainActor @Test func theFirstFramesTodayComesFromTheLastDayKept() throws {
        defer {
            _ = TokenStore.write(nil)
            try? FileManager.default.removeItem(at: dir)
        }
        let rows = try String(contentsOf: fixtures.appendingPathComponent("day.json"), encoding: .utf8)
        let none = #"{"date":"2026-08-27","items":[]}"#
        let tomorrow = noon.addingTimeInterval(86_400)
        for (day, now, expected) in [
            (rows, noon, "rows"), (none, noon, "nothing"), (rows, tomorrow, "skeleton"), (none, tomorrow, "nothing"),
            (nil, noon, "skeleton"),
        ] as [(String?, Date, String)] {
            let app = try first(day: day, at: now)
            #expect(shows(app.todayShows) == expected, "\(day == nil ? "none" : day == rows ? "rows" : "empty") at \(now)")
        }
    }

    @MainActor @Test func aFailedDayTakesTheSkeletonAway() async {
        #expect(TokenStore.write(token))
        FakeServer.start()
        FakeServer.answer("/api/me/day", status: 500)
        let app = AppModel(snapshot: true)
        defer { quit(app) }
        app.paired = true
        #expect(shows(app.todayShows) == "skeleton")
        await app.refresh()
        await until { shows(app.todayShows) == "nothing" }
        #expect(app.plan != nil && shows(app.todayShows) == "nothing")
    }

    @MainActor private func failedDay(after act: (AppModel) async -> Void) async {
        let app = await launched(holding: ["/api/me/day"])
        defer { quit(app) }
        let asked = { FakeServer.asked.filter { $0 == "/api/me/day" }.count }
        await until { app.plan != nil && asked() == 1 && !app.loading }
        FakeServer.answer("/api/me/day", status: 500)
        app.target = .place(key: "mrt")
        await act(app)
        await until { asked() == 2 }
        #expect(shows(app.todayShows) == "skeleton")
        FakeServer.release("/api/me/day")
        await until { shows(app.todayShows) == "nothing" }
        #expect(app.error == nil && shows(app.todayShows) == "nothing")
    }

    @MainActor @Test func aDayThatFailsAfterACardsButtonTakesTheSkeletonAway() async {
        await failedDay { $0.signal(CardAction(id: "boarded", label: "", trip: "a")) }
        #expect(FakeServer.asked.contains("/api/me/signal"))
    }

    @MainActor @Test func aDayThatFailsAfterGoingLaterTakesTheSkeletonAway() async {
        var later: Task<String?, Never>?
        await failedDay { app in later = Task { await app.goLater(atMin: 600) } }
        #expect(await later?.value == nil && FakeServer.asked.contains("/api/me/once"))
    }

    @MainActor @Test func anEmptyDayWaitsForTheCardBeforeThePopoverShrinks() async throws {
        let app = await launched(holding: ["/api/me/next"])
        defer { quit(app) }
        await until { app.day != nil }
        let day = try #require(app.day?.date)
        app.clock = try #require(parseISODate("\(day)T04:00:00Z"))
        #expect(app.plan == nil)
        #expect(shows(app.todayShows) == "skeleton")
        FakeServer.release("/api/me/next")
        await until { app.plan != nil }
        #expect(shows(app.todayShows) == "nothing")
    }
}
