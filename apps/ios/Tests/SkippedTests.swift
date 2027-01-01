import XCTest

@testable import Terminus

private let signal = "POST /api/me/signal"

extension AppModel {
    func undoRemove() { if let row = removed.last { undoSkip(row.id) } }
}

@MainActor final class SkippedTests: XCTestCase {
    private var app: AppModel!
    private var date: String { OfflineDay.sgtDate(ServerClock.now) }

    override func setUp() async throws {
        AppModel.shared.clearLocal()
        FakeServer.start(FakeServer.account)
        TokenStore.save("test-token")
        ServerClock.assume(skew: 0)
        FakeServer.hold(signal)
        Shared.lastDay = list("abc")
        app = AppModel()
        app.tab = .now
    }

    override func tearDown() async throws {
        app.clearLocal()
        FakeServer.release(signal)
        await FakeServer.signOut()
        ServerClock.assume(skew: 0)
    }

    private func row(_ key: Character) -> [String: Any] {
        let hours: [Character: Int] = ["a": 1, "b": 2, "c": 3]
        return [
            "kind": "class", "key": "\(key)", "label": "\(key.uppercased()) @ COM1", "title": "\(key.uppercased()) @ COM1",
            "startsAt": "\(date)T0\(hours[key]!):00:00Z", "removable": true,
        ]
    }

    private func list(_ keys: String, removed: String = "", until: Date = .distantFuture) -> Data {
        let gone = removed.map { row($0).merging(["until": ISO8601DateFormatter().string(from: min(until, .now + 86_400))]) { $1 } }
        return try! JSONSerialization.data(withJSONObject: ["date": date, "items": keys.map(row), "removed": gone])
    }

    private func card(undoing key: String, until: Date) throws -> FakeServer.Reply {
        var body = try XCTUnwrap(
            JSONSerialization.jsonObject(with: Data(contentsOf: fixtures.appendingPathComponent("answers/skipped-undo.json")))
                as? [String: Any])
        var card = try XCTUnwrap(body["card"] as? [String: Any])
        card["actions"] = [["id": "reset", "label": "Undo", "trip": key, "until": ISO8601DateFormatter().string(from: until)]]
        body["card"] = card
        return .init(body: String(decoding: try JSONSerialization.data(withJSONObject: body), as: UTF8.self))
    }

    private func shown() -> String { app.day?.items.map(\.key).joined() ?? "" }
    private func undoable() -> String { app.removed.map(\.id).joined() }

    private func send(_ press: () -> Void) async {
        let before = FakeServer.waiting(signal)
        press()
        await FakeServer.until("sent") { FakeServer.waiting(signal) == before + 1 }
    }

    private func remove(_ key: String) async throws {
        let item = try XCTUnwrap(app.day?.items.first { $0.key == key })
        await send { app.removeFromToday(item) }
    }

    private func answer(_ reply: FakeServer.Reply, nth: Int = 0, then list: Data) async {
        FakeServer.reply(FakeServer.day, .init(body: String(decoding: list, as: UTF8.self)))
        FakeServer.reply(signal, reply)
        FakeServer.release(signal, nth: nth)
        await FakeServer.quiet()
    }

    private var soon: Date { ServerClock.now.addingTimeInterval(600) }

    func testASkipIsSaidOnlyOnceTheServerHasIt() async throws {
        try await remove("b")
        XCTAssertNil(app.skipped, "still on its way")
        XCTAssertEqual(undoable(), "b", "Today offers Undo at once")
        await answer(try card(undoing: "b", until: soon), then: list("ac", removed: "b"))
        let one = try XCTUnwrap(app.skipped)
        XCTAssertEqual([one.key, one.text], ["b", L("%@ removed from today", "B")])
        XCTAssertNotNil(one.until)
        app.skippedSaid(one)
        XCTAssertNil(app.skipped)
        XCTAssertEqual(undoable(), "b", "Undo stays in Today")
    }

    func testASkipThatFailsIsSaidToHaveFailed() async throws {
        try await remove("b")
        await answer(.init(status: 500), then: list("abc"))
        XCTAssertNil(app.skipped)
        XCTAssertEqual(app.lostPress, L("Couldn't remove it. Check your connection."))
        XCTAssertNil(app.note(on: .now), "said by the bar, where Undo is")
        XCTAssertNil(app.error)
        XCTAssertEqual([shown(), undoable()], ["abc", ""])
    }

    private func assertTwoSkipsSayTheLater(_ laterFirst: Bool) async throws {
        try await remove("a")
        try await remove("b")
        let replies = [try card(undoing: "a", until: soon), try card(undoing: "b", until: soon)]
        await answer(replies[laterFirst ? 1 : 0], nth: laterFirst ? 1 : 0, then: list("c", removed: "ab"))
        await answer(replies[laterFirst ? 0 : 1], then: list("c", removed: "ab"))
        XCTAssertEqual(app.skipped?.key, "b")
        XCTAssertEqual(undoable(), "ab")
        app.undoSkip("a")
        XCTAssertEqual([shown(), undoable()], ["ac", "b"], "each on its own")
    }

    func testTwoSkipsSayTheLaterWhenItIsAnsweredLast() async throws { try await assertTwoSkipsSayTheLater(false) }
    func testTwoSkipsSayTheLaterWhenItIsAnsweredFirst() async throws { try await assertTwoSkipsSayTheLater(true) }

    func testUndoingOnceEndsTheMessageAndASecondTapSendsNothing() async throws {
        try await remove("b")
        await answer(try card(undoing: "b", until: soon), then: list("ac", removed: "b"))
        await send { app.undoSkip("b") }
        XCTAssertNil(app.skipped)
        XCTAssertEqual([shown(), undoable()], ["abc", ""])
        app.undoSkip("b")
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.waiting(signal), 1)
    }

    func testAnUndoThatIsTooLateSaysWhatTheServerSays() async throws {
        let why = "Too late to undo. B is still removed from today."
        try await remove("b")
        await answer(try card(undoing: "b", until: soon), then: list("ac", removed: "b"))
        await send { app.undoSkip("b") }
        await answer(.init(status: 409, body: #"{"error":"\#(why)"}"#), then: list("ac"))
        XCTAssertEqual(app.lostPress, why)
        XCTAssertNil(app.error)
        XCTAssertEqual([shown(), undoable()], ["ac", ""])
    }

    func testAnUndoIsNotSaidToHaveFailedOnceItsSkipFailsToo() async throws {
        try await remove("b")
        await send { app.undoSkip("b") }
        await answer(.init(status: 500), nth: 1, then: list("ac"))
        XCTAssertEqual(app.note, L("Couldn't put it back. Try again."))
        await answer(.init(status: 500), then: list("abc"))
        XCTAssertEqual(shown(), "abc")
        XCTAssertNil(app.note, "the class is back")
    }

    func testAMessageGoesWithItsTab() async throws {
        try await remove("b")
        app.tab = .map
        await answer(try card(undoing: "b", until: soon), then: list("ac", removed: "b"))
        XCTAssertNil(app.skipped, "answered on another tab")
        app.tab = .now
        XCTAssertNil(app.skipped)
        XCTAssertEqual(undoable(), "b")
    }

    func testASkipFromElsewhereIsOnlyInToday() async throws {
        FakeServer.reply(FakeServer.day, .init(body: String(decoding: list("a", removed: "bc"), as: UTF8.self)))
        await app.loadDay()
        XCTAssertNil(app.skipped)
        XCTAssertEqual([shown(), undoable()], ["a", "bc"])
        await send { app.undoSkip("c") }
        XCTAssertEqual([shown(), undoable()], ["ac", "b"], "back in its place before the server answers")
        XCTAssertEqual(WidgetStore.day()?.items.map(\.key), ["a", "c"], "and in the kept list")
        await answer(.init(status: 500), then: list("a", removed: "bc"))
        XCTAssertEqual(app.note, L("Couldn't put it back. Try again."))
        XCTAssertEqual([shown(), undoable()], ["a", "bc"])
    }

    func testEveryUndoGoesAtItsTimeAndNotBefore() async throws {
        let until = Date(timeIntervalSince1970: (ServerClock.now.timeIntervalSince1970 + 600).rounded(.down))
        try await remove("b")
        await answer(try card(undoing: "b", until: until), then: list("ac", removed: "b", until: until))
        XCTAssertEqual(app.undoEnds.first, until)
        for (from, left) in [(-5.0, "b"), (0.01, "")] {
            ServerClock.assume(skew: until.addingTimeInterval(from).timeIntervalSinceNow)
            let following = Task { await app.followUndoEnds() }
            try await Task.sleep(for: .milliseconds(100))
            following.cancel()
            XCTAssertEqual(undoable(), left, "\(from) s from its end")
            XCTAssertEqual(app.skipped == nil, left.isEmpty)
            XCTAssertEqual(shown(), "ac")
        }
    }
}
