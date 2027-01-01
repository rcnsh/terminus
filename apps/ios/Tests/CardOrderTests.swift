import XCTest

@testable import Terminus

@MainActor private final class PhoneCards: OrderedCards {
    private static let step = "POST /api/me/step"
    private static let signal = "POST /api/me/signal"
    private let app = AppModel()

    init() { app.onScreen = true }

    let asksAgain = true
    var hasLanded: Bool {
        Api.inFlight.withLock { $0 } == [Self.step, Self.signal, FakeServer.next].map(FakeServer.waiting).reduce(0, +)
    }

    var card: NextAnswer? { app.plan }
    var choice: BusChoice? { app.choice }
    var isOpen: Bool { !app.signalling && app.savedTimes == nil && app.choice?.isSending != true }

    private func line(_ name: String) -> String {
        ["save": Self.step, "second": Self.step, "button": Self.signal][name] ?? FakeServer.next
    }

    func waiting(_ name: String) -> [UUID] { FakeServer.requests(line(name)) }

    func begin() async throws {
        let row = #"{"kind":"class","key":"k","label":"L","title":"L","status":"next","startsAt":"2026-08-27T02:00:00Z","removable":true}"#
        FakeServer.reply(FakeServer.day, .init(body: #"{"date":"\#(OfflineDay.sgtDate(Date()))","items":[\#(row)]}"#))
        for line in [Self.step, Self.signal, FakeServer.next] {
            FakeServer.fail(line, nil)
            FakeServer.reply(line, .init(body: try CardOrders.card("first", "old")))
            FakeServer.release(line)
        }
        await FakeServer.until("idle") { !app.signalling }
        app.forgetChoice()
        await app.load(restart: true)
        await FakeServer.until("listed") { app.day?.items.isEmpty == false }
        for line in [Self.step, Self.signal, FakeServer.next] { FakeServer.hold(line) }
    }

    func press(_ name: String) async throws -> Task<Void, Never>? {
        switch name {
        case "save", "second":
            guard let list = app.plan?.card?.compare, let trip = list.trip else { throw CancellationError() }
            app.choose(list.rows[name == "save" ? 0 : 2].to, trip: trip)
        case "button": app.removeFromToday(try XCTUnwrap(app.day?.items.first))
        default: return Task { await app.load(restart: true) }
        }
        return nil
    }

    func answer(_ name: String, _ request: UUID, _ how: String) throws {
        let line = line(name)
        FakeServer.fail(line, how == "lost" || how == "fails" ? .networkConnectionLost : nil)
        let refused = FakeServer.Reply(status: 409, body: #"{"error":"no"}"#)
        FakeServer.reply(line, how == "refused" ? refused : .init(body: try CardOrders.card(name, how)))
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
}
