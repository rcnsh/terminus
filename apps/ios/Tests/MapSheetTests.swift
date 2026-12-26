import XCTest

@testable import Terminus

private let arrivals = "GET /api/arrivals"

@MainActor final class MapSheetTests: XCTestCase {
    private let app = AppModel.shared
    private let map = MapModel.shared
    private let real = Locator.shared

    override func setUp() async throws {
        app.clearLocal()
        Locator.shared = Locator(manager: FakeManager())
        var replies = FakeServer.account
        replies[arrivals] = .init(body: #"{"stop":{"code":"COM3"},"board":[{"svc":"D2","etaS":120}]}"#)
        FakeServer.start(replies)
        await FakeServer.untilNowIsUp { app.signedIn(token: "first-token", anonymous: false, email: "a@u.nus.edu") }
        await FakeServer.until("the map's profile") { map.profile != nil }
        await FakeServer.quiet()
        map.open(stop: "COM3")
        await map.refreshBoard()
    }

    override func tearDown() async throws {
        map.closeSheet()
        Locator.shared = real
        await FakeServer.signOut()
    }

    func testAClosedStopKeepsItsBusesWhileItLeaves() {
        XCTAssertNotNil(map.board)
        map.closeSheet()
        XCTAssertNil(map.sheet)
        XCTAssertNotNil(map.board)
    }

    func testAnotherStopStartsWithNoBuses() {
        XCTAssertNotNil(map.board)
        map.closeSheet()
        map.open(stop: "UTOWN")
        XCTAssertNil(map.board)
    }

    func testTheSameStopOpenedAgainStartsWithNoBuses() {
        XCTAssertNotNil(map.board)
        map.closeSheet()
        map.open(stop: "COM3")
        XCTAssertNil(map.board)
    }

    func testOnlyASheetOpenedFromClosedCountsAsNew() {
        let before = map.sheetsOpened
        map.open(stop: "UTOWN")
        map.open(bus: "b1")
        XCTAssertEqual(map.sheetsOpened, before)
        map.closeSheet()
        map.closeSheet()
        XCTAssertEqual(map.sheetsOpened, before)
        map.open(stop: "COM3")
        XCTAssertEqual(map.sheetsOpened, before + 1)
    }
}
