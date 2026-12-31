import Foundation
import Testing

@testable import Terminus

private let step = "/api/me/step"
private let next = "/api/me/next"

private func card(_ chosen: Int?) throws -> String {
    var dir = URL(fileURLWithPath: #filePath)
    for _ in 0..<5 { dir.deleteLastPathComponent() }
    let file = dir.appendingPathComponent("fixtures/answers/class-bus.json")
    var o = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
    var card = try #require(o["card"] as? [String: Any])
    var compare = try #require(card["compare"] as? [String: Any])
    var rows = try #require(compare["rows"] as? [[String: Any]])
    if let chosen {
        for i in rows.indices { rows[i]["selected"] = i == chosen }
        compare["chosen"] = rows[chosen]["to"]
    }
    compare["rows"] = rows
    card["compare"] = compare
    o["card"] = card
    return String(decoding: try JSONSerialization.data(withJSONObject: o), as: UTF8.self)
}

private func answer(_ chosen: Int?) throws -> NextAnswer { try JSONDecoder().decode(NextAnswer.self, from: Data(card(chosen).utf8)) }

@Test func aTappedBusIsFoundAgainAfterItsTimesMove() throws {
    let list = try #require(try answer(nil).card?.compare)
    let choice = BusChoice(target: .plan, trip: "4:600:UTOWN", to: list.rows[0].to)
    #expect(choice.row(in: list.rows) == list.rows[0])
    #expect(choice.row(in: Array(list.rows.dropFirst())) == nil, "another bus of the service is not it")
    let back = BusChoice(target: .plan, trip: "4:600:UTOWN", to: nil)
    #expect(back.row(in: list.rows) == nil)
    #expect(try back.row(in: #require(try answer(0).card?.compare).rows)?.recommended == true)
}

@Test func aReplyIsJudgedByTheBusItFollows() throws {
    let to = try #require(try answer(nil).card?.compare?.rows[0].to)
    let choice = BusChoice(target: .plan, trip: "4:600:UTOWN", to: to)
    #expect(choice.judged(by: try answer(0)) == nil)
    #expect(choice.judged(by: try answer(1))?.state == .failed(nil))
    #expect(choice.judged(by: try answer(nil))?.state == .failed(nil))
    let back = BusChoice(target: .plan, trip: "4:600:UTOWN", to: nil)
    #expect(back.judged(by: try answer(nil)) == nil)
    #expect(back.judged(by: try answer(0))?.state == .failed(nil))
}

@Test func onlyALaterCardOfTheSameTripSettlesAnUnconfirmedChoice() throws {
    let to = try #require(try answer(nil).card?.compare?.rows[0].to)
    let now = ContinuousClock.now
    var choice = BusChoice(target: .plan, trip: "4:600:UTOWN", to: to)
    #expect(choice.heard(try answer(0), on: .plan, asked: now) == choice, "a choice still being sent is left alone")
    choice.state = .unsure(since: now)
    #expect(choice.heard(try answer(0), on: .plan, asked: now - .seconds(1)) == choice)
    #expect(choice.heard(try answer(0), on: .place(key: "home"), asked: now + .seconds(1)) == choice)
    #expect(choice.heard(try answer(0), on: .plan, asked: now + .seconds(1)) == nil)
    #expect(choice.heard(try answer(nil), on: .plan, asked: now + .seconds(1))?.state == .failed(nil))
}

@Test func timesAreSavedWhileOfflineAndUntilTheyAreFresh() {
    #expect(SavedTimes.of(.up, refreshFailed: false, error: nil) == nil)
    #expect(SavedTimes.of(.down, refreshFailed: false, error: nil) == .offline)
    #expect(SavedTimes.of(.back, refreshFailed: false, error: nil) == .old)
    #expect(SavedTimes.of(.up, refreshFailed: true, error: "Server trouble.") == .old)
    #expect(SavedTimes.of(.up, refreshFailed: true, error: L("Offline")) == .offline)
    #expect(Wire.up.heard(up: true) == .up && Wire.down.heard(up: true) == .back && Wire.back.heard(up: true) == .back)
    #expect(Wire.back.fresh == .up && Wire.down.fresh == .down)
}

extension TokenStoreTests {
    @MainActor private func comparing() async throws -> AppModel {
        let app = await launched(holding: [next])
        FakeServer.answer(next, to: FakeServer.token, with: try card(nil))
        FakeServer.release(next)
        await until(within: 5) { app.plan?.card?.compare != nil && app.day != nil }
        app.stop()
        return app
    }

    @MainActor private func choose(_ row: Int, in app: AppModel) throws {
        let list = try #require(app.plan?.card?.compare)
        app.choose(list.rows[row].to, trip: try #require(list.trip))
    }

    @MainActor @Test(arguments: [0, 1, nil]) func aLostChoiceIsReadBackBeforeItIsSaidToHaveFailed(_ found: Int?) async throws {
        let app = try await comparing()
        defer { quit(app) }
        let before = FakeServer.asked.filter { $0 == next }.count
        FakeServer.answer(step, status: 500)
        FakeServer.answer(next, to: FakeServer.token, with: try card(found))
        try choose(0, in: app)
        #expect(app.choice?.state == .saving)
        try choose(1, in: app)
        await until(within: 5) { !app.signalling }
        #expect(app.choice?.state == (found == 0 ? nil : .failed(nil)))
        #expect(app.plan?.card?.compare?.rows.firstIndex(where: \.selected) == found ?? 6)
        #expect(app.error == nil)
        #expect(FakeServer.asked.filter { $0 == step }.count == 1)
        #expect(FakeServer.asked.filter { $0 == next }.count == before + 1)
    }

    @MainActor @Test func aChoiceThatCannotBeReadBackIsUnconfirmedUntilACardComes() async throws {
        let app = try await comparing()
        defer { quit(app) }
        FakeServer.answer(step, status: 503)
        FakeServer.answer(next, status: 503)
        try choose(0, in: app)
        await until(within: 5) { !app.signalling }
        #expect(app.choice?.isUnsure == true)
        #expect(app.savedTimes != nil)
        try choose(1, in: app)
        #expect(!app.signalling)
        FakeServer.answer(next, status: 200)
        FakeServer.answer(next, to: FakeServer.token, with: try card(0))
        await app.refresh(waiting: false)
        #expect(app.choice == nil)
        #expect(app.savedTimes == nil)
        #expect(FakeServer.asked.filter { $0 == step }.count == 1)
    }

    @MainActor @Test func aRefusedChoiceIsKeptBesideItselfUntilTheListIsClosed() async throws {
        let app = try await comparing()
        defer { quit(app) }
        FakeServer.answer(step, status: 409)
        try choose(0, in: app)
        await until(within: 5) { !app.signalling }
        guard case .failed(.some) = app.choice?.state else {
            Issue.record("no reason given")
            return
        }
        #expect(app.error == nil)
        app.forgetChoice()
        #expect(app.choice == nil)
    }
}
