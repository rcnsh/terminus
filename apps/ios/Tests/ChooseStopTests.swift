import XCTest

@testable import Terminus

private let save = "PUT /api/me/profile"
private let lesson = Lesson(module: "HSI1000", venue: "E-Hybrid_B", day: 4, arriveByMin: 660, endMin: 780)

@MainActor final class ChooseStopTests: XCTestCase {
    private let settings = SettingsModel.shared
    private var app: AppModel { AppModel.shared }

    override func tearDown() async throws {
        for line in [save, FakeServer.day, FakeServer.next] { FakeServer.release(line) }
        settings.choosing = nil
        await FakeServer.signOut()
        ServerClock.assume(skew: 0)
    }

    private func golden(_ name: String) throws -> FakeServer.Reply {
        .init(body: try String(contentsOf: fixtures.appendingPathComponent("answers/\(name).json"), encoding: .utf8))
    }

    private func unresolved(_ modules: String...) -> FakeServer.Reply {
        let rows = modules.map { #"{"module":"\#($0)","venue":"E-Hybrid_B","day":4,"arriveByMin":660,"endMin":780}"# }
        let held =
            #"{"lang":"\#(Prefs.shared.lang)","clock":"\#(Prefs.shared.clock)","trips":[],"unresolved":[\#(rows.joined(separator: ","))]}"#
        return .init(body: held, headers: ["etag": "\"p1\""])
    }

    private func signIn(_ held: FakeServer.Reply) async throws {
        ServerClock.assume(skew: parseISODate("2026-08-27T02:30:00Z")!.timeIntervalSinceNow)
        var replies = FakeServer.account
        replies[FakeServer.next] = try golden("needs-stop")
        replies[FakeServer.day] = try golden("day-needs-stop")
        replies[FakeServer.profile] = held
        await FakeServer.signIn(replies)
        await FakeServer.until("the day is shown") { app.day?.items.isEmpty == false && app.answer != nil }
    }

    private var asked: Lesson? { app.day?.items.compactMap(\.choose).first?.lesson }

    func testTheCardAndTheRowNameTheLessonToOpen() async throws {
        try await signIn(unresolved("HSI1000"))
        XCTAssertEqual(app.answer?.card?.heading, "Thu · 11:00")
        XCTAssertEqual(app.answer?.card?.choose, ChooseStop(label: "Choose a stop", lesson: lesson))
        XCTAssertEqual(app.day?.items.map(\.choose?.lesson), [nil, lesson, nil])
        let face = WidgetFace.of(paired: true, mode: .timetable, answer: app.answer, error: nil, offline: nil, now: ServerClock.now)
        XCTAssertEqual([face.heading, face.headline], ["Thu · 11:00", "HSI1000 needs a stop"])
    }

    func testTheStopIsSavedForTheLessonNamedAndNowIsAskedForAgain() async throws {
        try await signIn(unresolved("GEA1000", "HSI1000"))
        await settings.chooseStop(lesson)
        let row = try XCTUnwrap(settings.choosing)
        XCTAssertEqual(row.module, "HSI1000")
        FakeServer.reply(save, unresolved("GEA1000"))
        FakeServer.reply(FakeServer.next, try golden("class-bus"))
        FakeServer.reply(FakeServer.day, try golden("day"))
        FakeServer.forget()
        FakeServer.hold(save)
        let placing = Task { await settings.placeChosen(row, to: "CLB") }
        await FakeServer.until("it is being saved") { FakeServer.waiting(save) == 1 }
        XCTAssertTrue(settings.placing)
        FakeServer.release(save)
        await placing.value
        XCTAssertFalse(settings.placing)
        let body = try XCTUnwrap(FakeServer.asked(save).first?.body)
        let sent = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any])
        XCTAssertEqual((sent["trips"] as? [[String: Any]])?.map { $0["to"] as? String }, ["CLB"])
        await FakeServer.until("the new day is shown") { asked == nil }
        XCTAssertNil(app.answer?.card?.choose)
        XCTAssertEqual(FakeServer.asked(FakeServer.next).count, 1)
        XCTAssertEqual(FakeServer.asked(FakeServer.day).count, 1)
        XCTAssertNil(app.note)
    }

    func testAStopStillBeingSavedForOneAccountDoesNotHoldUpTheNext() async throws {
        try await signIn(unresolved("HSI1000"))
        await settings.chooseStop(lesson)
        let row = try XCTUnwrap(settings.choosing)
        FakeServer.hold(save)
        let first = Task { await settings.placeChosen(row, to: "CLB") }
        await FakeServer.until("the first is being saved") { FakeServer.waiting(save) == 1 }
        app.signedIn(token: "test-token-of-b")
        settings.reset()
        XCTAssertFalse(settings.placing)
        await settings.refresh()
        let second = Task { await settings.placeChosen(row, to: "CLB") }
        await FakeServer.until("the second is being saved") { FakeServer.waiting(save) == 2 }
        XCTAssertTrue(settings.placing)
        FakeServer.release(save, nth: 0)
        await first.value
        XCTAssertTrue(settings.placing, "the first one ending is not the second one ending")
        FakeServer.release(save)
        await second.value
        XCTAssertFalse(settings.placing)
    }

    func testAStopThatCouldNotBeSavedSaysSoOnNowAndKeepsThePrompt() async throws {
        try await signIn(unresolved("HSI1000"))
        await settings.chooseStop(lesson)
        let row = try XCTUnwrap(settings.choosing)
        FakeServer.fail(save, .notConnectedToInternet)
        FakeServer.forget()
        await settings.placeChosen(row, to: "CLB")
        XCTAssertEqual(app.note, L("Not saved. %@", L("Couldn't reach terminus. Check your connection and try again.")))
        XCTAssertFalse(settings.placing)
        XCTAssertEqual(settings.profile?.unplaced, [row])
        XCTAssertEqual(asked, lesson)
        XCTAssertTrue(FakeServer.asked(FakeServer.next).isEmpty)
        FakeServer.fail(save, nil)
    }

    func testALessonAlreadyPlacedElsewhereIsNotOpened() async throws {
        try await signIn(unresolved("GEA1000"))
        FakeServer.reply(FakeServer.next, try golden("class-bus"))
        await settings.chooseStop(lesson)
        XCTAssertNil(settings.choosing)
        XCTAssertEqual(app.note, L("A class was changed on another device. Check it and try again."))
        XCTAssertNil(app.answer?.card?.choose)
    }

    func testRepliesAskedForBeforeTheStopWasChosenDoNotBringThePromptBack() async throws {
        try await signIn(unresolved("HSI1000"))
        for line in [FakeServer.day, FakeServer.next] { FakeServer.hold(line) }
        Task { await app.load(restart: true) }
        Task { await app.loadDay() }
        await FakeServer.until("the old ones are out") {
            FakeServer.waiting(FakeServer.day) >= 1 && FakeServer.waiting(FakeServer.next) >= 1
        }
        let old = FakeServer.waiting(FakeServer.day)
        Task { await app.timetableChanged() }
        await FakeServer.until("the new day is asked for") { FakeServer.waiting(FakeServer.day) == old + 1 }
        FakeServer.reply(FakeServer.day, try golden("day"))
        FakeServer.release(FakeServer.day, nth: old)
        FakeServer.reply(FakeServer.next, try golden("class-bus"))
        FakeServer.release(FakeServer.next)
        await FakeServer.until("the new day is shown") { asked == nil && app.answer?.card?.choose == nil }
        FakeServer.reply(FakeServer.day, try golden("day-needs-stop"))
        FakeServer.release(FakeServer.day)
        await FakeServer.quiet()
        XCTAssertNil(asked)
    }
}
