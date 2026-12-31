import XCTest

@testable import Terminus

@MainActor final class FadingCardTests: XCTestCase {
    private lazy var app = AppModel()
    private let real = Locator.shared
    private let utown = Target.place(key: "utown")

    override func setUp() async throws {
        AppModel.shared.clearLocal()
        await CampusStore.shared.readKept()
        FakeServer.start(FakeServer.account)
        Locator.shared = Locator(manager: FakeManager())
        XCTAssertTrue(app.signedIn(token: "first-token"))
        await FakeServer.until("the initial card") { app.answer != nil }
        await FakeServer.quiet()
    }

    override func tearDown() async throws {
        FakeServer.release(FakeServer.next)
        app.clearLocal()
        Locator.shared = real
        await FakeServer.signOut()
    }

    func testPlannerReplacesOnlyTheSearchAndNextDropsBothOptions() async {
        let start = Target.code("PGP", label: "PGP")
        let by = soonOnCampus()
        let utown = Target.code("UTOWN", label: "UTown")
        FakeServer.reply(FakeServer.next, .init(body: #"{"label":"To UTown","mode":"trip","places":[],"searchFrom":"COM 3"}"#))
        app.select(utown)
        await FakeServer.until("automatic origin") { app.answer?.searchFrom == "COM 3" }
        FakeServer.forget()
        FakeServer.hold(FakeServer.next)
        app.select(utown, search: SearchOptions(origin: start, arriveBy: by))
        XCTAssertNil(app.answer)
        await FakeServer.until("PGP request") { FakeServer.waiting(FakeServer.next) == 1 }
        let query = FakeServer.asked(FakeServer.next).last?.query ?? ""
        XCTAssertTrue(query.contains("from=PGP"))
        XCTAssertTrue(query.contains("arriveBy=\(Int64(by.timeIntervalSince1970) * 1000)"))
        XCTAssertFalse(query.contains("lat="))
        XCTAssertFalse(FakeServer.asked.contains("POST /api/me/once"))
        XCTAssertEqual(app.plan?.label, "D2")
        app.select(.plan)
        XCTAssertEqual(app.search, SearchOptions())
        XCTAssertEqual(app.answer?.label, "D2")
        XCTAssertNil(app.answers[utown])
        FakeServer.release(FakeServer.next)
        await FakeServer.quiet()
        XCTAssertNil(app.answers[utown])
        let planQuery = FakeServer.asked(FakeServer.next).last?.query ?? ""
        XCTAssertFalse(planQuery.contains("from="))
        XCTAssertFalse(planQuery.contains("arriveBy="))
    }

    func testAPickedPlaceIsAskedForItselfNotForAFavouriteNamedAfterItsOtherCode() async {
        let card = #"{"label":"D2","mode":"trip","places":[{"key":"lt","label":"UTSRC-LT50"}]}"#
        FakeServer.reply(FakeServer.next, .init(body: card))
        await app.load(restart: true)
        app.loadDestinations()
        await FakeServer.until("the campus") { app.destinations.otherCodes(of: "LT50") == ["UTSRC-LT50"] }
        XCTAssertEqual(app.places.map(\.label), ["UTSRC-LT50"])
        FakeServer.forget()
        app.select(.code("LT50", label: "LT50"))
        await FakeServer.quiet()
        XCTAssertEqual(app.target, .code("LT50", label: "LT50"))
        XCTAssertTrue(FakeServer.asked(FakeServer.next).last?.query?.contains("to=LT50") == true)
        XCTAssertEqual(app.added.map(\.code), ["LT50"])
    }

    func testMissingStartKeepsTheDestinationAndDeadlineWithoutRefreshingNext() async {
        let town = Target.code("UTOWN", label: "UTown")
        let by = soonOnCampus()
        FakeServer.forget()
        FakeServer.reply(FakeServer.next, .init(status: 400, body: #"{"error":"choose one starting point","missingPlaces":["gym"]}"#))
        app.select(town, search: SearchOptions(origin: .place(key: "gym"), arriveBy: by))
        await FakeServer.quiet()
        XCTAssertEqual(app.target, town)
        XCTAssertEqual(app.search, SearchOptions(arriveBy: by))
        let asks = FakeServer.asked(FakeServer.next)
        XCTAssertEqual(asks.count, 2)
        XCTAssertTrue(asks.last?.query?.contains("to=UTOWN") == true)
        XCTAssertFalse(asks.last?.query?.contains("fromPlace=") == true)
        XCTAssertEqual(app.plan?.label, "D2")
    }

    func testMissingTimedDestinationRestoresNextAndAnUnrelatedRefusalDoesNot() async {
        let options = SearchOptions(origin: .place(key: "_home"), arriveBy: soonOnCampus())
        FakeServer.reply(FakeServer.next, .init(status: 400, body: #"{"error":"choose a later arrival time today"}"#))
        app.select(utown, search: options)
        await FakeServer.quiet()
        XCTAssertEqual(app.search, options)
        FakeServer.reply(FakeServer.next, .init(status: 400, body: #"{"error":"choose a destination","missingPlaces":["utown"]}"#))
        await app.load(restart: true)
        XCTAssertEqual(app.target, .plan)
        XCTAssertEqual(app.search, SearchOptions())
        FakeServer.reply(FakeServer.next, .init(body: #"{"label":"Next","mode":"trip","places":[]}"#))
        await FakeServer.quiet()
    }

    func testPullAtTheDeadlineWaitsForTheReplacementCard() async {
        let skew = ServerClock.skew
        defer { ServerClock.assume(skew: skew) }
        let start = Target.code("PGP", label: "PGP")
        let by = ServerClock.now.addingTimeInterval(120)
        let town = Target.code("UTOWN", label: "UTown")
        FakeServer.reply(FakeServer.next, .init(body: #"{"label":"Timed","mode":"trip","places":[]}"#))
        app.select(town, search: SearchOptions(origin: start, arriveBy: by))
        await FakeServer.until("timed result") { app.answer?.label == "Timed" }
        FakeServer.reply(FakeServer.next, .init(body: #"{"label":"Now","mode":"trip","places":[]}"#))
        ServerClock.assume(skew: skew + 121)
        let result = await app.pull()
        XCTAssertEqual(result, .updated)
        XCTAssertEqual(app.search, SearchOptions(origin: start))
        XCTAssertEqual(app.answer?.label, "Now")
    }

    private func chooseAPlaceToCome() {
        FakeServer.reply(FakeServer.next, .init(body: #"{"label":"To UTown","mode":"trip","places":[]}"#))
        FakeServer.hold(FakeServer.next)
        app.select(utown)
        XCTAssertNil(app.answer)
        XCTAssertEqual(app.fadingCard?.label, "D2")
    }

    func testTheOldCardFadesUntilTheNewOneLands() async {
        chooseAPlaceToCome()
        await FakeServer.until("asked") { FakeServer.waiting(FakeServer.next) == 1 }
        FakeServer.release(FakeServer.next)
        await FakeServer.until("the new card") { app.answer != nil }
        XCTAssertEqual(app.answer?.label, "To UTown")
        XCTAssertNil(app.fadingCard)
    }

    func testTheOldCardGoesWithNoReply() async {
        chooseAPlaceToCome()
        await FakeServer.until("gone") { app.fadingCard == nil }
        XCTAssertNil(app.answer)
    }

    func testAPlaceAlreadyLoadedSwapsAtOnce() async {
        chooseAPlaceToCome()
        app.select(.plan)
        XCTAssertEqual(app.answer?.label, "D2")
        XCTAssertNil(app.fadingCard)
    }

    func testNoAccountSeesTheCardOfTheOneBefore() async {
        chooseAPlaceToCome()
        app.signedIn(token: "second-token")
        XCTAssertNil(app.fadingCard)
        FakeServer.release(FakeServer.next)
        await FakeServer.until("the next account's card") { app.answer != nil }
        chooseAnotherAndSignOut()
    }

    private func waitOnBars() async {
        chooseAPlaceToCome()
        await FakeServer.until("asked") { FakeServer.waiting(FakeServer.next) == 1 && app.fadingCard == nil }
        app.onScreen = true
        app.skeletonShown = true
    }

    private var checking: Bool {
        if case .checking = NowShows.of(app, now: ServerClock.now) { true } else { false }
    }

    func testTheBarsLeaveBeforeTheFirstCard() async {
        await waitOnBars()
        FakeServer.release(FakeServer.next)
        await FakeServer.until("the new card") { app.answer != nil }
        XCTAssertTrue(app.leavingSkeleton)
        XCTAssertTrue(checking)
        app.skeletonShown = false
        await FakeServer.until("the bars gone") { !app.leavingSkeleton }
        XCTAssertFalse(checking)
    }

    func testACardThatBeatsTheBarsComesAtOnce() async {
        await waitOnBars()
        app.skeletonShown = false
        FakeServer.release(FakeServer.next)
        await FakeServer.until("the new card") { app.answer != nil }
        XCTAssertFalse(app.leavingSkeleton)
    }

    func testTheBarsLeaveBeforeACardThatWasAlreadyHere() async {
        await waitOnBars()
        app.select(.plan)
        XCTAssertNotNil(app.answer)
        XCTAssertTrue(app.leavingSkeleton)
        XCTAssertTrue(checking)
        app.skeletonShown = false
        app.select(utown)
        app.select(.plan)
        XCTAssertFalse(app.leavingSkeleton)
        FakeServer.release(FakeServer.next)
    }

    func testTheBarsOfOneAccountDoNotLeaveInTheNext() async {
        await waitOnBars()
        FakeServer.release(FakeServer.next)
        await FakeServer.until("the new card") { app.leavingSkeleton }
        app.signOut()
        XCTAssertFalse(app.leavingSkeleton)
    }

    private func chooseAnotherAndSignOut() {
        FakeServer.hold(FakeServer.next)
        app.select(utown)
        XCTAssertNotNil(app.fadingCard)
        app.signOut()
        XCTAssertNil(app.fadingCard)
    }
}
