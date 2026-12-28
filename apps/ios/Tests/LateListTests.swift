import XCTest

@testable import Terminus

private let signal = "POST /api/me/signal"
private let (morning, gapHome, afternoon, home) = ("4:600:UTOWN", "gap-home:UTOWN", "4:840:COM3", "home:900")
private let whole = [morning, gapHome, afternoon, home]

@MainActor final class LateListTests: XCTestCase {
    private static var made = 0
    private static var token: String { "\(made)-first" }
    private static var secondToken: String { "\(made)-second" }
    private let real = Locator.shared
    private var opened: [AppModel] = []

    override func setUp() async throws {
        AppModel.shared.clearLocal()
        Locator.shared = Locator(manager: FakeManager())
    }

    override func tearDown() async throws {
        for app in opened { app.clearLocal() }
        opened = []
        for line in [signal, FakeServer.day] { FakeServer.release(line) }
        await FakeServer.signOut()
        Locator.shared = real
        ServerClock.assume(skew: 0)
    }

    private func answer(_ name: String) throws -> Data { try Data(contentsOf: fixtures.appendingPathComponent("answers/\(name).json")) }

    private func list(without gone: [String] = [], date: String? = nil, retitled: String? = nil) throws -> Data {
        var day = try XCTUnwrap(JSONSerialization.jsonObject(with: answer("day")) as? [String: Any])
        var items = try XCTUnwrap(day["items"] as? [[String: Any]]).filter { !gone.contains($0["key"] as! String) }
        if let retitled { for i in items.indices where items[i]["key"] as? String == retitled { items[i]["title"] = "Newer" } }
        day["items"] = items
        if let date { day["date"] = date }
        return try JSONSerialization.data(withJSONObject: day)
    }

    private func reply(_ data: Data) -> FakeServer.Reply { .init(body: String(decoding: data, as: UTF8.self)) }

    private func today(kept: Bool = true) async throws -> AppModel {
        for old in opened + [AppModel.shared] { old.clearLocal() }
        for line in [signal, FakeServer.day] { FakeServer.release(line) }
        await FakeServer.quiet(for: 0.1)
        FakeServer.start(FakeServer.account)
        Self.made += 1
        FakeServer.holdOnly(tokensStarting: "\(Self.made)-")
        TokenStore.save(Self.token)
        ServerClock.assume(skew: parseISODate("2026-08-27T01:00:00Z")!.timeIntervalSinceNow)
        KeptClock.keep()
        Shared.lastDay = nil
        if kept { Shared.lastDay = try list() }
        for line in [signal, FakeServer.day] { FakeServer.hold(line) }
        FakeServer.reply(signal, reply(try answer("class-walk")))
        FakeServer.reply(FakeServer.day, reply(try list()))
        let app = open()
        await assertShown(app, kept ? whole : nil)
        return app
    }

    private func open() -> AppModel {
        let app = AppModel()
        opened.append(app)
        return app
    }

    private func shown(_ app: AppModel) -> [String]? { app.day?.items.map(\.key) }

    private func settled(_ done: () -> Bool) async {
        for _ in 0..<500 where !done() { try? await Task.sleep(for: .milliseconds(10)) }
    }

    private func assertShown(_ app: AppModel, _ rows: [String]?, _ why: String = "", line: UInt = #line) async {
        await settled { shown(app) == rows }
        XCTAssertEqual(shown(app), rows, why, line: line)
    }

    private func assertWidget(_ label: String?, _ why: String = "", line: UInt = #line) async {
        await settled { WidgetStore.plan()?.0.label == label }
        XCTAssertEqual(WidgetStore.plan()?.0.label, label, why, line: line)
    }

    private func out(_ line: String, _ n: Int) async { await FakeServer.until("\(n) of \(line) out") { FakeServer.waiting(line) == n } }

    private func askForAList(_ app: AppModel) async {
        let before = FakeServer.waiting(FakeServer.day)
        Task { await app.loadDay() }
        await out(FakeServer.day, before + 1)
    }

    private func remove(_ key: String, from app: AppModel) async throws {
        let before = FakeServer.waiting(signal)
        app.removeFromToday(try XCTUnwrap(app.day?.items.first { $0.key == key }))
        await out(signal, before + 1)
    }

    private func release(_ line: String, _ n: Int, say reply: FakeServer.Reply) async {
        FakeServer.reply(line, reply)
        FakeServer.release(line, nth: n)
        await FakeServer.quiet(turns: 6)
    }

    func testAListAskedForBeforeARemovalDoesNotBringTheClassBack() async throws {
        for takenFirst in [true, false] {
            let app = try await today()
            await askForAList(app)
            try await remove(afternoon, from: app)
            if takenFirst {
                await release(signal, 0, say: reply(try answer("class-walk")))
                await out(FakeServer.day, 2)
            }
            await release(FakeServer.day, 0, say: reply(try list()))
            await assertShown(app, [morning, gapHome, home], "taken first: \(takenFirst)")
            if !takenFirst {
                await release(signal, 0, say: reply(try answer("class-walk")))
                await out(FakeServer.day, 1)
            }
            await release(FakeServer.day, 0, say: .init(status: 503))
            await assertShown(app, [morning, gapHome, home], "the next list failed, taken first: \(takenFirst)")
            XCTAssertEqual(app.removed?.item.key, afternoon)
            XCTAssertEqual(app.removed?.failed, false)
        }
    }

    func testAListAskedForAfterTheRemovalOrTheUndoIsShownWhole() async throws {
        let app = try await today()
        try await remove(afternoon, from: app)
        await release(signal, 0, say: reply(try answer("class-walk")))
        await out(FakeServer.day, 1)
        await release(FakeServer.day, 0, say: reply(try list(without: [afternoon])))
        await assertShown(app, [morning, gapHome, home])
        app.undoRemove()
        await out(signal, 1)
        await release(signal, 0, say: reply(try answer("class-bus")))
        await out(FakeServer.day, 1)
        await release(FakeServer.day, 0, say: reply(try list()))
        await assertShown(app, whole)
        try await remove(afternoon, from: app)
        await release(signal, 0, say: reply(try answer("class-walk")))
        await out(FakeServer.day, 1)
        await release(FakeServer.day, 0, say: reply(try list()))
        await assertShown(app, whole, "put back on another device since")
    }

    func testRemovedUndoneAndRemovedAgainStaysOutWhicheverReplyIsLast() async throws {
        for order in [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]] {
            for firstFails in [false, true] {
                let app = try await today()
                try await remove(afternoon, from: app)
                app.undoRemove()
                await out(signal, 2)
                await askForAList(app)
                await release(FakeServer.day, 0, say: reply(try list()))
                await assertShown(app, whole)
                try await remove(afternoon, from: app)
                await askForAList(app)
                let says: [FakeServer.Reply] = [
                    firstFails ? .init(status: 500) : reply(try answer("home")), reply(try answer("class-bus")),
                    reply(try answer("class-walk")),
                ]
                var waiting = [0, 1, 2]
                for n in order {
                    await release(signal, waiting.firstIndex(of: n)!, say: says[n])
                    waiting.removeAll { $0 == n }
                    await out(FakeServer.day, 2)
                    await release(FakeServer.day, 1, say: waiting.contains(2) ? reply(try list()) : .init(status: 503))
                    let what = "\(order), first fails: \(firstFails), after \(n)"
                    await assertShown(app, [morning, gapHome, home], what)
                    XCTAssertEqual(app.removed?.item.key, afternoon, what)
                    XCTAssertEqual(app.removed?.failed, false, what)
                }
                XCTAssertEqual(app.plan?.label, "Walk · 3 min", "\(order): the newest removal's card")
                await release(FakeServer.day, 0, say: reply(try list()))
                await assertShown(app, [morning, gapHome, home], "\(order): an older list came last")
            }
        }
    }

    func testTheNewestRemovalFailingBringsTheClassBack() async throws {
        for firstIsLast in [true, false] {
            let app = try await today()
            try await remove(morning, from: app)
            app.undoRemove()
            await out(signal, 2)
            await askForAList(app)
            await release(FakeServer.day, 0, say: reply(try list()))
            try await remove(morning, from: app)
            if !firstIsLast { await release(signal, 0, say: reply(try answer("home"))) }
            await release(signal, FakeServer.waiting(signal) - 1, say: .init(status: 500))
            await assertShown(app, whole)
            XCTAssertEqual(app.removed?.failed, true)
            if firstIsLast { await release(signal, 0, say: reply(try answer("home"))) }
            await assertShown(app, whole)
            XCTAssertEqual(app.removed?.failed, true)
        }
    }

    func testARemovalThatFailsAfterItsUndoSaysNothing() async throws {
        let app = try await today()
        try await remove(afternoon, from: app)
        app.undoRemove()
        await out(signal, 2)
        await release(signal, 0, say: .init(status: 500))
        await assertShown(app, whole)
        XCTAssertNil(app.removed)
    }

    func testFailedRemovalsComeBackInPlaceAsTheNewestListHasThem() async throws {
        for (first, second) in [(morning, afternoon), (afternoon, morning)] {
            for firstFailsFirst in [true, false] {
                let app = try await today()
                await askForAList(app)
                try await remove(first, from: app)
                try await remove(second, from: app)
                await release(FakeServer.day, 0, say: reply(try list(retitled: afternoon)))
                await assertShown(app, [gapHome, home])
                await release(signal, firstFailsFirst ? 0 : 1, say: .init(status: 500))
                let back = firstFailsFirst ? first : second
                await assertShown(app, whole.filter { [gapHome, home, back].contains($0) })
                XCTAssertEqual(app.removed?.item.key, back)
                XCTAssertEqual(app.removed?.failed, true)
                await release(signal, 0, say: .init(status: 500))
                await assertShown(app, whole)
                XCTAssertEqual(app.day?.items[2].title, "Newer")
            }
        }
    }

    func testTomorrowsTripOfTheSameNameIsNotLeftOut() async throws {
        let app = try await today()
        try await remove(home, from: app)
        await askForAList(app)
        await release(FakeServer.day, 0, say: reply(try list(date: "2026-08-28")))
        await assertShown(app, whole)
        await release(signal, 0, say: reply(try answer("class-walk")))
        await assertShown(app, whole)
    }

    func testTheNextAccountsListIsWhole() async throws {
        let app = try await today()
        try await remove(afternoon, from: app)
        app.signedIn(token: Self.secondToken, anonymous: false, email: "b@u.nus.edu")
        await askForAList(app)
        await release(FakeServer.day, FakeServer.waiting(FakeServer.day) - 1, say: reply(try list()))
        await assertShown(app, whole)
        await release(signal, 0, say: reply(try answer("class-walk")))
        await assertShown(app, whole)
        XCTAssertNil(app.removed)
    }

    func testNotGoingPressedOnTheCardBeforeTheListIsThere() async throws {
        for listFirst in [true, false] {
            let app = try await today(kept: false)
            await askForAList(app)
            app.signal(CardAction(id: "skipped", label: "Not going", trip: afternoon))
            await out(signal, 1)
            if listFirst { await release(FakeServer.day, 0, say: reply(try list())) }
            await release(signal, 0, say: reply(try answer("class-walk")))
            if !listFirst { await release(FakeServer.day, 0, say: reply(try list())) }
            await assertShown(app, [morning, gapHome, home], "list first: \(listFirst)")
            await out(FakeServer.day, 1)
            await release(FakeServer.day, 0, say: .init(status: 503))
            await assertShown(app, [morning, gapHome, home], "list first: \(listFirst)")
        }
    }

    private func assertKept(_ rows: [String], _ why: String, line: UInt = #line) async {
        await settled { WidgetStore.day()?.items.map(\.key) == rows }
        assertKeptNow(rows, why, line: line)
    }

    private func assertKeptNow(_ rows: [String], _ why: String, line: UInt = #line) {
        XCTAssertEqual(WidgetStore.day()?.items.map(\.key), rows, "the widget: \(why)", line: line)
        XCTAssertEqual(shown(AppModel()), rows, "opened again: \(why)", line: line)
    }

    private func askInTheBackground() async -> Task<Bool, Never> {
        Shared.defaults.removeObject(forKey: "widget.dayAt")
        let before = FakeServer.waiting(FakeServer.day)
        let refresh = Task { await TripSync.refresh(force: true) }
        await out(FakeServer.day, before + 1)
        return refresh
    }

    func testARemovedClassStaysOutOfTheKeptListWhenTheNextListFails() async throws {
        let app = try await today()
        let at = ServerClock.now.addingTimeInterval(-300)
        Shared.lastDayAt = at
        try await remove(afternoon, from: app)
        await assertKept(whole, "the server may never hear of it")
        await release(signal, 0, say: reply(try answer("class-walk")))
        await assertKept([morning, gapHome, home], "closed before the next list")
        await out(FakeServer.day, 1)
        await release(FakeServer.day, 0, say: .init(status: 503))
        await assertKept([morning, gapHome, home], "the next list failed")
        XCTAssertEqual(try XCTUnwrap(Shared.lastDayAt).timeIntervalSince(at), 0, accuracy: 0.01, "as old as it was")
        app.undoRemove()
        await assertKept(whole, "put back")
    }

    func testARemovalThatFailsLeavesTheKeptListWhole() async throws {
        let app = try await today()
        try await remove(afternoon, from: app)
        await release(signal, 0, say: .init(status: 500))
        await assertKept(whole, "it failed")
        try await remove(afternoon, from: app)
        app.undoRemove()
        await out(signal, 2)
        await release(signal, 0, say: reply(try answer("class-walk")))
        await assertKept(whole, "put back before the server answered")
    }

    func testALateListIsKeptWithoutTheClass() async throws {
        for takenFirst in [true, false] {
            let app = try await today()
            await askForAList(app)
            try await remove(afternoon, from: app)
            if takenFirst { await release(signal, 0, say: reply(try answer("class-walk"))) }
            await release(FakeServer.day, 0, say: reply(try list(retitled: morning)))
            if !takenFirst { await release(signal, 0, say: reply(try answer("class-walk"))) }
            await assertKept([morning, gapHome, home], "taken first: \(takenFirst)")
            XCTAssertEqual(WidgetStore.day()?.items.first?.title, "Newer", "it is the late list that is kept")
            await out(FakeServer.day, 1)
            await release(FakeServer.day, 0, say: reply(try list()))
            await assertKept(whole, "a list asked for since has the class again")
        }
    }

    func testABackgroundListAskedForBeforeARemovalIsKeptWithoutTheClass() async throws {
        for takenFirst in [true, false] {
            let app = try await today()
            let refresh = await askInTheBackground()
            try await remove(afternoon, from: app)
            if takenFirst {
                await release(signal, 0, say: reply(try answer("class-walk")))
                await out(FakeServer.day, 2)
            }
            await release(FakeServer.day, 0, say: reply(try list(retitled: morning)))
            _ = await refresh.value
            XCTAssertEqual(WidgetStore.day()?.items.first?.title, "Newer")
            if !takenFirst { await release(signal, 0, say: reply(try answer("class-walk"))) }
            await assertKept([morning, gapHome, home], "taken first: \(takenFirst)")
        }
    }

    func testABackgroundListDoesNotReplaceOneAskedForAfterIt() async throws {
        let app = try await today()
        let refresh = await askInTheBackground()
        try await remove(afternoon, from: app)
        await release(signal, 0, say: reply(try answer("class-walk")))
        await out(FakeServer.day, 2)
        await release(FakeServer.day, 1, say: reply(try list(without: [afternoon], retitled: morning)))
        await release(FakeServer.day, 0, say: reply(try list()))
        _ = await refresh.value
        await assertKept([morning, gapHome, home], "the older one came last")
        XCTAssertEqual(WidgetStore.day()?.items.first?.title, "Newer")
    }

    func testAListOnScreenDoesNotReplaceANewerBackgroundOne() async throws {
        let app = try await today()
        await askForAList(app)
        try await remove(afternoon, from: app)
        await release(signal, 0, say: reply(try answer("class-walk")))
        await out(FakeServer.day, 2)
        let refresh = await askInTheBackground()
        await release(FakeServer.day, 2, say: reply(try list(without: [afternoon], retitled: morning)))
        _ = await refresh.value
        await release(FakeServer.day, 0, say: reply(try list()))
        await assertShown(app, [morning, gapHome, home])
        await assertKept([morning, gapHome, home], "the older one came last")
        XCTAssertEqual(WidgetStore.day()?.items.first?.title, "Newer")
    }

    func testAKeptListOfAnotherDayOrAccountIsWhole() async throws {
        let app = try await today()
        await askForAList(app)
        try await remove(home, from: app)
        await release(signal, 0, say: reply(try answer("class-walk")))
        await release(FakeServer.day, 0, say: reply(try list(date: "2026-08-28")))
        XCTAssertEqual(WidgetStore.day()?.items.map(\.key), whole, "tomorrow's trip home")
        let other = try await today()
        try await remove(afternoon, from: other)
        await release(signal, 0, say: reply(try answer("class-walk")))
        other.signedIn(token: Self.secondToken, anonymous: false, email: "b@u.nus.edu")
        KeptClock.keep()
        Shared.lastDay = try list()
        await assertKept(whole, "the next account's")
    }

    func testNotGoingOnTheCardOrAnAlertIsLeftOutOfTheKeptList() async throws {
        let app = try await today(kept: false)
        Shared.lastDay = try list()
        app.signal(CardAction(id: "skipped", label: "Not going", trip: afternoon))
        await out(signal, 1)
        await release(signal, 0, say: reply(try answer("class-walk")))
        await assertKept([morning, gapHome, home], "on the card")

        _ = try await today()
        let shared = AppModel.shared
        shared.signedIn(token: Self.token, anonymous: true)
        await askForAList(shared)
        await release(FakeServer.day, FakeServer.waiting(FakeServer.day) - 1, say: reply(try list()))
        await assertShown(shared, whole)
        await askForAList(shared)
        let skip = Task { await TripSync.skip(trip: afternoon, shownAt: Date()) }
        await out(signal, 1)
        await release(signal, 0, say: reply(try answer("class-walk")))
        await skip.value
        await assertKept([morning, gapHome, home], "on an alert")
        await assertShown(shared, [morning, gapHome, home])
        await release(FakeServer.day, FakeServer.waiting(FakeServer.day) - 1, say: reply(try list()))
        await assertKept([morning, gapHome, home], "a list asked for before the alert was pressed")
        await assertShown(shared, [morning, gapHome, home])
    }

    func testTheWidgetsAreDrawnAgainWhenTheirClassesChange() async throws {
        let real = KeptDay.redrawWidgets
        defer { KeptDay.redrawWidgets = real }
        let app = try await today()
        var drawn: [[String]?] = []
        KeptDay.redrawWidgets = { drawn.append(WidgetStore.day()?.items.map(\.key)) }
        try await remove(afternoon, from: app)
        XCTAssertEqual(drawn, [])
        await release(signal, 0, say: reply(try answer("class-walk")))
        XCTAssertEqual(drawn, [[morning, gapHome, home]])
        await out(FakeServer.day, 1)
        await release(FakeServer.day, 0, say: reply(try list(without: [afternoon])))
        XCTAssertEqual(drawn.count, 1, "nothing they show changed")
        app.undoRemove()
        await out(signal, 1)
        await release(signal, 0, say: reply(try answer("class-bus")))
        await out(FakeServer.day, 1)
        await release(FakeServer.day, 0, say: reply(try list()))
        XCTAssertEqual(drawn, [[morning, gapHome, home], whole])
    }

    private func restarted() -> AppModel {
        KeptDay.asked = .init(last: KeptDay.asked.last)
        FakeServer.release(FakeServer.day)
        FakeServer.hold(FakeServer.day)
        return open()
    }

    func testARemovedClassStaysOutWhicheverWritersListLandsLast() async throws {
        for order in [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]] {
            let app = try await today()
            await askForAList(app)
            let refresh = await askInTheBackground()
            try await remove(afternoon, from: app)
            await release(signal, 0, say: reply(try answer("class-walk")))
            await out(FakeServer.day, 3)
            let says = [try list(), try list(), try list(without: [afternoon], retitled: morning)]
            var waiting = [0, 1, 2]
            for n in order {
                await release(FakeServer.day, waiting.firstIndex(of: n)!, say: reply(says[n]))
                waiting.removeAll { $0 == n }
                await assertKept([morning, gapHome, home], "\(order), after \(n)")
                XCTAssertEqual(WidgetStore.day()?.items.first?.title == "Newer", !waiting.contains(2), "\(order), after \(n)")
            }
            _ = await refresh.value
        }
    }

    func testARestartBetweenTwoRemovalsBringsNeitherBack() async throws {
        for undone in [false, true] {
            let first = try await today()
            try await remove(afternoon, from: first)
            await release(signal, 0, say: reply(try answer("class-walk")))
            await out(FakeServer.day, 1)
            await release(FakeServer.day, 0, say: .init(status: 503))
            FakeServer.reply(FakeServer.day, .init(status: 503))

            let second = restarted()
            await assertShown(second, [morning, gapHome, home])
            try await remove(morning, from: second)
            await assertKept([morning, gapHome, home], "the second is on its way")
            await release(signal, 0, say: reply(try answer("class-walk")))
            await assertKept([gapHome, home], "both are out")
            if undone {
                second.undoRemove()
                await out(signal, 1)
                await assertKept([morning, gapHome, home], "only the second is put back")
                await release(signal, 0, say: reply(try answer("class-walk")))
            }
            await out(FakeServer.day, undone ? 2 : 1)

            let third = restarted()
            await assertShown(third, undone ? [morning, gapHome, home] : [gapHome, home])
            await askForAList(third)
            await release(FakeServer.day, 0, say: reply(try list(without: [afternoon])))
            await assertKept([morning, gapHome, home], "the first list asked for since is kept as it is")
        }
    }

    private let away = CardAction(id: "away", label: "Not on campus today", trip: morning)
    private let back = CardAction(id: "back", label: "Back on campus", trip: "day")

    private func press(_ action: CardAction, on app: AppModel) async {
        let before = FakeServer.waiting(signal)
        app.signal(action)
        await out(signal, before + 1)
    }

    private func newest(_ line: String) -> Int { FakeServer.waiting(line) - 1 }

    private func skipTheDay(_ app: AppModel) async throws {
        await press(away, on: app)
        let lists = FakeServer.waiting(FakeServer.day)
        await release(signal, newest(signal), say: reply(try answer("away")))
        await out(FakeServer.day, lists + 1)
    }

    func testASkippedDayIsEmptyBeforeTheNextList() async throws {
        let app = try await today()
        await press(away, on: app)
        await assertShown(app, whole, "the server may never hear of it")
        await assertKept(whole, "the server may never hear of it")
        await release(signal, 0, say: reply(try answer("away")))
        await out(FakeServer.day, 1)
        await assertShown(app, [])
        await assertKept([], "closed before the next list")
        await release(FakeServer.day, 0, say: .init(status: 503))
        await assertShown(app, [], "the next list failed")
        await assertKept([], "the next list failed")
        XCTAssertEqual(shown(restarted()), [], "started again")
        await askForAList(app)
        await release(FakeServer.day, newest(FakeServer.day), say: reply(try list()))
        await assertShown(app, whole, "back on campus on another device since")
        await assertKept(whole, "back on campus on another device since")
    }

    func testASkipThatFailsLeavesTheList() async throws {
        let app = try await today()
        await press(away, on: app)
        await release(signal, 0, say: .init(status: 500))
        await assertShown(app, whole)
        await assertKept(whole, "it failed")
    }

    func testASkippedDayLeavesWhatIsOver() async throws {
        let app = try await today()
        var day = try XCTUnwrap(JSONSerialization.jsonObject(with: list()) as? [String: Any])
        var items = try XCTUnwrap(day["items"] as? [[String: Any]])
        (items[0]["status"], items[0]["removable"]) = ("done", false)
        day["items"] = items
        await askForAList(app)
        await release(FakeServer.day, 0, say: reply(try JSONSerialization.data(withJSONObject: day)))
        try await skipTheDay(app)
        await assertShown(app, [morning])
        await assertKept([morning], "it is over")
    }

    func testAListAskedForBeforeASkipBringsNothingBack() async throws {
        for order in [[0, 1], [1, 0]] {
            for skipFirst in [true, false] {
                let app = try await today()
                await askForAList(app)
                let refresh = await askInTheBackground()
                if skipFirst { try await skipTheDay(app) } else { await press(away, on: app) }
                var waiting = [0, 1]
                for n in order {
                    await release(FakeServer.day, waiting.firstIndex(of: n)!, say: reply(try list(retitled: morning)))
                    waiting.removeAll { $0 == n }
                    guard skipFirst else { continue }
                    await assertShown(app, [], "\(order), after \(n)")
                    await assertKept([], "\(order), after \(n)")
                }
                _ = await refresh.value
                if !skipFirst {
                    await release(signal, 0, say: reply(try answer("away")))
                    await out(FakeServer.day, 1)
                }
                await assertShown(app, [], "\(order), skip first: \(skipFirst)")
                await assertKept([], "\(order), skip first: \(skipFirst)")
                await release(FakeServer.day, 0, say: .init(status: 503))
                await assertShown(app, [], "\(order), skip first: \(skipFirst), the next list failed")
            }
        }
    }

    func testASkipBeforeTheListIsThere() async throws {
        let app = try await today(kept: false)
        await askForAList(app)
        try await skipTheDay(app)
        await release(FakeServer.day, 0, say: reply(try list()))
        await assertShown(app, [])
        await assertKept([], "the list came last")
    }

    func testBackOnCampusBringsTheDayBack() async throws {
        for startedAgain in [false, true] {
            for listed in [false, true] {
                var app = try await today()
                if listed {
                    await askForAList(app)
                    await release(FakeServer.day, 0, say: reply(try list(retitled: gapHome)))
                }
                try await remove(afternoon, from: app)
                await release(signal, 0, say: reply(try answer("class-walk")))
                await out(FakeServer.day, 1)
                await release(FakeServer.day, 0, say: .init(status: 503))
                try await skipTheDay(app)
                await release(FakeServer.day, 0, say: .init(status: 503))
                if startedAgain { app = restarted() }
                await assertShown(app, [])
                let what = "started again: \(startedAgain), listed: \(listed)"
                await press(back, on: app)
                await release(signal, 0, say: .init(status: 500))
                await assertShown(app, [], "it failed, \(what)")
                await assertKept([], "it failed, \(what)")
                await press(back, on: app)
                await release(signal, 0, say: reply(try answer("class-walk")))
                await out(FakeServer.day, 1)
                await release(FakeServer.day, 0, say: .init(status: 503))
                await assertShown(app, [morning, gapHome, home], what)
                if listed { XCTAssertEqual(app.day?.items[1].title, "Newer", what) }
                await assertKept([morning, gapHome, home], what)
            }
        }
    }

    func testASkipIsForItsOwnDay() async throws {
        let app = try await today()
        await askForAList(app)
        await press(away, on: app)
        await release(FakeServer.day, 0, say: reply(try list(date: "2026-08-28")))
        await release(signal, 0, say: reply(try answer("away")))
        await assertShown(app, whole, "tomorrow's")
        XCTAssertEqual(WidgetStore.day()?.items.map(\.key), whole, "tomorrow's")
    }

    func testTheNextAccountsDayIsNotSkipped() async throws {
        let app = try await today()
        try await skipTheDay(app)
        app.signedIn(token: Self.secondToken, anonymous: false, email: "b@u.nus.edu")
        KeptClock.keep()
        await askForAList(app)
        await release(FakeServer.day, newest(FakeServer.day), say: reply(try list()))
        await assertShown(app, whole)
        await assertKept(whole, "the next account's")
    }

    func testTheLastAccountsSkipThatComesLateSkipsNothing() async throws {
        let other = try await today()
        await press(away, on: other)
        other.signedIn(token: Self.secondToken, anonymous: false, email: "b@u.nus.edu")
        KeptClock.keep()
        await askForAList(other)
        await release(FakeServer.day, newest(FakeServer.day), say: reply(try list()))
        await release(signal, 0, say: reply(try answer("away")))
        await assertShown(other, whole, "the last account's answer came late")
        await assertKept(whole, "the last account's answer came late")
    }

    func testARemovalThatFailsAfterASkipBringsNothingBack() async throws {
        for newer in [nil, false, true] as [Bool?] {
            let app = try await today()
            try await remove(afternoon, from: app)
            try await skipTheDay(app)
            if let newer { await release(FakeServer.day, 0, say: reply(try list(without: newer ? [] : whole))) }
            await release(signal, 0, say: .init(status: 500))
            let rows = newer == true ? whole : []
            await assertShown(app, rows, "newer list: \(String(describing: newer))")
            XCTAssertEqual(app.removed?.failed, newer == true ? true : nil, "newer list: \(String(describing: newer))")
            await assertKept(rows, "newer list: \(String(describing: newer))")
        }
    }

    func testAClassPutBackAfterASkipIsAloneInTheDay() async throws {
        for undoneFirst in [false, true] {
            let app = try await today()
            await askForAList(app)
            try await remove(afternoon, from: app)
            await release(signal, 0, say: reply(try answer("class-walk")))
            await out(FakeServer.day, 2)
            await press(away, on: app)
            if undoneFirst {
                app.undoRemove()
                await out(signal, 2)
                await release(signal, 0, say: reply(try answer("away")))
            } else {
                await release(signal, 0, say: reply(try answer("away")))
                app.undoRemove()
                await out(signal, 1)
            }
            await release(FakeServer.day, 0, say: reply(try list()))
            await assertShown(app, [afternoon], "undone first: \(undoneFirst)")
            await assertKept([afternoon], "undone first: \(undoneFirst)")
        }
    }

    func testAnUndoBeforeASkipBringsNothingBack() async throws {
        let app = try await today()
        await askForAList(app)
        try await remove(afternoon, from: app)
        app.undoRemove()
        await out(signal, 2)
        try await skipTheDay(app)
        await release(FakeServer.day, 0, say: reply(try list()))
        await assertShown(app, [])
        await assertKept([], "the skip was pressed last")
        await release(signal, 0, say: .init(status: 500))
        await assertShown(app, [])
        XCTAssertNil(app.removed)
    }

    private func undo(on app: AppModel) async {
        let before = FakeServer.waiting(signal)
        app.undoRemove()
        await out(signal, before + 1)
    }

    func testAnUndoThatFailsLeavesTheClassOut() async throws {
        for takenFirst in [true, false] {
            let app = try await today()
            await askForAList(app)
            try await remove(afternoon, from: app)
            if takenFirst { await release(signal, 0, say: reply(try answer("class-walk"))) }
            await undo(on: app)
            await release(FakeServer.day, 0, say: reply(try list(retitled: morning)))
            await assertShown(app, whole, "taken first: \(takenFirst)")
            await assertKept(whole, "taken first: \(takenFirst)")
            if !takenFirst { await release(signal, 0, say: reply(try answer("class-walk"))) }
            await assertShown(app, whole, "taken first: \(takenFirst)")
            let lists = FakeServer.waiting(FakeServer.day)
            await release(signal, 0, say: .init(status: 500))
            await out(FakeServer.day, lists + 1)
            await assertShown(app, [morning, gapHome, home], "taken first: \(takenFirst)")
            XCTAssertEqual(app.error, L("Couldn't put it back. Try again."))
            await assertKept([morning, gapHome, home], "taken first: \(takenFirst)")
            await release(FakeServer.day, newest(FakeServer.day), say: .init(status: 503))
            await assertShown(app, [morning, gapHome, home], "the next list failed, taken first: \(takenFirst)")
            XCTAssertEqual(shown(restarted()), [morning, gapHome, home], "started again, taken first: \(takenFirst)")
            await askForAList(app)
            await release(FakeServer.day, newest(FakeServer.day), say: reply(try list()))
            await assertShown(app, whole, "a list asked for since, taken first: \(takenFirst)")
            await assertKept(whole, "a list asked for since, taken first: \(takenFirst)")
        }
    }

    func testAnUndoThatFailsBeforeItsRemovalIsAnswered() async throws {
        for taken in [true, false] {
            let app = try await today()
            await askForAList(app)
            try await remove(afternoon, from: app)
            await undo(on: app)
            await release(FakeServer.day, 0, say: reply(try list()))
            await assertShown(app, whole)
            await release(signal, 1, say: .init(status: 500))
            await assertShown(app, [morning, gapHome, home], "it may still be taken")
            await assertKept(whole, "the server may never hear of it")
            await release(signal, 0, say: taken ? reply(try answer("class-walk")) : .init(status: 500))
            let rows = taken ? [morning, gapHome, home] : whole
            await assertShown(app, rows, "taken: \(taken)")
            await assertKept(rows, "taken: \(taken)")
            XCTAssertNil(app.removed, "it was put back by hand, taken: \(taken)")
        }
    }

    func testAnUndoThatFailsLeavesANewerListAsItIs() async throws {
        let app = try await today()
        try await remove(afternoon, from: app)
        await release(signal, 0, say: reply(try answer("class-walk")))
        await out(FakeServer.day, 1)
        await undo(on: app)
        await release(FakeServer.day, 0, say: reply(try list()))
        await release(signal, 0, say: .init(status: 500))
        await assertShown(app, whole, "put back on another device since")
        await assertKept(whole, "put back on another device since")
    }

    func testAnUndoThatFailsAfterItsRemovalFailedLeavesTheListWhole() async throws {
        let app = try await today()
        await askForAList(app)
        try await remove(afternoon, from: app)
        await undo(on: app)
        await release(signal, 0, say: .init(status: 500))
        await release(FakeServer.day, 0, say: reply(try list()))
        await release(signal, 0, say: .init(status: 500))
        await assertShown(app, whole)
        await assertKept(whole, "it was never taken off")
    }

    func testAnOlderUndoLeavesANewerPressAlone() async throws {
        for fails in [true, false] {
            for how in ["the list", "the card"] {
                let app = try await today()
                await askForAList(app)
                try await remove(afternoon, from: app)
                await release(signal, 0, say: reply(try answer("class-walk")))
                await out(FakeServer.day, 2)
                await undo(on: app)
                await release(FakeServer.day, 0, say: reply(try list()))
                await assertShown(app, whole)
                if how == "the list" {
                    try await remove(afternoon, from: app)
                } else {
                    app.leaveOut(afternoon, on: "2026-08-27", press: app.pressed())
                }
                await release(signal, 0, say: fails ? .init(status: 500) : reply(try answer("class-bus")))
                let what = "\(how), the undo fails: \(fails)"
                await assertShown(app, [morning, gapHome, home], what)
                if how == "the list" { await release(signal, 0, say: reply(try answer("class-walk"))) }
                await release(FakeServer.day, 0, say: .init(status: 503))
                await assertShown(app, [morning, gapHome, home], what)
                await assertKept([morning, gapHome, home], what)
            }
        }
    }

    func testAnUndoThatFailsInASkippedDayLeavesTheClassOut() async throws {
        for taken in [true, false] {
            let app = try await today()
            await askForAList(app)
            try await remove(afternoon, from: app)
            if taken { await release(signal, 0, say: reply(try answer("class-walk"))) }
            await press(away, on: app)
            await release(signal, newest(signal), say: reply(try answer("away")))
            await undo(on: app)
            await release(FakeServer.day, 0, say: reply(try list()))
            await assertKept([afternoon], "taken: \(taken)")
            await release(signal, newest(signal), say: .init(status: 500))
            await assertShown(app, [], "taken: \(taken)")
            await assertKept([], "taken: \(taken)")
        }
    }

    func testAnUndoThatFailsIsForItsOwnDay() async throws {
        let app = try await today()
        try await remove(home, from: app)
        await release(signal, 0, say: reply(try answer("class-walk")))
        await out(FakeServer.day, 1)
        await undo(on: app)
        await release(FakeServer.day, 0, say: reply(try list(date: "2026-08-28")))
        await release(signal, 0, say: .init(status: 500))
        await assertShown(app, whole, "tomorrow's trip home")
        XCTAssertEqual(WidgetStore.day()?.items.map(\.key), whole, "tomorrow's trip home")
    }

    func testTheLastAccountsUndoThatFailsLateLeavesNothingOut() async throws {
        let app = try await today()
        try await remove(afternoon, from: app)
        await release(signal, 0, say: reply(try answer("class-walk")))
        await out(FakeServer.day, 1)
        await undo(on: app)
        app.signedIn(token: Self.secondToken, anonymous: false, email: "b@u.nus.edu")
        KeptClock.keep()
        await askForAList(app)
        await release(FakeServer.day, newest(FakeServer.day), say: reply(try list()))
        await release(signal, 0, say: .init(status: 500))
        await assertShown(app, whole)
        await assertKept(whole, "the next account's")
        XCTAssertNil(app.error)
    }

    private func card(_ label: String) -> FakeServer.Reply { .init(body: #"{"label":"\#(label)","mode":"trip","places":[]}"#) }

    private func assertCard(_ label: String, on app: AppModel, _ why: String, line: UInt = #line) async {
        await settled { app.plan?.label == label }
        XCTAssertEqual(app.plan?.label, label, "on Now: \(why)", line: line)
        await assertWidget(label, "the widget: \(why)", line: line)
        XCTAssertEqual(AppModel().plan?.label, label, "opened again: \(why)", line: line)
    }

    func testTheCardOfAnEarlierPressDoesNotReplaceALaterOnes() async throws {
        let (step, once) = ("POST /api/me/step", "POST /api/me/once")
        let later = try JSONDecoder().decode(
            Step.self, from: Data(#"{"trip":"\#(gapHome)","earlierLabel":"","laterLabel":"","bestLabel":""}"#.utf8))
        for press in ["another removal", "an undo", "a skipped day", "an earlier bus", "a later leaving time"] {
            let app = try await today()
            for line in [step, once, FakeServer.next] { FakeServer.hold(line) }
            defer { for line in [step, once, FakeServer.next] { FakeServer.release(line) } }
            try await remove(morning, from: app)
            var line = signal
            switch press {
            case "another removal": try await remove(afternoon, from: app)
            case "an undo": await undo(on: app)
            case "a skipped day": await self.press(away, on: app)
            case "an earlier bus":
                line = step
                app.step(later, to: nil, dir: nil)
            default:
                line = once
                app.target = .place(key: "home")
                Task { await app.goLater(atMin: 900) }
            }
            await out(line, line == signal ? 2 : 1)
            await release(line, newest(line), say: card("LATER"))
            await assertCard("LATER", on: app, press)
            await release(signal, 0, say: card("EARLIER"))
            await assertCard("LATER", on: app, "\(press), the earlier reply came last")
        }
    }

    func testTheCardOfAnAlertAndAPressInTheAppIsTheLaterOnes() async throws {
        for alertFirst in [true, false] {
            _ = try await today()
            FakeServer.hold(FakeServer.next)
            defer { FakeServer.release(FakeServer.next) }
            let app = AppModel.shared
            app.signedIn(token: Self.token, anonymous: true)
            KeptClock.keep()
            await askForAList(app)
            await release(FakeServer.day, newest(FakeServer.day), say: reply(try list()))
            await assertShown(app, whole)
            var alert: Task<Void, Never>?
            if !alertFirst { try await remove(afternoon, from: app) }
            alert = Task { await TripSync.skip(trip: morning, shownAt: Date()) }
            await out(signal, alertFirst ? 1 : 2)
            if alertFirst { try await remove(afternoon, from: app) }
            await release(signal, 1, say: card("LATER"))
            await assertWidget("LATER", "alert first: \(alertFirst)")
            await release(signal, 0, say: card("EARLIER"))
            await alert?.value
            await assertWidget("LATER", "alert first: \(alertFirst), the earlier reply came last")
            await assertShown(app, [gapHome, home], "both are off, alert first: \(alertFirst)")
            await assertKept([gapHome, home], "both are off, alert first: \(alertFirst)")
        }
    }

    func testNotGoingIsForTheDayItWasPressedOn() async throws {
        for how in ["the card", "an alert"] {
            _ = try await today(kept: false)
            let app = AppModel.shared
            FakeServer.hold(FakeServer.next)
            defer { FakeServer.release(FakeServer.next) }
            app.signedIn(token: Self.token, anonymous: true)
            KeptClock.keep()
            await askForAList(app)
            let lists = FakeServer.waiting(FakeServer.day)
            var alert: Task<Void, Never>?
            if how == "the card" {
                app.signal(CardAction(id: "skipped", label: "Not going", trip: home))
            } else {
                alert = Task { await TripSync.skip(trip: home, shownAt: Date()) }
            }
            await out(signal, 1)
            await release(FakeServer.day, lists - 1, say: reply(try list(date: "2026-08-28")))
            await release(signal, 0, say: reply(try answer("class-walk")))
            await alert?.value
            await assertShown(app, whole, "tomorrow's trip home, on \(how)")
            XCTAssertEqual(WidgetStore.day()?.items.map(\.key), whole, "tomorrow's trip home, on \(how)")
        }
    }

    func testASkipAnsweredAfterMidnightLeavesTheNewDayAlone() async throws {
        for listFirst in [true, false] {
            let app = try await today()
            await press(away, on: app)
            ServerClock.assume(skew: parseISODate("2026-08-27T16:00:05Z")!.timeIntervalSinceNow)
            await askForAList(app)
            if listFirst { await release(FakeServer.day, 0, say: reply(try list(date: "2026-08-28"))) }
            await release(signal, 0, say: reply(try answer("away")))
            if !listFirst { await release(FakeServer.day, 0, say: reply(try list(date: "2026-08-28"))) }
            await assertShown(app, whole, "list first: \(listFirst)")
            XCTAssertEqual(WidgetStore.day()?.items.map(\.key), whole, "list first: \(listFirst)")
        }
    }

    private func openLastNight() async throws -> AppModel {
        _ = try await today(kept: false)
        let app = AppModel.shared
        ServerClock.assume(skew: parseISODate("2026-08-26T14:00:00Z")!.timeIntervalSinceNow)
        app.signedIn(token: Self.token, anonymous: true)
        KeptClock.keep()
        await askForAList(app)
        await release(FakeServer.day, newest(FakeServer.day), say: reply(try list(date: "2026-08-26")))
        await FakeServer.until("last night's list") { app.day?.date == "2026-08-26" }
        ServerClock.assume(skew: parseISODate("2026-08-27T01:00:00Z")!.timeIntervalSinceNow)
        KeptClock.keep()
        KeptDay.keep(try list(), asked: KeptDay.ask(), at: ServerClock.now)
        XCTAssertEqual(WidgetStore.day()?.items.map(\.key), whole)
        return app
    }

    func testNotGoingInTheMorningIsForTodayWithLastNightsListStillHeld() async throws {
        for how in ["an alert", "the card", "a skipped day"] {
            let app = try await openLastNight()
            var alert: Task<Void, Never>?
            switch how {
            case "an alert": alert = Task { await TripSync.skip(trip: afternoon, shownAt: Date()) }
            case "the card": app.signal(CardAction(id: "skipped", label: "Not going", trip: afternoon))
            default: app.signal(away)
            }
            await out(signal, 1)
            await release(signal, 0, say: reply(try answer("class-walk")))
            await alert?.value
            let left = how == "a skipped day" ? [] : [morning, gapHome, home]
            await FakeServer.until("\(how) is kept") { WidgetStore.day()?.items.map(\.key) == left }
        }
    }

    func testACardAskedForBeforeNotGoingDoesNotReplaceItsCard() async throws {
        for how in ["an alert", "the app"] {
            _ = try await today()
            FakeServer.hold(FakeServer.next)
            defer { FakeServer.release(FakeServer.next) }
            let app = AppModel.shared
            app.signedIn(token: Self.token, anonymous: true)
            KeptClock.keep()
            await askForAList(app)
            await release(FakeServer.day, newest(FakeServer.day), say: reply(try list()))
            await FakeServer.until("Now asks") { FakeServer.waiting(FakeServer.next) >= 1 }
            let cards = FakeServer.waiting(FakeServer.next)
            let refresh = Task { await TripSync.refresh(force: true) }
            let widget = Task { await WidgetStore.refreshPlan(force: true) }
            await out(FakeServer.next, cards + 2)
            var alert: Task<Void, Never>?
            if how == "an alert" {
                alert = Task { await TripSync.skip(trip: afternoon, shownAt: Date()) }
                await out(signal, 1)
            } else {
                try await remove(afternoon, from: app)
            }
            await release(signal, 0, say: card("AFTER"))
            await alert?.value
            for n in (0..<cards + 2).reversed() { await release(FakeServer.next, n, say: card("BEFORE")) }
            let drawn = await widget.value
            FakeServer.release(FakeServer.day)
            let refreshed = await refresh.value
            XCTAssertTrue(refreshed)
            XCTAssertEqual(drawn?.label, "AFTER", how)
            await assertWidget("AFTER", how)
            XCTAssertEqual(app.plan?.label, "AFTER", "on Now: \(how)")
        }
    }

    func testACheckThatFailsAfterAPressIsAnsweredLeavesThePressedCardLive() async throws {
        for how in ["an alert", "a removal", "a removal that fails"] {
            _ = try await today()
            FakeServer.fail(FakeServer.next, nil)
            FakeServer.reply(FakeServer.next, card("BEFORE"))
            let app = AppModel.shared
            app.signedIn(token: Self.token, anonymous: true)
            KeptClock.keep()
            await assertWidget("BEFORE")
            await askForAList(app)
            await release(FakeServer.day, newest(FakeServer.day), say: reply(try list()))
            await assertShown(app, whole)
            FakeServer.hold(FakeServer.next)
            defer {
                FakeServer.fail(FakeServer.next, nil)
                FakeServer.release(FakeServer.next)
            }
            let check = Task { await app.load(restart: true) }
            await out(FakeServer.next, 1)
            let isTaken = how != "a removal that fails"
            var alert: Task<Void, Never>?
            if how == "an alert" {
                alert = Task { await TripSync.skip(trip: afternoon, shownAt: Date()) }
                await out(signal, 1)
            } else {
                try await remove(afternoon, from: app)
            }
            await release(signal, 0, say: isTaken ? card("AFTER") : .init(status: 500))
            await alert?.value
            FakeServer.fail(FakeServer.next, .notConnectedToInternet)
            FakeServer.release(FakeServer.next, nth: 0)
            await check.value
            XCTAssertEqual(app.plan?.label, isTaken ? "AFTER" : "BEFORE", how)
            XCTAssertEqual(app.plan?.refreshFailed, !isTaken, how)
            XCTAssertEqual(app.error == nil, isTaken, how)
            XCTAssertEqual(WidgetStore.plan()?.0.label, isTaken ? "AFTER" : "BEFORE", how)
            XCTAssertEqual(WidgetStore.plan()?.0.refreshFailed, !isTaken, how)
            await assertShown(app, isTaken ? without : whole, how)
        }
    }

    func testACardAskedForAfterNotGoingReplacesItsCard() async throws {
        _ = try await today()
        FakeServer.hold(FakeServer.next)
        defer { FakeServer.release(FakeServer.next) }
        let app = AppModel.shared
        app.signedIn(token: Self.token, anonymous: true)
        await FakeServer.until("Now asks") { FakeServer.waiting(FakeServer.next) >= 1 }
        let skip = Task { await TripSync.skip(trip: afternoon, shownAt: Date()) }
        await out(signal, 1)
        await release(signal, 0, say: card("PRESS"))
        await skip.value
        let cards = FakeServer.waiting(FakeServer.next)
        let refresh = Task { await TripSync.refresh(force: true) }
        await out(FakeServer.next, cards + 1)
        await release(FakeServer.next, cards, say: card("NEWER"))
        FakeServer.release(FakeServer.day)
        _ = await refresh.value
        await assertWidget("NEWER")
    }

    func testAnUndoThatFailsAfterTheClassWasRemovedAgainSaysNothing() async throws {
        let app = try await today()
        await askForAList(app)
        try await remove(afternoon, from: app)
        await release(signal, 0, say: reply(try answer("class-walk")))
        await undo(on: app)
        await release(FakeServer.day, 0, say: reply(try list()))
        try await remove(afternoon, from: app)
        await release(signal, 1, say: reply(try answer("class-walk")))
        await release(signal, 0, say: .init(status: 500))
        await assertShown(app, [morning, gapHome, home])
        XCTAssertNil(app.error)
    }

    private func removedThenListed(kept: Bool = true) async throws -> AppModel {
        let app = try await today(kept: kept)
        if !kept {
            await askForAList(app)
            await release(FakeServer.day, 0, say: reply(try list()))
        }
        try await remove(afternoon, from: app)
        await release(signal, 0, say: reply(try answer("class-walk")))
        await out(FakeServer.day, 1)
        await release(FakeServer.day, 0, say: reply(try list(without: [afternoon])))
        await FakeServer.until("the list without it") { self.shown(app) == self.without }
        return app
    }

    private var without: [String] { whole.filter { $0 != afternoon } }

    func testAnUndoShowsTheClassAtOnceThoughTheListLostIt() async throws {
        for kept in [true, false] {
            let app = try await removedThenListed(kept: kept)
            await undo(on: app)
            XCTAssertEqual(shown(app), whole, "at once, kept: \(kept)")
            assertKeptNow(whole, "at once, kept: \(kept)")
            await release(signal, 0, say: reply(try answer("class-bus")))
            await out(FakeServer.day, 1)
            await FakeServer.until("once taken, kept: \(kept)") { self.shown(app) == whole }
            assertKeptNow(whole, "once taken, kept: \(kept)")
            await release(FakeServer.day, 0, say: reply(try list(without: [afternoon])))
            await FakeServer.until("the next list is the server's") { self.shown(app) == self.without }
            assertKeptNow(without, "the next list is the server's, kept: \(kept)")
        }
    }

    func testAnUndoShowsTheClassAtOnceThoughNoListCame() async throws {
        let app = try await today()
        try await remove(afternoon, from: app)
        await undo(on: app)
        XCTAssertEqual(shown(app), whole)
        assertKeptNow(whole, "undone before the removal was taken")
    }

    func testAnUndoThatFailsTakesTheClassTheListLostOutAgain() async throws {
        let app = try await removedThenListed()
        await undo(on: app)
        await release(signal, 0, say: .init(status: 500))
        await FakeServer.until("out again") { self.shown(app) == self.without }
        assertKeptNow(without, "the undo failed")
        XCTAssertNotNil(app.error)
    }

    func testAnUnansweredUndoGivesWayToAListAskedForSinceUntilItIsTaken() async throws {
        let app = try await removedThenListed()
        await undo(on: app)
        await askForAList(app)
        await release(FakeServer.day, newest(FakeServer.day), say: reply(try list(without: [afternoon])))
        await FakeServer.until("the server may never hear of it") { self.shown(app) == self.without }
        assertKeptNow(without, "the server may never hear of it")
        await release(signal, 0, say: reply(try answer("class-bus")))
        await FakeServer.until("taken after all") { self.shown(app) == whole }
        assertKeptNow(whole, "taken after all")
    }

    func testAClassPutBackAndRemovedAgainStaysOut() async throws {
        let app = try await removedThenListed()
        await undo(on: app)
        try await remove(afternoon, from: app)
        XCTAssertEqual(shown(app), without)
        await release(signal, 1, say: reply(try answer("class-walk")))
        await release(signal, 0, say: reply(try answer("class-bus")))
        await FakeServer.until("the undo's reply came last") { self.shown(app) == self.without }
        assertKeptNow(without, "the undo's reply came last")
        app.undoRemove()
        XCTAssertEqual(shown(app), whole, "and back again")
        assertKeptNow(whole, "and back again")
        let rows = Shared.folder.appendingPathComponent("day-back.json").path
        XCTAssertTrue(FileManager.default.fileExists(atPath: rows))
        app.clearLocal()
        XCTAssertFalse(FileManager.default.fileExists(atPath: rows), "kept for this account alone")
    }

    func testADaySkippedSinceStandsThoughTheUndoIsAnsweredLast() async throws {
        let app = try await removedThenListed()
        await undo(on: app)
        try await skipTheDay(app)
        await release(FakeServer.day, newest(FakeServer.day), say: reply(try list(without: whole)))
        await FakeServer.until("the rows") { self.shown(app) == [] }
        await release(signal, 0, say: reply(try answer("class-bus")))
        await FakeServer.until("the skip was pressed last") { self.shown(app) == [] }
        assertKeptNow([], "the skip was pressed last")
    }

    func testAClassTheListLostIsKeptWhenPutBackAfterASkip() async throws {
        let app = try await removedThenListed()
        try await skipTheDay(app)
        await undo(on: app)
        XCTAssertEqual(shown(app), [afternoon])
        assertKeptNow([afternoon], "put back after the skip")
    }

    func testBackOnCampusKeepsAClassThatWasPutBack() async throws {
        let app = try await removedThenListed()
        await undo(on: app)
        await release(signal, 0, say: reply(try answer("class-bus")))
        await out(FakeServer.day, 1)
        try await skipTheDay(app)
        for _ in 0..<2 { await release(FakeServer.day, 0, say: .init(status: 503)) }
        await FakeServer.until("the rows") { self.shown(app) == [] }
        await press(back, on: app)
        await release(signal, 0, say: reply(try answer("class-walk")))
        await FakeServer.until("the rows") { self.shown(app) == whole }
        assertKeptNow(whole, "back on campus")
    }

    func testAnUndoStandsThoughItsRemovalTimedOut() async throws {
        let app = try await today()
        try await remove(afternoon, from: app)
        await askForAList(app)
        await release(FakeServer.day, 0, say: reply(try list(without: [afternoon])))
        await undo(on: app)
        await release(signal, 0, say: .init(status: 500))
        await out(FakeServer.day, 1)
        await release(FakeServer.day, 0, say: reply(try list(without: [afternoon])))
        await release(signal, 0, say: reply(try answer("class-bus")))
        await out(FakeServer.day, 1)
        await FakeServer.until("the rows") { self.shown(app) == whole }
        assertKeptNow(whole, "the undo was taken")
    }

    func testAClassGoesBackBeforeTheOneItClashesWith() throws {
        var day = try XCTUnwrap(JSONSerialization.jsonObject(with: answer("day")) as? [String: Any])
        let first = try XCTUnwrap((day["items"] as? [[String: Any]])?.first { $0["key"] as? String == afternoon })
        var second = first
        second["key"] = "4:840:AS6"
        day["items"] = [first, second]
        let date = try XCTUnwrap(day["date"] as? String)
        let row = try XCTUnwrap(DayPlan.row(afternoon, on: date, in: JSONSerialization.data(withJSONObject: day)))
        day["items"] = [second]
        var left = try JSONDecoder().decode(DayPlan.self, from: JSONSerialization.data(withJSONObject: day))
        left.putBack([DayPlan.datedKey(afternoon, on: date): row])
        XCTAssertEqual(left.items.map(\.key), [afternoon, "4:840:AS6"])
    }

    func testARemovalsNoteGoesWithItsDay() async throws {
        let app = try await today()
        try await remove(afternoon, from: app)
        await release(signal, 0, say: reply(try answer("class-walk")))
        app.dropEarlierDays()
        XCTAssertEqual(app.removed?.item.key, afternoon, "the same day")
        ServerClock.assume(skew: parseISODate("2026-08-28T01:00:00Z")!.timeIntervalSinceNow)
        app.dropEarlierDays()
        XCTAssertNil(app.removed)
    }

    private func answerNext(_ status: Int? = nil) async throws {
        let taken = reply(try answer("class-walk"))
        await release(signal, 0, say: status.map { .init(status: $0) } ?? taken)
    }

    private func assertEverywhere(_ rows: [String], on app: AppModel, _ why: String, line: UInt = #line) async {
        await assertShown(app, rows, why, line: line)
        await assertKept(rows, why, line: line)
    }

    func testARowOnlyAFailedUndoShowedGoesWhenEverythingSinceFails() async throws {
        let app = try await removedThenListed()
        await undo(on: app)
        try await remove(afternoon, from: app)
        await undo(on: app)
        for _ in 0..<3 { try await answerNext(500) }
        await assertEverywhere(without, on: app, "only the first removal was taken")
    }

    func testNotGoingStandsThoughAnEarlierRemovalFails() async throws {
        let app = try await today()
        try await remove(afternoon, from: app)
        app.leaveOut(afternoon, on: "2026-08-27", press: app.pressed())
        try await answerNext(500)
        await assertEverywhere(without, on: app, "Not going was taken")
        XCTAssertNil(app.removed)
    }

    func testAnUndoPressedAfterNotGoingStandsThoughNotGoingIsAnsweredFirst() async throws {
        for undoFails in [false, true] {
            let app = try await today()
            try await remove(afternoon, from: app)
            let notGoing = app.pressed()
            await undo(on: app)
            app.leaveOut(afternoon, on: "2026-08-27", press: notGoing)
            await assertEverywhere(whole, on: app, "the undo was pressed last")
            await release(signal, 1, say: undoFails ? .init(status: 500) : reply(try answer("class-bus")))
            await assertEverywhere(undoFails ? without : whole, on: app, "the undo fails: \(undoFails)")
        }
    }

    func testNotGoingOnAnAlertPressedBeforeAnUndoLeavesTheClassIn() async throws {
        _ = try await today()
        let app = AppModel.shared
        app.signedIn(token: Self.token, anonymous: true)
        KeptClock.keep()
        await askForAList(app)
        await release(FakeServer.day, newest(FakeServer.day), say: reply(try list()))
        await assertShown(app, whole)
        try await remove(afternoon, from: app)
        let alert = Task { await TripSync.skip(trip: afternoon, shownAt: Date()) }
        await out(signal, 2)
        await undo(on: app)
        await release(signal, 1, say: reply(try answer("class-walk")))
        await alert.value
        await assertShown(app, whole, "the undo was pressed last")
        XCTAssertEqual(WidgetStore.day()?.items.map(\.key), whole)
    }

    func testAClassPutBackInASkippedDayStaysWhenALaterRemovalAndUndoFail() async throws {
        for undoFailsFirst in [false, true] {
            let app = try await today()
            try await remove(afternoon, from: app)
            try await answerNext()
            try await skipTheDay(app)
            await undo(on: app)
            try await answerNext()
            await assertEverywhere([afternoon], on: app, "put back")
            try await remove(afternoon, from: app)
            await undo(on: app)
            await release(signal, undoFailsFirst ? 1 : 0, say: .init(status: 500))
            try await answerNext(500)
            await assertEverywhere([afternoon], on: app, "undo fails first: \(undoFailsFirst)")
        }
    }

    private var cardUndo: CardAction { CardAction(id: "reset", label: "", trip: afternoon) }

    private func takeTheNewestPress(_ app: AppModel) async throws {
        let lists = FakeServer.waiting(FakeServer.day)
        await release(signal, newest(signal), say: reply(try answer("class-walk")))
        await out(FakeServer.day, lists + 1)
        await release(FakeServer.day, lists, say: .init(status: 503))
        await settled { !app.signalling }
    }

    func testTheCardsUndoPutsAClassBackThoughNoListComes() async throws {
        for theListLostIt in [false, true] {
            let app: AppModel
            if theListLostIt {
                app = try await removedThenListed()
            } else {
                app = try await today()
                await press(CardAction(id: "skipped", label: "", trip: afternoon), on: app)
                try await takeTheNewestPress(app)
            }
            if let note = app.removed { app.dismissRemoved(note) }
            let what = "the list lost it: \(theListLostIt)"
            await press(cardUndo, on: app)
            await release(signal, 0, say: .init(status: 500))
            await settled { !app.signalling }
            await assertEverywhere(without, on: app, "the card's Undo failed, \(what)")
            await askForAList(app)
            await press(cardUndo, on: app)
            try await takeTheNewestPress(app)
            await assertEverywhere(whole, on: app, "taken, \(what)")
            await release(FakeServer.day, 0, say: reply(try list(without: [afternoon])))
            await assertEverywhere(whole, on: app, "an older list landed, \(what)")
            await press(away, on: app)
            try await takeTheNewestPress(app)
            await assertEverywhere([], on: app, "the day skipped since, \(what)")
            await press(CardAction(id: "back", label: "", trip: "day"), on: app)
            try await takeTheNewestPress(app)
            await assertEverywhere(whole, on: app, "back on campus, \(what)")
        }
    }

    func testTheCardsUndoPutsBackAClassRemovedBeforeARestart() async throws {
        for skipping in [false, true] {
            var app = try await today()
            try await remove(afternoon, from: app)
            try await takeTheNewestPress(app)
            if skipping {
                await press(away, on: app)
                try await takeTheNewestPress(app)
            }
            app = restarted()
            await assertEverywhere(skipping ? [] : without, on: app, "restarted, skipping: \(skipping)")
            await askForAList(app)
            await press(cardUndo, on: app)
            try await takeTheNewestPress(app)
            let back = skipping ? [afternoon] : whole
            await assertEverywhere(back, on: app, "put back, skipping: \(skipping)")
            await release(FakeServer.day, 0, say: reply(try list(without: skipping ? whole : [afternoon])))
            await assertEverywhere(back, on: app, "an older list landed, skipping: \(skipping)")
        }
    }

    func testTheCardsUndoOfANotGoingOnAnAlertPutsTheClassBack() async throws {
        let app = try await today()
        app.leaveOut(afternoon, on: "2026-08-27", press: app.pressed())
        await assertEverywhere(without, on: app, "Not going was taken")
        await press(cardUndo, on: app)
        try await takeTheNewestPress(app)
        await assertEverywhere(whole, on: app, "the card's Undo was taken")
    }

    func testTheKeptListFollowsTheLastPressTakenInEveryReplyOrder() throws {
        let day = "2026-08-27"
        let orders = [0, 1, 2].flatMap { a in [0, 1, 2].filter { $0 != a }.map { b in [a, b, 3 - a - b] } }
        for (isSkipped, onCard) in [(false, false), (true, false), (false, true), (true, true)] {
            for order in orders {
                for outcomes in 0..<8 {
                    (KeptDay.asked, Shared.lastDay) = (.init(last: KeptDay.asked.last), nil)
                    var state = TodayState(unansweredUndo: .givesWayToNewerLists)
                    func mark() { KeptDay.mark(afternoon, on: day, as: state.keptMark(afternoon, on: day)) }
                    func remove() throws -> TodayState.Removal {
                        let row = try XCTUnwrap(state.day?.items.first { $0.key == afternoon })
                        KeptDay.holdRow(afternoon, on: day)
                        return try XCTUnwrap(state.remove(row))
                    }
                    func show(_ data: Data) throws {
                        state.listsAsked = KeptDay.ask()
                        state.show(try JSONDecoder().decode(DayPlan.self, from: data), asked: state.listsAsked)
                        KeptDay.keep(data, asked: state.listsAsked, at: ServerClock.now)
                    }
                    try show(list(date: day))
                    state.removalTaken(try remove())
                    mark()
                    if isSkipped {
                        state.skipDay(on: day, press: state.press())
                        KeptDay.skipDay(on: day, except: state.keysOutlivingSkip(on: day))
                    } else {
                        try show(list(without: [afternoon], date: day))
                    }
                    let first = try XCTUnwrap(state.undoRemoval())
                    mark()
                    let removal = try remove()
                    let second = onCard ? nil : try XCTUnwrap(state.undoRemoval())
                    let cardUndo = state.press()
                    mark()
                    for n in order {
                        let isTaken = outcomes & (1 << n) != 0
                        switch n {
                        case 1: if isTaken { state.removalTaken(removal) } else { _ = state.removalFailed(removal) }
                        case 2 where onCard:
                            guard isTaken else { break }
                            KeptDay.holdRow(afternoon, on: day)
                            state.putBack(afternoon, on: day, press: cardUndo)
                        default:
                            let undo = try n == 0 ? first : XCTUnwrap(second)
                            if isTaken { state.undoTaken(undo) } else { _ = state.undoFailed(undo) }
                        }
                        mark()
                    }
                    let isBack = [2, 1, 0].first { outcomes & (1 << $0) != 0 }.map { $0 != 1 } ?? false
                    let rows = isSkipped ? (isBack ? [afternoon] : []) : (isBack ? whole : without)
                    let what = "skipped: \(isSkipped), on the card: \(onCard), replies \(order), taken \(String(outcomes, radix: 2))"
                    XCTAssertEqual(state.day?.items.map(\.key), rows, what)
                    XCTAssertEqual(WidgetStore.day()?.items.map(\.key), rows, "kept, \(what)")
                }
            }
        }
    }
}
