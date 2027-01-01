import XCTest

@testable import Terminus

@MainActor private final class PhoneCards: OrderedCards {
    private static let step = "POST /api/me/step"
    private static let signal = "POST /api/me/signal"
    private let app = AppModel()
    private let home: Target
    private let there: Target
    private let ends: CardOrders.Ends
    var pair: TimeInterval?

    init(on home: Target = .plan, ends: CardOrders.Ends = .boarding) {
        (self.home, there, self.ends) = (home, home == .plan ? .place(key: "home") : .plan, ends)
        app.onScreen = true
    }

    let asksAgain = true
    var hasLanded: Bool { FakeServer.stillOut.isEmpty }

    var card: NextAnswer? { app.answer }
    var choice: BusChoice? { app.choice?.target == app.target ? app.choice : nil }
    var failure: String? { app.error }
    var isOpen: Bool { !app.signalling && app.savedTimes == nil && app.choice?.isSending != true }

    private func line(_ name: String) -> String {
        ["save": Self.step, "second": Self.step, "button": Self.signal][name] ?? FakeServer.next
    }

    func told() -> String? { app.lostChoiceSaid() }
    func waiting(_ name: String) -> [UUID] { FakeServer.requests(line(name)) }

    private func card(_ name: String, _ how: String) throws -> String {
        try CardOrders.card(name, how, trip: (name == "there") == (home == .plan) ? "place:home" : CardOrders.here, ends: ends, pair: pair)
    }

    private func goes(to target: Target, showing name: String) async throws {
        FakeServer.reply(FakeServer.next, .init(body: try card(name, "old")))
        if app.target != target { app.select(target) } else { await app.load(restart: true) }
        await FakeServer.until("\(name) is up") { !app.loading && app.answer?.dest?.label.contains("[\(name)]") == true }
    }

    func begin(leaving: Bool) async throws {
        let row = #"{"kind":"class","key":"k","label":"L","title":"L","status":"next","startsAt":"2026-08-27T02:00:00Z","removable":true}"#
        FakeServer.reply(FakeServer.day, .init(body: #"{"date":"\#(OfflineDay.sgtDate(Date()))","items":[\#(row)]}"#))
        for line in [Self.step, Self.signal, FakeServer.next] {
            FakeServer.fail(line, nil)
            FakeServer.reply(line, .init(body: try card("first", "old")))
            FakeServer.release(line)
        }
        await FakeServer.until("idle") { !app.signalling }
        app.forgetChoice()
        if leaving { try await goes(to: there, showing: "before") }
        try await goes(to: home, showing: "first")
        await FakeServer.until("listed") { app.day?.items.isEmpty == false }
        for line in [Self.step, Self.signal, FakeServer.next] { FakeServer.hold(line) }
    }

    func press(_ name: String) async throws -> Task<Void, Never>? {
        switch name {
        case "save", "second":
            guard let list = app.answer?.card?.compare, let trip = list.trip else { throw CancellationError() }
            app.choose(list.rows[name == "save" ? 0 : 2].to, trip: trip)
        case "there": app.select(there)
        case "back": app.select(home)
        case "button": app.removeFromToday(try XCTUnwrap(app.day?.items.first))
        default: return Task { await app.load(restart: true) }
        }
        return nil
    }

    func answer(_ name: String, _ request: UUID, _ how: String) throws {
        let line = line(name)
        FakeServer.fail(line, ["lost", "landed", "fails"].contains(how) ? .networkConnectionLost : nil)
        let refused = FakeServer.Reply(status: 409, body: #"{"error":"no"}"#)
        FakeServer.reply(line, how == "refused" ? refused : .init(body: try card(name, how)))
        FakeServer.release(request)
        FakeServer.fail(line, nil)
    }
}

@MainActor final class CardOrderTests: XCTestCase {
    override func setUp() async throws { await FakeServer.signIn() }
    override func tearDown() async throws { await FakeServer.signOut() }

    func testEveryCardIsPlacedByWhenItWasAskedFor() async throws {
        let wrong = try await CardOrders.wrong(on: PhoneCards(), in: CardOrders.all())
        XCTAssertTrue(wrong.isEmpty, "\(wrong.count) wrong:\n\(wrong.joined(separator: "\n"))")
    }

    func testAChoiceEndsWhenItsRowSays() async throws {
        let wrong = try await CardOrders.wrong(on: PhoneCards(ends: .leaving), in: CardOrders.timed())
        XCTAssertTrue(wrong.isEmpty, "\(wrong.count) wrong:\n\(wrong.joined(separator: "\n"))")
    }

    func testAFavouritesCardsAreJudgedApartFromNext() async throws {
        let wrong = try await CardOrders.wrong(on: PhoneCards(on: .place(key: "home")), in: CardOrders.trips())
        XCTAssertTrue(wrong.isEmpty, "\(wrong.count) wrong:\n\(wrong.joined(separator: "\n"))")
    }
}
