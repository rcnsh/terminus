import Foundation
import Testing

@testable import Terminus

private let lesson = Lesson(module: "HSI1000", venue: "E-Hybrid_B", day: 4, arriveByMin: 660, endMin: 780)
private let answers = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../fixtures/answers")
    .standardized
private let (next, day, profile) = ("/api/me/next", "/api/me/day", "/api/me/profile")

private func golden(_ name: String) throws -> String {
    try String(contentsOf: answers.appendingPathComponent("\(name).json"), encoding: .utf8)
}

private func unresolved(_ modules: String...) -> String {
    let rows = modules.map { #"{"module":"\#($0)","venue":"E-Hybrid_B","day":4,"arriveByMin":660,"endMin":780}"# }
    return #"{"lang":"auto","trips":[],"unresolved":[\#(rows.joined(separator: ","))]}"#
}

@MainActor @Test func aClassWithNoStopLeadsWithItsTimeAndTheLessonToOpen() throws {
    let app = AppModel(snapshot: true)
    for (name, head, title) in [
        ("needs-stop", "Thu · 11:00", "HSI1000 needs a stop"), ("zh/needs-stop", "周四 · 11:00", "HSI1000 需要选择车站"),
    ] {
        let a = try JSONDecoder().decode(NextAnswer.self, from: Data(golden(name).utf8))
        app.clock = try #require(a.asOf.flatMap(parseISODate))
        let lines = Header(model: app).lines(a, resting: false, offline: nil, now: app.clock)
        #expect(lines.head == head && lines.big == title && lines.status == nil)
        #expect(a.card?.choose?.lesson == lesson)
    }
    let rows = try JSONDecoder().decode(DayPlan.self, from: Data(golden("day-needs-stop").utf8)).items
    #expect(rows.map(\.choose?.lesson) == [nil, lesson, nil])
}

extension TokenStoreTests {
    @MainActor private func asking(_ held: String) async throws -> AppModel {
        let app = await launched()
        await until { app.plan != nil && app.day != nil && !app.loading }
        FakeServer.answer(profile, to: FakeServer.token, with: held)
        FakeServer.answer(next, to: FakeServer.token, with: try golden("needs-stop"))
        await app.refresh()
        #expect(app.plan?.card?.choose?.lesson == lesson)
        return app
    }

    @MainActor private func days() -> Int { FakeServer.asked.filter { $0 == day }.count }

    @MainActor @Test func aStopChosenInThePopoverIsSavedForThatLessonAndTheCardAndDayAreAskedForAgain() async throws {
        let app = try await asking(unresolved("GEA1000", "HSI1000"))
        defer { quit(app) }
        let before = days()
        FakeServer.answer(next, to: FakeServer.token, with: try golden("class-bus"))
        app.place(lesson, at: "CLB")
        #expect(app.placing == lesson)
        await until { app.placing == nil && days() == before + 1 }
        let sent = try #require(FakeServer.sent(profile))
        #expect((sent["trips"] as? [[String: Any]])?.map { $0["to"] as? String } == ["CLB"])
        #expect((sent["unresolved"] as? [[String: Any]])?.map { $0["module"] as? String } == ["GEA1000"])
        #expect(app.placeFailed == nil && app.plan?.card?.choose == nil)
    }

    @MainActor @Test func aStopThatCouldNotBeSavedSaysSoAndKeepsThePrompt() async throws {
        let app = try await asking(unresolved("HSI1000"))
        defer { quit(app) }
        FakeServer.answer("PUT \(profile)", status: 400)
        app.place(lesson, at: "CLB")
        await until { app.placing == nil }
        #expect(app.placeFailed?.hasPrefix("Not saved. ") == true)
        #expect(app.plan?.card?.choose?.lesson == lesson)
    }

    @MainActor @Test func aLessonAlreadyPlacedElsewhereSaysItChangedAndRefreshes() async throws {
        let app = try await asking(unresolved("GEA1000"))
        defer { quit(app) }
        FakeServer.answer(next, to: FakeServer.token, with: try golden("class-bus"))
        app.place(lesson, at: "CLB")
        await until { app.placing == nil }
        #expect(app.placeFailed == "A class was changed on another device. Check it and try again.")
        #expect(app.plan?.card?.choose == nil)
    }
}
