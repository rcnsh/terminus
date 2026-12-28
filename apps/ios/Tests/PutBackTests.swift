import XCTest

@testable import Terminus

private let signal = "POST /api/me/signal"

private func list(_ keys: String, dayAfter days: Double = 0) -> Data {
    let hours: [Character: Int] = ["a": 1, "b": 2, "c": 3, "d": 4]
    let date = OfflineDay.sgtDate(ServerClock.now.addingTimeInterval(days * 24 * 3600))
    let items = keys.map {
        ["kind": "class", "key": "\($0)", "label": "\($0)", "startsAt": "\(date)T0\(hours[$0]!):00:00Z", "removable": true] as [String: Any]
    }
    return try! JSONSerialization.data(withJSONObject: ["date": date, "items": items] as [String: Any])
}

@MainActor final class PutBackTests: XCTestCase {
    private var opened: [AppModel] = []

    override func setUp() async throws {
        AppModel.shared.clearLocal()
        FakeServer.start(FakeServer.account)
        TokenStore.save("test-token")
        ServerClock.assume(skew: 0)
    }

    override func tearDown() async throws {
        for app in opened { app.clearLocal() }
        opened = []
        await FakeServer.signOut()
    }

    private func today(_ keys: String) -> AppModel {
        FakeServer.start(FakeServer.account)
        FakeServer.hold(signal)
        FakeServer.reply(signal, .init(status: 500))
        FakeServer.reply(FakeServer.day, .init(status: 503))
        Shared.lastDay = list(keys)
        let app = AppModel()
        opened.append(app)
        return app
    }

    private func shown(_ app: AppModel) -> String { app.day?.items.map(\.key).joined() ?? "" }

    private func remove(_ keys: String, from app: AppModel) async throws {
        for key in keys {
            let before = FakeServer.waiting(signal)
            app.removeFromToday(try XCTUnwrap(app.day?.items.first { $0.key == String(key) }))
            await FakeServer.until("\(key) is sent") { FakeServer.waiting(signal) == before + 1 }
        }
    }

    private func fail(_ key: Character, of out: inout String, in app: AppModel) async throws {
        let n = try XCTUnwrap(out.firstIndex(of: key))
        FakeServer.release(signal, nth: out.distance(from: out.startIndex, to: n))
        out.remove(at: n)
        await FakeServer.until("\(key) fails") { app.removed?.item.key == String(key) && app.removed?.failed == true }
    }

    private func refresh(_ app: AppModel, to data: Data) async {
        FakeServer.reply(FakeServer.day, .init(body: String(decoding: data, as: UTF8.self)))
        await app.loadDay()
        FakeServer.reply(FakeServer.day, .init(status: 503))
    }

    func testClassesWhoseRemovalsFailComeBackInTheirOrder() async throws {
        for removed in ["ab", "ba", "bc", "cb", "ac", "abc", "acb", "bac", "bca", "cab", "cba"] {
            for failing in Set([removed, String(removed.reversed()), String(removed.sorted())]).sorted() {
                let app = today("abcd")
                try await remove(removed, from: app)
                var out = removed
                for key in failing {
                    try await fail(key, of: &out, in: app)
                    XCTAssertEqual(shown(app), "abcd".filter { !out.contains($0) }, "removed \(removed), failing \(failing)")
                }
            }
        }
    }

    func testTheyComeBackInOrderWithNoConnection() async throws {
        let app = today("abcd")
        FakeServer.fail(signal, .notConnectedToInternet)
        try await remove("ab", from: app)
        var out = "ab"
        try await fail("a", of: &out, in: app)
        try await fail("b", of: &out, in: app)
        XCTAssertEqual(shown(app), "abcd")
    }

    func testTheyComeBackInOrderAfterAListThatDroppedAClass() async throws {
        let app = today("abcd")
        try await remove("cd", from: app)
        await refresh(app, to: list("a"))
        XCTAssertEqual(shown(app), "a")
        var out = "cd"
        try await fail("d", of: &out, in: app)
        XCTAssertEqual(shown(app), "ad")
        try await fail("c", of: &out, in: app)
        XCTAssertEqual(shown(app), "acd")
    }

    func testAClassComesBackAfterOneThatCameInANewerList() async throws {
        let app = today("bcd")
        try await remove("bc", from: app)
        await refresh(app, to: list("ad"))
        var out = "bc"
        try await fail("c", of: &out, in: app)
        try await fail("b", of: &out, in: app)
        XCTAssertEqual(shown(app), "abcd")
    }

    func testYesterdaysClassIsNotPutIntoTodaysList() async throws {
        let app = today("abc")
        try await remove("ab", from: app)
        await refresh(app, to: list("cd", dayAfter: 1))
        XCTAssertEqual(shown(app), "cd")
        FakeServer.forget()
        FakeServer.release(signal)
        await FakeServer.until("both have failed") { FakeServer.asked(FakeServer.day).count == 2 }
        await FakeServer.quiet()
        XCTAssertEqual(shown(app), "cd")
        XCTAssertNil(app.removed, "nor said to have failed, in a list it is not in")
    }

    func testTheCardsUndoIsHiddenUntilTheUndoIsAnswered() async throws {
        for taken in [true, false] {
            let app = today("abc")
            try await remove("b", from: app)
            app.undoRemove()
            XCTAssertEqual(app.undoing, ["b"], "from the tap")
            await FakeServer.until("the undo is sent") { FakeServer.waiting(signal) == 2 }
            XCTAssertEqual(app.undoing, ["b"], "while the server is asked")
            if taken { FakeServer.reply(signal, .init(body: #"{"label":"D2","mode":"trip","places":[]}"#)) }
            FakeServer.release(signal, nth: 1)
            await FakeServer.until("answered") { app.undoing.isEmpty }
            XCTAssertEqual(app.error == nil, taken)
        }
    }

    func testAnOlderUndosReplyDoesNotShowTheCardsUndo() async throws {
        let app = today("abc")
        try await remove("b", from: app)
        app.undoRemove()
        await FakeServer.until("the undo is sent") { FakeServer.waiting(signal) == 2 }
        try await remove("b", from: app)
        app.undoRemove()
        await FakeServer.until("the second undo is sent") { FakeServer.waiting(signal) == 4 }
        FakeServer.release(signal, nth: 1)
        await FakeServer.quiet()
        XCTAssertEqual(app.undoing, ["b"])
        app.clearLocal()
        XCTAssertEqual(app.undoing, [])
    }

    func testAClassRemovedAgainGetsANoteOfItsOwn() async throws {
        let app = today("abc")
        try await remove("b", from: app)
        let first = try XCTUnwrap(app.removed)
        var out = "b"
        try await fail("b", of: &out, in: app)
        let failed = try XCTUnwrap(app.removed)
        try await remove("b", from: app)
        let again = try XCTUnwrap(app.removed)
        XCTAssertEqual(Set([first.id, failed.id, again.id]).count, 3)
        app.dismissRemoved(first)
        app.dismissRemoved(failed)
        XCTAssertEqual(app.removed?.id, again.id, "it outlasts the ones before")
        app.dismissRemoved(again)
        XCTAssertNil(app.removed)
    }

    func testTheNextAccountGetsNoneOfThem() async throws {
        let app = today("abc")
        try await remove("ab", from: app)
        app.clearLocal()
        FakeServer.release(signal)
        await FakeServer.quiet()
        XCTAssertNil(app.day)
        XCTAssertNil(app.removed)
    }
}
