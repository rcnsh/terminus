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
