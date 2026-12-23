import CoreLocation
import XCTest

@testable import Terminus

@MainActor final class ListPlaceTests: XCTestCase {
    private let app = AppModel.shared
    private let real = Locator.shared
    private var gps = FakeManager()

    override func setUp() async throws {
        app.clearLocal()
        await FakeServer.signIn()
        gps = FakeManager()
        Locator.shared = Locator(manager: gps, grace: .milliseconds(100), longest: .milliseconds(1_500))
        app.clearLocal()
        FakeServer.start(FakeServer.account)
        TokenStore.save("test-token")
        NotificationCenter.default.post(name: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil)
    }

    override func tearDown() async throws {
        Locator.shared = real
        await FakeServer.signOut()
    }

    private func listAsked() async {
        await FakeServer.until("the list is asked for") { !FakeServer.asked(FakeServer.day).isEmpty }
        await FakeServer.quiet()
    }

    private func assertListAskedFromTheCardsPlace(asked times: Int, _ why: String, line: UInt = #line) {
        let (card, list) = (latitudes(sentTo: FakeServer.next), latitudes(sentTo: FakeServer.day))
        XCTAssertEqual(list.count, times, why, line: line)
        XCTAssertEqual(list.last ?? -1, card.last ?? -2, why, line: line)
    }

    func testTheListFollowsAFixThatArrivesLate() async {
        await app.load()
        try? await Task.sleep(for: .milliseconds(300))
        gps.arrive(fix())
        await listAsked()
        XCTAssertEqual(latitudes(sentTo: FakeServer.next).count, 2)
        assertListAskedFromTheCardsPlace(asked: 1, "with the second card")
    }

    func testTheListFollowsALateFixWhileTheFirstCardIsStillComing() async {
        FakeServer.hold(FakeServer.next)
        let first = Task { await app.load() }
        await FakeServer.until("asked") { FakeServer.asked.contains(FakeServer.next) }
        try? await Task.sleep(for: .milliseconds(300))
        FakeServer.release(FakeServer.next)
        gps.arrive(fix())
        await first.value
        await listAsked()
        assertListAskedFromTheCardsPlace(asked: 1, "once, with the place")
    }

    func testWithNoFixTheListComesWithoutAPlace() async {
        await app.load()
        XCTAssertEqual(FakeServer.asked(FakeServer.day).count, 0, "held for the fix")
        gps.fail()
        await listAsked()
        XCTAssertEqual(latitudes(sentTo: FakeServer.next).count, 1)
        assertListAskedFromTheCardsPlace(asked: 1, "alone, once the fix has failed")
    }

    private let farM = 300.0

    private func answer(list: String) -> FakeServer.Reply {
        let today = OfflineDay.sgtDate(ServerClock.now)
        return .init(
            body:
                #"{"date":"\#(today)","items":[{"kind":"class","key":"\#(list)","label":"\#(list)","title":"\#(list)","status":"later","startsAt":"\#(today)T23:00:00+08:00"}]}"#
        )
    }

    private var list: String? { app.day?.items.first?.key }

    private func openHere() async {
        gps.held = fix()
        FakeServer.reply(FakeServer.day, answer(list: "here"))
        await app.load()
        await FakeServer.quiet()
        XCTAssertEqual(list, "here")
        FakeServer.forget()
    }

    private func moveThere() async {
        gps.held = fix(ago: 100)
        await app.load(restart: true)
        gps.arrive(fix(metresAway: farM))
        await FakeServer.quiet()
    }

    private let broken = FakeServer.Reply(status: 503, body: #"{"error":"Broken"}"#)

    func testTheNewPlacesListWaitsForItsCard() async {
        await openHere()
        FakeServer.reply(FakeServer.day, answer(list: "there"))
        gps.held = fix(ago: 100)
        await app.load(restart: true)
        await FakeServer.quiet()
        FakeServer.reply(FakeServer.next, broken)
        gps.arrive(fix(metresAway: farM))
        await FakeServer.quiet()
        XCTAssertEqual(list, "here", "under the card from here")
        FakeServer.reply(FakeServer.next, FakeServer.account[FakeServer.next]!)
        await app.load(waiting: false)
        await FakeServer.quiet()
        XCTAssertEqual(list, "there", "with its card")
        XCTAssertEqual(FakeServer.asked(FakeServer.day).count, 1)
    }

    func testTheListFollowsWhenTheServerIsBackSomewhereElse() async {
        await openHere()
        FakeServer.reply(FakeServer.next, broken)
        await app.load(restart: true)
        await FakeServer.quiet()
        FakeServer.reply(FakeServer.next, FakeServer.account[FakeServer.next]!)
        FakeServer.reply(FakeServer.day, answer(list: "there"))
        gps.held = fix(metresAway: farM)
        await app.load(waiting: false)
        await FakeServer.quiet()
        XCTAssertEqual(list, "there")
        XCTAssertEqual(FakeServer.asked(FakeServer.day).count, 1)
    }

    func testAListThatFailsLeavesNoneFromTheOldPlace() async {
        await openHere()
        FakeServer.reply(FakeServer.day, broken)
        await moveThere()
        XCTAssertEqual(latitudes(sentTo: FakeServer.next).count, 2)
        XCTAssertNil(app.day)
        XCTAssertEqual(app.dayPane, .blank)
        XCTAssertEqual(FakeServer.asked(FakeServer.day).count, 1, "not asked again at once")
        FakeServer.reply(FakeServer.day, answer(list: "there"))
        await app.load(waiting: false)
        await FakeServer.quiet()
        XCTAssertEqual(list, "there")
    }

    func testAWalkAsksForTheListOncePerFiftyMetres() async {
        await openHere()
        for metres in [20.0, 40, 60, 80, 100, 120] {
            gps.held = fix(metresAway: metres)
            await app.load(waiting: false)
            await FakeServer.quiet(for: 0.1)
        }
        XCTAssertEqual(FakeServer.asked(FakeServer.next).count, 6)
        XCTAssertEqual(FakeServer.asked(FakeServer.day).count, 2)
    }

    func testReopeningSomewhereElseBringsItsListWithTheCard() async {
        await openHere()
        FakeServer.reply(FakeServer.day, answer(list: "there"))
        gps.held = fix(metresAway: farM)
        await app.load()
        await FakeServer.quiet()
        XCTAssertEqual(list, "there")
        assertListAskedFromTheCardsPlace(asked: 1, "once")
    }
}
