import XCTest

@testable import Terminus

@MainActor final class TodayOrderTests: XCTestCase {
    override func setUp() async throws { await FakeServer.signIn() }
    override func tearDown() async throws { await FakeServer.signOut() }

    private func decoded(_ data: Data) throws -> DayPlan { try JSONDecoder().decode(DayPlan.self, from: data) }

    func testAListAndACardAreTakenByWhenEachWasAskedFor() throws {
        var (state, cards) = (TodayState(unansweredUndo: .givesWayToNewerLists), CardOrder())
        let wrong = try TodayOrders.wrong(
            list: { state.show(try decoded($0), asked: $1, place: $2) },
            card: { if cards.takes($1, on: .plan) { state.hear($0, asked: $1) } },
            row: { state.day?.items.first },
            begin: {
                (state, cards) = (TodayState(unansweredUndo: .givesWayToNewerLists), CardOrder())
                state.show(try decoded(try TodayOrders.list("leaves")), asked: 1)
            })
        XCTAssertTrue(wrong.isEmpty, "\(wrong.count) wrong:\n\(wrong.joined(separator: "\n"))")
    }

    func testTheWidgetsListFollowsTheSameOrder() throws {
        let redraw = KeptDay.redrawWidgets
        KeptDay.redrawWidgets = {}
        defer { (KeptDay.redrawWidgets, KeptDay.asked, Shared.lastDay) = (redraw, .init(), nil) }
        let wrong = try TodayOrders.wrong(
            list: { KeptDay.keep($0, asked: $1, at: Date(), place: $2) }, card: { WidgetStore.keep($0, asked: $1) },
            row: { WidgetStore.day()?.items.first },
            begin: {
                (KeptDay.asked, Shared.lastDay) = (.init(), nil)
                KeptDay.keep(try TodayOrders.list("leaves"), asked: 1, at: Date())
            })
        XCTAssertTrue(wrong.isEmpty, "\(wrong.count) wrong:\n\(wrong.joined(separator: "\n"))")
    }

    func testAListFromBeforeTheArrivalNeverPutsTheDepartureBack() async throws {
        let today = OfflineDay.sgtDate(Date())
        for isListFirst in [true, false] {
            let app = AppModel()
            app.onScreen = true
            FakeServer.hold(FakeServer.day)
            FakeServer.hold(FakeServer.next)
            FakeServer.reply(FakeServer.day, .init(body: String(decoding: try TodayOrders.list("leaves", on: today), as: UTF8.self)))
            FakeServer.reply(FakeServer.next, .init(body: String(decoding: try TodayOrders.reply("arrived", on: today), as: UTF8.self)))
            let load = Task { await app.load(restart: true) }
            await FakeServer.until("both asked") {
                !FakeServer.requests(FakeServer.day).isEmpty && !FakeServer.requests(FakeServer.next).isEmpty
            }
            let (first, last) = isListFirst ? (FakeServer.day, FakeServer.next) : (FakeServer.next, FakeServer.day)
            FakeServer.release(first)
            await FakeServer.until("the first is in") { isListFirst ? FakeServer.requests(first).isEmpty : app.answer != nil }
            FakeServer.release(last)
            await load.value
            await FakeServer.until("both are in") { app.answer != nil && app.day != nil }
            await FakeServer.until("arrived") { app.day?.items.first?.arrived == true }
            XCTAssertEqual(app.day?.items.first?.line, TodayOrders.arrived, "list first: \(isListFirst)")
            XCTAssertEqual(WidgetStore.day()?.items.first?.line, TodayOrders.arrived, "list first: \(isListFirst)")
            app.clearLocal()
            await FakeServer.signIn()
        }
    }

    func testWordsFromBeforeARestartOfThePhoneDoNotBlockANewCard() throws {
        var words = TodayWords()
        words.listed(asked: .init(ns: CardOrder.sinceBootNs + 3_600_000_000_000))
        words.hear(try TodayOrders.card("arrived"), asked: CardOrder.next())
        let rows = try decoded(TodayOrders.list("leaves")).items
        XCTAssertEqual(words.on(rows, date: TodayOrders.today).first?.line, TodayOrders.arrived)
    }

    func testWordsGoWithTheAccount() throws {
        let app = AppModel()
        KeptDay.keep(try TodayOrders.list("leaves"), asked: KeptDay.ask(), at: Date())
        WidgetStore.keep(try TodayOrders.card("arrived"), asked: CardOrder.next())
        XCTAssertNotEqual(Shared.wordsOnLastDay, TodayWords())
        app.clearLocal()
        XCTAssertEqual(Shared.wordsOnLastDay, TodayWords())
    }
}
