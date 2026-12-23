import Foundation
import XCTest

@testable import Terminus

nonisolated(unsafe) private let sgt = ISO8601DateFormatter()
private func at(_ s: String) -> Date { sgt.date(from: s + "+08:00")! }

private func answer(asOf: String?, staleAt: String?, card: Bool = true, mode: String = "trip") -> Data {
    var o: [String: Any] = ["label": "D2", "mode": mode, "places": []]
    if let asOf { o["asOf"] = asOf + "+08:00" }
    if card {
        var c: [String: Any] = ["kind": "trip", "title": "D2 · 09:38"]
        if let staleAt { c["staleAt"] = staleAt + "+08:00" }
        o["card"] = c
    }
    return try! JSONSerialization.data(withJSONObject: o)
}

private func day(_ now: Date, rows: Int) -> Data {
    let item: [String: Any] = ["kind": "class", "key": "k", "label": "GEA1000", "startsAt": sgt.string(from: now.addingTimeInterval(1800))]
    return try! JSONSerialization.data(
        withJSONObject: ["date": OfflineDay.sgtDate(now), "items": Array(repeating: item, count: rows)])
}

final class OldAnswerTests: XCTestCase {
    private func past(_ data: Data, _ now: String) throws -> Bool { try NextAnswer.decode(data).isPast(at: at(now)) }

    func testOldFromTheMomentItGoesStale() throws {
        let a = answer(asOf: "2026-10-07T09:12:00", staleAt: "2026-10-07T09:20:00")
        XCTAssertFalse(try past(a, "2026-10-07T09:19:59"))
        XCTAssertTrue(try past(a, "2026-10-07T09:20:01"))
    }

    func testACardThatNeverGoesStaleIsOldTheNextDay() throws {
        let a = answer(asOf: "2026-10-07T21:00:00", staleAt: nil, mode: "free")
        XCTAssertFalse(try past(a, "2026-10-07T23:59:59"))
        XCTAssertTrue(try past(a, "2026-10-08T00:00:01"))
        XCTAssertTrue(try NextAnswer.decode(a).fromEarlierDay(at: at("2026-10-08T00:00:01")))
    }

    func testNoCardIsOld() throws {
        XCTAssertTrue(try past(answer(asOf: "2026-10-07T09:12:00", staleAt: nil, card: false), "2026-10-07T09:12:01"))
    }

    func testAnAnswerThatDoesNotSayWhenIsNotFromAnotherDay() throws {
        XCTAssertFalse(try past(answer(asOf: nil, staleAt: nil), "2026-10-07T09:12:01"))
    }

    func testWhatIsShownForTheTimings() throws {
        let a = try NextAnswer.decode(answer(asOf: "2026-10-07T09:12:00", staleAt: "2026-10-07T09:20:00"), asked: at("2026-10-07T09:12:00"))
        XCTAssertEqual(CardShown.of(nil, now: at("2026-10-07T09:12:00")), .none)
        XCTAssertEqual(CardShown.of(a, now: at("2026-10-07T09:15:00")), .asked(at("2026-10-07T09:12:00")))
        XCTAssertEqual(CardShown.of(a, now: at("2026-10-07T09:25:00")), .old)
        XCTAssertEqual(CardShown.of(a, now: at("2026-10-08T09:15:00")), .none)
    }
}

@MainActor final class KeptCardTests: XCTestCase {
    private let shared = AppModel.shared

    override func setUp() async throws {
        shared.clearLocal()
        FakeServer.start(FakeServer.account)
        TokenStore.save("test-token")
        ServerClock.assume(skew: 0)
    }

    override func tearDown() async throws {
        ServerClock.assume(skew: 0)
        await FakeServer.signOut()
    }

    private func said(_ ago: TimeInterval, staleIn: TimeInterval?, now: Date = Date()) -> Data {
        func iso(_ d: Date) -> String { String(sgt.string(from: d.addingTimeInterval(8 * 3600)).dropLast()) }
        return answer(asOf: iso(now.addingTimeInterval(-ago)), staleAt: staleIn.map { iso(now.addingTimeInterval($0)) })
    }

    private func shows(_ app: AppModel) -> String {
        switch NowShows.of(app, now: ServerClock.now) {
        case .checking: "skeleton"
        case .plain(_, let old): old ? "old card" : "card"
        case .offline: "offline"
        case .waiting: "no answer"
        default: "other"
        }
    }

    func testTheFirstFrameOfAReopening() throws {
        Shared.lastAnswer = said(0, staleIn: 600)
        XCTAssertEqual(shows(AppModel()), "card")
        Shared.lastAnswer = said(0, staleIn: -1)
        let old = AppModel()
        XCTAssertEqual(shows(old), "old card")
        XCTAssertEqual(old.updatedAt?.timeIntervalSinceNow ?? 99, 0, accuracy: 2)
        Shared.lastAnswer = said(24 * 3600, staleIn: -80_000)
        XCTAssertEqual(shows(AppModel()), "skeleton")
        Shared.lastAnswer = nil
        XCTAssertEqual(shows(AppModel()), "skeleton")
    }

    func testAPhoneTenMinutesFastKnowsItsCardIsNotOld() {
        let server = Date().addingTimeInterval(-600)
        Shared.lastAnswer = said(0, staleIn: 300, now: server)
        XCTAssertEqual(shows(AppModel()), "old card")
        ServerClock.assume(skew: -600)
        KeptClock.keep()
        ServerClock.assume(skew: 0)
        XCTAssertEqual(shows(AppModel()), "card")
        XCTAssertEqual(ServerClock.skew, -600, accuracy: 0.01)
    }

    func testEveryKindOfOldAnswerIsTheOldCard() throws {
        var kinds: Set<String> = []
        for name in goldenNames() where !name.hasPrefix("zh/") {
            let data = try Data(contentsOf: fixtures.appendingPathComponent("answers/\(name).json"))
            guard var o = try JSONSerialization.jsonObject(with: data) as? [String: Any], var card = o["card"] as? [String: Any] else {
                continue
            }
            o["asOf"] = ISO8601DateFormatter().string(from: Date())
            card["staleAt"] = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-1))
            o["card"] = card
            Shared.lastAnswer = try JSONSerialization.data(withJSONObject: o)
            XCTAssertEqual(shows(AppModel()), "old card", name)
            kinds.insert(card["kind"] as? String ?? "")
        }
        XCTAssertTrue(kinds.isSuperset(of: ["trip", "class", "arrived", "free", "rest"]), "\(kinds)")
    }

    func testOnlyTodaysPlanIsDrawn() {
        Shared.lastDay = day(Date(), rows: 1)
        XCTAssertEqual(AppModel().day?.items.count, 1)
        Shared.lastDay = day(Date().addingTimeInterval(-24 * 3600), rows: 1)
        XCTAssertNil(AppModel().day)
    }

    func testComingBackTheNextDayDropsYesterdaysCard() async {
        FakeServer.reply(FakeServer.next, .init(body: String(decoding: said(24 * 3600, staleIn: nil), as: UTF8.self)))
        shared.signedIn(token: "test-token", anonymous: false, email: "you@u.nus.edu")
        await FakeServer.until("the card") { shared.plan != nil }
        await FakeServer.quiet()
        XCTAssertNotNil(shared.plan)
        NotificationCenter.default.post(name: UIApplication.willEnterForegroundNotification, object: nil)
        XCTAssertNil(shared.plan)
        XCTAssertNil(shared.updatedAt)
    }

    func testAnOldFavouriteSaysWhenItIsFrom() async {
        FakeServer.reply(FakeServer.next, .init(body: String(decoding: said(0, staleIn: 600), as: UTF8.self)))
        shared.signedIn(token: "test-token", anonymous: false, email: "you@u.nus.edu")
        await FakeServer.until("the card") { shared.plan != nil }
        await FakeServer.quiet()
        shared.select(.place(key: "home"))
        await FakeServer.quiet()
        let favourite = shared.updatedAt
        XCTAssertNotNil(favourite)
        try? await Task.sleep(for: .milliseconds(1_200))
        shared.select(.plan)
        await FakeServer.quiet()
        XCTAssertGreaterThan(shared.updatedAt!.timeIntervalSince(favourite!), 1)
        FakeServer.hold(FakeServer.next)
        shared.select(.place(key: "home"))
        XCTAssertEqual(shared.updatedAt, favourite, "the time of the card shown, not of the last refresh")
        shared.select(.code("COM3", label: "COM3"))
        XCTAssertNil(shared.updatedAt, "nothing shown yet")
        FakeServer.release(FakeServer.next)
    }

    func testYesterdaysFavouriteIsNotShown() async {
        FakeServer.reply(FakeServer.next, .init(body: String(decoding: said(24 * 3600, staleIn: nil), as: UTF8.self)))
        shared.signedIn(token: "test-token", anonymous: false, email: "you@u.nus.edu")
        shared.select(.place(key: "home"))
        await FakeServer.quiet()
        XCTAssertNotNil(shared.answer)
        shared.target = .plan
        FakeServer.hold(FakeServer.next)
        shared.select(.place(key: "home"))
        XCTAssertNil(shared.answer)
        FakeServer.release(FakeServer.next)
    }

    func testAFailedRefreshKeepsTheOldCardOrTodaysPlan() async {
        FakeServer.reply(FakeServer.next, .init(body: String(decoding: said(0, staleIn: -1), as: UTF8.self)))
        FakeServer.reply(FakeServer.day, .init(status: 503))
        shared.signedIn(token: "test-token", anonymous: false, email: "you@u.nus.edu")
        await FakeServer.until("the card") { shared.plan != nil }
        await FakeServer.quiet()
        XCTAssertEqual(shows(shared), "old card")
        XCTAssertFalse(shared.lastLoadFailed)
        FakeServer.reply(FakeServer.next, .init(status: 503))
        await shared.load()
        await FakeServer.quiet()
        XCTAssertEqual(shows(shared), "old card")
        XCTAssertTrue(shared.lastLoadFailed)
        FakeServer.reply(FakeServer.day, .init(body: String(decoding: day(Date(), rows: 1), as: UTF8.self)))
        await shared.loadDay()
        XCTAssertEqual(shows(shared), "offline")
    }

    func testNothingOfTheFirstAccountIsLeft() async {
        FakeServer.reply(FakeServer.next, .init(body: String(decoding: said(0, staleIn: 600), as: UTF8.self)))
        shared.signedIn(token: "test-token", anonymous: false, email: "you@u.nus.edu")
        await FakeServer.until("the card") { shared.plan != nil }
        await FakeServer.quiet()
        XCTAssertNotNil(Shared.lastAnswer)
        XCTAssertNotNil(Shared.lastDay)
        FakeServer.hold(FakeServer.next)
        let late = Task { await shared.load() }
        await FakeServer.until("asked again") { FakeServer.asked(FakeServer.next).count > 1 }
        shared.clearLocal()
        FakeServer.release(FakeServer.next)
        await late.value
        await FakeServer.quiet()
        XCTAssertNil(Shared.lastAnswer)
        XCTAssertNil(Shared.lastDay)
        XCTAssertNil(Shared.defaults.object(forKey: "clock.skew"))
        FakeServer.hold(FakeServer.next)
        shared.signedIn(token: "other-token", anonymous: false, email: "b@u.nus.edu")
        XCTAssertNil(shared.plan)
        XCTAssertEqual(shows(AppModel()), "skeleton")
    }
}
