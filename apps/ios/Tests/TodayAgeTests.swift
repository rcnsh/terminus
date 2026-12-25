import SwiftUI
import Testing
import XCTest

@testable import Terminus

private let asked = Date(timeIntervalSince1970: 1_790_000_000)

private func iso(_ d: Date) -> String { ISO8601DateFormatter().string(from: d) }

private func answer(at: Date, staleAt: Date?) -> Data {
    var card: [String: Any] = ["kind": "trip", "title": "D2 · 09:38"]
    if let staleAt { card["staleAt"] = iso(staleAt) }
    return try! JSONSerialization.data(
        withJSONObject: ["label": "D2", "mode": "trip", "places": [], "asOf": iso(at), "card": card] as [String: Any])
}

private func list(_ keys: [String] = ["a", "b"], on day: Date = Date()) -> Data {
    let items = keys.map {
        ["kind": "class", "key": $0, "label": "GEA1000", "status": "later", "removable": true, "startsAt": iso(Date())] as [String: Any]
    }
    return try! JSONSerialization.data(withJSONObject: ["date": OfflineDay.sgtDate(day), "items": items] as [String: Any])
}

struct TodayAgeTests {
    private func old(after s: TimeInterval, beside card: NextAnswer? = nil) -> Bool {
        TodayAge.isOld(listAt: asked, now: asked.addingTimeInterval(s), oldNext: card)
    }

    private func card(staleAfter s: TimeInterval?) throws -> NextAnswer {
        try NextAnswer.decode(answer(at: asked, staleAt: s.map { asked.addingTimeInterval($0) }))
    }

    @Test func aListOfNoKnownTimeIsOld() {
        #expect(TodayAge.isOld(listAt: nil, now: asked, oldNext: nil))
    }

    @Test func aListTurnsOldAtFifteenMinutes() {
        #expect(!old(after: 0))
        #expect(!old(after: 14 * 60 + 59))
        #expect(old(after: 15 * 60))
    }

    @Test func aListFromTheFutureIsOldButAClockAFewSecondsOutIsNot() {
        #expect(old(after: -2 * 60 * 60))
        #expect(old(after: -61))
        #expect(!old(after: -5))
        #expect(WidgetFace.todayIsOld(listAt: asked, mode: .timetable, answer: nil, now: asked.addingTimeInterval(-2 * 60 * 60)))
        #expect(!WidgetFace.todayIsOld(listAt: asked, mode: .timetable, answer: nil, now: asked.addingTimeInterval(-5)))
    }

    @Test func anOldCardAgesOnlyAListFromBeforeItWentOld() throws {
        #expect(old(after: 60, beside: try card(staleAfter: 1)))
        #expect(!old(after: 60, beside: try card(staleAfter: -1)))
        #expect(!old(after: 60, beside: try card(staleAfter: 0)))
    }

    @Test func anOldCardThatNeverSaidWhenAgesTheList() throws {
        #expect(old(after: 60, beside: try card(staleAfter: nil)))
    }

    private static let midnight = parseISODate("2026-08-27T16:00:00Z")!

    private func lastNight(staleAt: String?) throws -> NextAnswer {
        let file = try Data(contentsOf: fixtures.appendingPathComponent("answers/sgt-midnight.json"))
        var a = try #require(JSONSerialization.jsonObject(with: file) as? [String: Any])
        a["asOf"] = "2026-08-27T15:30:00Z"
        var card = try #require(a["card"] as? [String: Any])
        #expect(card["staleAt"] as? String == "2026-08-27T22:00:00Z")
        card["staleAt"] = staleAt
        a["card"] = card
        return try NextAnswer.decode(JSONSerialization.data(withJSONObject: a))
    }

    @Test(arguments: ["2026-08-27T22:00:00Z", nil]) func lastNightsCardAgesOnlyAListFromBeforeMidnight(staleAt: String?) throws {
        let card = try lastNight(staleAt: staleAt)
        for (listAt, now, old) in [(-2, -1, false), (-1, 0, true), (0, 1, false), (300, 360, false)] as [(Double, Double, Bool)] {
            let (listAt, now) = (Self.midnight + listAt, Self.midnight + now)
            #expect(card.isPast(at: now) == (now >= Self.midnight))
            #expect(TodayAge.isOld(listAt: listAt, now: now, oldNext: card.isPast(at: now) ? card : nil) == old, "the app, \(listAt)")
            #expect(WidgetFace.todayIsOld(listAt: listAt, mode: .timetable, answer: card, now: now) == old, "the widget, \(listAt)")
        }
        #expect(TodayAge.isOld(listAt: Self.midnight, now: Self.midnight + 15 * 60, oldNext: card), "and it ages as any list")
    }

    @Test func aCardThatWentOldBeforeMidnightStillDecidesByThatTime() throws {
        let staleAt = Self.midnight - 300
        let card = try lastNight(staleAt: iso(staleAt))
        for now in [Self.midnight - 60, Self.midnight + 60] {
            for (listAt, old) in [(staleAt - 1, true), (staleAt, false), (staleAt + 60, false)] {
                #expect(TodayAge.isOld(listAt: listAt, now: now, oldNext: card) == old)
                #expect(WidgetFace.todayIsOld(listAt: listAt, mode: .timetable, answer: card, now: now) == old)
            }
        }
    }

    @Test func theWidgetsMorningListIsFreshOnceLastNightsCardGoesStale() throws {
        let card = try lastNight(staleAt: "2026-08-27T22:00:00Z")
        let five = Self.midnight + 5 * 3600
        #expect(!WidgetFace.todayIsOld(listAt: five, mode: .timetable, answer: card, now: five + 3599))
        #expect(!WidgetFace.todayIsOld(listAt: five, mode: .timetable, answer: card, now: five + 7200))
        #expect(WidgetFace.todayIsOld(listAt: five, mode: .timetable, answer: card, now: five + 3 * 3600))
    }

    @Test(arguments: [0, 0.4, -7200.3]) func theLargeWidgetIsDrawnWithoutYesterdaysListRightAfterMidnight(skew: TimeInterval) throws {
        let day = try JSONDecoder().decode(DayPlan.self, from: Data(contentsOf: fixtures.appendingPathComponent("answers/day.json")))
        let (evening, midnight) = (Self.midnight - 600 - skew, Self.midnight - skew)
        #expect(!day.toCome(at: evening + skew).isEmpty)
        let end = try #require(WidgetTiming.dayEnd(day, now: evening, skew: skew))
        let entry = Date(timeIntervalSince1970: end.timeIntervalSince1970.rounded())
        #expect(entry > midnight && entry < midnight + 2)
        #expect(day.toCome(at: entry + skew).isEmpty)
        #expect(WidgetTiming.dayEnd(day, now: entry, skew: skew) == nil, "it is another day's by then")
        #expect(WidgetTiming.dayEnd(nil, now: evening, skew: skew) == nil)
    }

    @Test(arguments: [0, 0.4, 7200.7, -7200.3]) func theLargeWidgetIsDrawnAgainAsItsListTurnsOld(skew: TimeInterval) throws {
        func turnsOld(at now: Date, listAt: Date? = asked, large: Bool = true) -> Date? {
            WidgetTiming.listTurnsOld(listAt: listAt, listSkew: skew, large: large, now: now)
        }
        func isOld(_ entry: Date, _ mode: WidgetMode) -> Bool {
            let now = entry.addingTimeInterval(skew)
            return WidgetFace.todayIsOld(listAt: asked, listNow: now, mode: mode, answer: nil, now: now)
        }
        let now = asked.addingTimeInterval(170 * 60 - skew)
        let entry = try #require(turnsOld(at: now))
        #expect((600..<601).contains(entry.timeIntervalSince(now)))
        #expect(entry.timeIntervalSince1970 == entry.timeIntervalSince1970.rounded(), "an entry is at a whole second")
        for mode in [WidgetMode.timetable, .to(id: "place:mrt", label: "KR MRT")] {
            #expect(isOld(entry, mode), "\(mode)")
            #expect(!isOld(entry - 1, mode), "\(mode)")
        }

        #expect(turnsOld(at: entry) == nil, "already old")
        #expect(turnsOld(at: entry + 3600) == nil, "already old")
        #expect(turnsOld(at: now, listAt: nil) == nil, "of no known time")
        #expect(turnsOld(at: now, large: false) == nil, "the small and medium widgets have no list")
    }

    @Test func theLargeWidgetGoesByItsOwnAnswer() throws {
        let gone = try card(staleAfter: 30)
        func widget(_ mode: WidgetMode, _ a: NextAnswer?, after s: TimeInterval) -> Bool {
            WidgetFace.todayIsOld(listAt: asked, mode: mode, answer: a, now: asked.addingTimeInterval(s))
        }
        #expect(!widget(.timetable, gone, after: 29))
        #expect(widget(.timetable, gone, after: 30))
        #expect(!widget(.nearby, nil, after: 60))
        #expect(!widget(.to(id: "stop:COM3", label: "COM3"), gone, after: 60))
        #expect(!widget(.timetable, nil, after: 60))
    }

    @Test func theLargeWidgetsListHasAnHourToBeReadAgainAndTwoToSpare() {
        func widget(after s: TimeInterval) -> Bool {
            WidgetFace.todayIsOld(listAt: asked, mode: .timetable, answer: nil, now: asked.addingTimeInterval(s))
        }
        #expect(old(after: 15 * 60), "the app's own")
        #expect(!widget(after: 15 * 60))
        #expect(!widget(after: TodayAge.widgetRefetch + 60))
        #expect(!widget(after: 3 * 60 * 60 - 1))
        #expect(widget(after: 3 * 60 * 60))
        #expect(WidgetFace.todayIsOld(listAt: nil, mode: .timetable, answer: nil, now: asked))
    }
}

@MainActor final class TodayOnScreenTests: XCTestCase {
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

    private var now: Date { ServerClock.now }

    private func isOld(_ app: AppModel) -> Bool { app.todayIsOld(at: now) }

    private func give(card staleIn: TimeInterval) {
        FakeServer.reply(
            FakeServer.next, .init(body: String(decoding: answer(at: now, staleAt: now.addingTimeInterval(staleIn)), as: UTF8.self)))
    }

    private func give(list keys: [String]) {
        FakeServer.reply(FakeServer.day, .init(body: String(decoding: list(keys), as: UTF8.self)))
    }

    private func keep(listAged s: TimeInterval, cardStaleIn: TimeInterval) {
        Shared.lastAnswer = answer(at: now.addingTimeInterval(-s), staleAt: now.addingTimeInterval(cardStaleIn))
        Shared.lastDay = list()
        Shared.lastDayAt = now.addingTimeInterval(-s)
    }

    private func reopened() -> AppModel {
        FakeServer.hold(FakeServer.next)
        FakeServer.hold(FakeServer.day)
        return AppModel()
    }

    private func ask(_ app: AppModel) async -> (card: Task<Void, Never>, list: Task<Void, Never>) {
        let card = Task { await app.load() }
        let list = Task { await app.loadDay() }
        await FakeServer.until("both are asked for") {
            FakeServer.asked.contains(FakeServer.next) && FakeServer.asked.contains(FakeServer.day)
        }
        return (card, list)
    }

    func testAReopeningByTheAgeOfEach() {
        keep(listAged: 300, cardStaleIn: 300)
        XCTAssertFalse(isOld(reopened()), "neither is old")
        keep(listAged: 300, cardStaleIn: -60)
        XCTAssertTrue(isOld(reopened()), "the card went old after the list came")
        keep(listAged: 20 * 60, cardStaleIn: 300)
        XCTAssertTrue(isOld(reopened()), "the list is 20 minutes old")
    }

    func testTheKeptListKeepsItsOwnTime() {
        Shared.lastDay = list()
        XCTAssertEqual(Shared.lastDayAt?.timeIntervalSince(now) ?? 99, 0, accuracy: 2)
        XCTAssertFalse(isOld(AppModel()))
        Shared.lastDayAt = now.addingTimeInterval(-20 * 60)
        XCTAssertTrue(isOld(AppModel()))
        Shared.lastDay = nil
        XCTAssertNil(Shared.lastDayAt)
    }

    func testAListKeptByAnEarlierVersionIsOld() {
        Shared.lastDay = list()
        Shared.lastDayAt = nil
        XCTAssertTrue(isOld(AppModel()))
    }

    func testTheCardFirstThenTheList() async {
        keep(listAged: 20 * 60, cardStaleIn: -60)
        let app = reopened()
        give(card: 600)
        give(list: ["c"])
        let asks = await ask(app)
        XCTAssertTrue(isOld(app))
        FakeServer.release(FakeServer.next)
        await FakeServer.until("the card") { app.plan?.isPast(at: now) == false }
        XCTAssertTrue(isOld(app), "a new card does not freshen the list")
        FakeServer.release(FakeServer.day)
        await FakeServer.until("the list") { app.day?.items.map(\.key) == ["c"] }
        XCTAssertFalse(isOld(app))
        _ = await (asks.card.value, asks.list.value)
    }

    func testTheCardFirstOverAListStillGood() async {
        keep(listAged: 300, cardStaleIn: -60)
        let app = reopened()
        give(card: 600)
        let asks = await ask(app)
        XCTAssertTrue(isOld(app))
        FakeServer.release(FakeServer.next)
        await FakeServer.until("the card") { app.plan?.isPast(at: now) == false }
        XCTAssertFalse(isOld(app))
        FakeServer.release(FakeServer.day)
        _ = await (asks.card.value, asks.list.value)
    }

    func testTheListFirstThenTheCardFails() async {
        keep(listAged: 20 * 60, cardStaleIn: -60)
        let app = reopened()
        FakeServer.reply(FakeServer.next, .init(status: 503))
        give(list: ["c"])
        let asks = await ask(app)
        FakeServer.release(FakeServer.day)
        await FakeServer.until("the list") { app.day?.items.map(\.key) == ["c"] }
        XCTAssertFalse(isOld(app), "the card is still on its way")
        FakeServer.release(FakeServer.next)
        await FakeServer.until("the card fails") { app.lastLoadFailed }
        XCTAssertFalse(isOld(app))
        _ = await (asks.card.value, asks.list.value)
    }

    func testBothFail() async {
        keep(listAged: 300, cardStaleIn: -60)
        let app = reopened()
        FakeServer.reply(FakeServer.next, .init(status: 503))
        FakeServer.reply(FakeServer.day, .init(status: 503))
        let asks = await ask(app)
        FakeServer.release(FakeServer.next)
        FakeServer.release(FakeServer.day)
        _ = await (asks.card.value, asks.list.value)
        XCTAssertTrue(app.lastLoadFailed)
        XCTAssertTrue(isOld(app))
    }

    func testTheListFailsUnderANewCard() async {
        keep(listAged: 14 * 60, cardStaleIn: -60)
        let app = reopened()
        give(card: 600)
        FakeServer.reply(FakeServer.day, .init(status: 503))
        let asks = await ask(app)
        FakeServer.release(FakeServer.next)
        FakeServer.release(FakeServer.day)
        _ = await (asks.card.value, asks.list.value)
        XCTAssertFalse(isOld(app))
        XCTAssertTrue(app.todayIsOld(at: now.addingTimeInterval(61)), "15 minutes after it came")
    }

    func testAnOpenScreenTurnsWhenItsCardDoes() async {
        give(card: 120)
        give(list: ["a"])
        shared.signedIn(token: "test-token", anonymous: false, email: "you@u.nus.edu")
        await FakeServer.until("both") { shared.plan != nil && shared.day != nil }
        XCTAssertFalse(isOld(shared))
        let staleAt = shared.plan!.staleAt!
        XCTAssertFalse(shared.todayIsOld(at: staleAt.addingTimeInterval(-1)))
        XCTAssertTrue(shared.todayIsOld(at: staleAt))
        XCTAssertTrue(shared.todayTurns.contains(staleAt), "drawn again at that moment")
        XCTAssertTrue(shared.todayTurns.contains { abs($0.timeIntervalSinceNow - 15 * 60) < 5 }, "and at 15 minutes")
    }

    func testAListAnsweredAfterMidnightUnderLastNightsCard() async {
        let midnight = parseISODate("2026-08-27T16:00:00Z")!
        for staleAt in [midnight.addingTimeInterval(6 * 3600), nil] {
            ServerClock.assume(skew: midnight.addingTimeInterval(-60).timeIntervalSinceNow)
            let card = answer(at: midnight.addingTimeInterval(-600), staleAt: staleAt)
            FakeServer.reply(FakeServer.next, .init(body: String(decoding: card, as: UTF8.self)))
            FakeServer.reply(FakeServer.day, .init(body: String(decoding: list(["thursday"], on: now), as: UTF8.self)))
            shared.signedIn(token: "test-token", anonymous: false, email: "you@u.nus.edu")
            await FakeServer.until("both") { shared.plan != nil && shared.day != nil }
            await FakeServer.quiet()
            XCTAssertFalse(isOld(shared))
            XCTAssertTrue(shared.todayTurns.contains { abs($0.timeIntervalSinceNow - 60) < 10 }, "drawn again at midnight")
            ServerClock.assume(skew: midnight.addingTimeInterval(5).timeIntervalSinceNow)
            XCTAssertTrue(isOld(shared), "yesterday's list")
            FakeServer.reply(FakeServer.day, .init(body: String(decoding: list(["friday"], on: now), as: UTF8.self)))
            await shared.loadDay()
            XCTAssertEqual(shared.day?.items.map(\.key), ["friday"])
            XCTAssertNotNil(shared.plan, "last night's card is still there")
            XCTAssertFalse(isOld(shared))
            FakeServer.reply(FakeServer.next, .init(status: 503))
            await shared.load()
            XCTAssertTrue(shared.lastLoadFailed)
            XCTAssertNotNil(shared.plan, "and stays while the new day's fails")
            XCTAssertFalse(isOld(shared))
            shared.dropEarlierDays()
            XCTAssertNil(shared.plan, "until the app is left and opened again")
            XCTAssertFalse(isOld(shared))
            shared.clearLocal()
            await FakeServer.quiet()
        }
    }

    private func lastEvening(_ before: TimeInterval) -> Date {
        let midnight = parseISODate("2026-08-27T16:00:00Z")!
        ServerClock.assume(skew: midnight.addingTimeInterval(-before).timeIntervalSinceNow)
        return midnight
    }

    private func signInLastEvening(_ midnight: Date) async {
        let card = answer(at: midnight.addingTimeInterval(-20 * 60), staleAt: midnight.addingTimeInterval(-15 * 60))
        FakeServer.reply(FakeServer.next, .init(body: String(decoding: card, as: UTF8.self)))
        FakeServer.reply(FakeServer.day, .init(body: String(decoding: list(["thursday"], on: now), as: UTF8.self)))
        shared.signedIn(token: "test-token", anonymous: false, email: "you@u.nus.edu")
        await FakeServer.until("both") { shared.plan != nil && shared.day != nil }
        await FakeServer.quiet()
        XCTAssertFalse(isOld(shared), "answered after its card went old")
    }

    func testYesterdaysListLeavesTheOpenScreenAtMidnightOffline() async {
        let midnight = lastEvening(3)
        await signInLastEvening(midnight)
        for line in [FakeServer.next, FakeServer.day] { FakeServer.fail(line, .notConnectedToInternet) }
        let open = Task { await shared.poll() }
        defer { open.cancel() }
        await FakeServer.until("offline") { shared.lastLoadFailed }
        XCTAssertEqual(shared.day?.items.map(\.key), ["thursday"], "still today")
        XCTAssertNotNil(shared.plan)
        await FakeServer.until("midnight") { now > midnight.addingTimeInterval(0.3) }
        XCTAssertNil(shared.day)
        XCTAssertNil(shared.plan)
        XCTAssertEqual(shared.dayPane, .skeleton, "as on coming back")
    }

    func testYesterdaysListArrivingAfterMidnightIsNotShown() async {
        let midnight = lastEvening(60)
        await signInLastEvening(midnight)
        FakeServer.hold(FakeServer.day)
        let late = Task { await shared.loadDay() }
        await FakeServer.until("asked") { FakeServer.waiting(FakeServer.day) == 1 }
        ServerClock.assume(skew: midnight.addingTimeInterval(1).timeIntervalSinceNow)
        shared.dropEarlierDays()
        FakeServer.release(FakeServer.day)
        await late.value
        XCTAssertNil(shared.day)
    }

    func testTheRowsOnScreenTurnAtThatMoment() async throws {
        keep(listAged: 60, cardStaleIn: 4)
        let app = reopened()
        let day = try XCTUnwrap(app.day)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = .light
        window.rootViewController = UIHostingController(rootView: TodayPart(day: day, top: 20).environment(app).background(Color.page))
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 400)
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        await FakeServer.until("the rows are drawn in ink") { darkest(window) < 60 }
        XCTAssertFalse(isOld(app))
        await FakeServer.until("the rows are muted") { isOld(app) && darkest(window) > 80 }
    }

    private func darkest(_ window: UIWindow) -> UInt8 {
        let w = Int(window.bounds.width)
        let h = Int(window.bounds.height)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let image = UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        var grey = [UInt8](repeating: 255, count: w * h)
        let context = CGContext(
            data: &grey, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w, space: CGColorSpaceCreateDeviceGray(),
            bitmapInfo: CGImageAlphaInfo.none.rawValue)
        context?.draw(image.cgImage!, in: CGRect(x: 0, y: 0, width: w, height: h))
        return grey.min() ?? 0
    }

    func testAnotherChipsCardSaysNothingAboutToday() async {
        give(card: -1)
        give(list: ["a"])
        shared.signedIn(token: "test-token", anonymous: false, email: "you@u.nus.edu")
        await FakeServer.until("both") { shared.plan != nil && shared.day != nil }
        await FakeServer.quiet()
        shared.select(.place(key: "home"))
        await FakeServer.until("the favourite's card") { shared.answer != nil }
        XCTAssertTrue(shared.answer!.isPast(at: now))
        XCTAssertFalse(isOld(shared))
        XCTAssertEqual(shared.todayTurns.count, 1)
    }

    func testRemovingAClassWhileOldLeavesTheRestOld() async {
        keep(listAged: 20 * 60, cardStaleIn: 600)
        let app = reopened()
        FakeServer.hold("POST /api/me/signal")
        app.removeFromToday(app.day!.items[0])
        XCTAssertEqual(app.day?.items.map(\.key), ["b"])
        XCTAssertTrue(isOld(app))
        FakeServer.reply("POST /api/me/signal", .init(status: 503))
        FakeServer.reply(FakeServer.day, .init(status: 503))
        FakeServer.release("POST /api/me/signal")
        FakeServer.release(FakeServer.day)
        await FakeServer.until("put back") { app.day?.items.map(\.key) == ["a", "b"] }
        XCTAssertTrue(isOld(app))
        await FakeServer.quiet()
    }

    func testAPhoneTenMinutesFast() {
        ServerClock.assume(skew: -600)
        KeptClock.keep()
        Shared.lastAnswer = answer(at: now, staleAt: now.addingTimeInterval(300))
        Shared.lastDay = list()
        ServerClock.assume(skew: 0)
        let app = AppModel()
        XCTAssertFalse(app.todayIsOld(at: ServerClock.now))
        XCTAssertTrue(app.todayTurns.contains { abs($0.timeIntervalSinceNow - 300) < 5 }, "on the phone's own clock")
    }

    func testTheNextAccountHasNoneOfIt() async {
        give(list: ["a"])
        shared.signedIn(token: "test-token", anonymous: false, email: "you@u.nus.edu")
        await FakeServer.until("the list") { shared.day != nil }
        await FakeServer.quiet()
        XCTAssertNotNil(Shared.lastDayAt)
        shared.clearLocal()
        XCTAssertNil(Shared.lastDayAt)
        FakeServer.hold(FakeServer.day)
        shared.signedIn(token: "other-token", anonymous: false, email: "b@u.nus.edu")
        XCTAssertNil(shared.day)
        XCTAssertNil(shared.dayAt)
        XCTAssertNil(Shared.lastDayAt)
    }
}

@MainActor final class CorrectedClockTests: XCTestCase {
    override func setUp() async throws {
        AppModel.shared.clearLocal()
        FakeServer.start(FakeServer.account)
        TokenStore.save("test-token")
    }

    override func tearDown() async throws {
        ServerClock.assume(skew: 0)
        KeptClock.forget()
        await FakeServer.signOut()
    }

    private func keepList(answered ago: TimeInterval, phoneFastBy fast: TimeInterval) {
        ServerClock.assume(skew: -fast)
        KeptClock.keep()
        Shared.lastAnswer = answer(at: ServerClock.now, staleAt: ServerClock.now.addingTimeInterval(5 * 3600))
        Shared.lastDay = list(on: ServerClock.now)
        Shared.lastDayAt = ServerClock.now.addingTimeInterval(fast - ago)
        ServerClock.assume(skew: 0)
    }

    func testAListStaysOldAfterAFastPhonesClockIsPutRight() {
        keepList(answered: 3600, phoneFastBy: 3 * 3600)
        let app = AppModel()
        XCTAssertNotNil(app.day)
        XCTAssertTrue(app.todayIsOld(at: ServerClock.now))
        XCTAssertTrue(app.todayIsOld(at: Date().addingTimeInterval(-3600 + 60)), "nor is it new once the clock catches up")
        XCTAssertNil(Shared.lastDayAt, "nor in a widget drawn later")
    }

    func testAPhoneThatIsAlwaysWrongKeepsItsListsTime() {
        for wrong in [3 * 3600.0, -3 * 3600.0] {
            ServerClock.assume(skew: wrong)
            Shared.lastDay = list()
            ServerClock.assume(skew: 0)
            XCTAssertNotNil(Shared.lastDayAt)
        }
    }

    func testAListOnScreenWhenTheClockGoesBackStaysOld() async {
        var all = FakeServer.account
        all[FakeServer.next] = .init(
            body: String(decoding: answer(at: Date(), staleAt: Date().addingTimeInterval(5 * 3600)), as: UTF8.self))
        all[FakeServer.day] = .init(body: String(decoding: list(), as: UTF8.self))
        await FakeServer.signIn(all)
        let app = AppModel.shared
        XCTAssertFalse(app.todayIsOld(at: ServerClock.now))
        let at = ServerClock.now
        ServerClock.assume(skew: -3 * 3600)
        app.dropEarlierDays()
        XCTAssertTrue(app.todayIsOld(at: at))
    }
}
