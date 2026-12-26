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

    func testAStopKeepsItsBusesWhileItsBusComesBack() async {
        map.buses = [LiveBus(id: "b1", lat: 1.2949, lon: 103.7737)]
        defer { map.buses = [] }
        let bus = MapModel.Sheet.Bus(id: "b1")
        map.open(stop: "COM3", from: bus)
        await map.refreshBoard()
        map.back()
        XCTAssertEqual(map.sheet, .bus(bus))
        XCTAssertNotNil(map.board)
        map.open(stop: "COM3", from: bus)
        XCTAssertNil(map.board)
    }

    func testANewSheetGoesUnderTheOneItReplaces() {
        let first = map.sheetTurn
        map.open(bus: "b1")
        XCTAssertEqual(map.sheetTurn, first + 1)
        map.open(bus: "b1")
        XCTAssertEqual(map.sheetTurn, first + 1)
        map.open(stop: "COM3")
        XCTAssertEqual(map.sheetTurn, first + 2)
    }

    func testANewSheetStartsAsTallAsTheOneItReplaces() {
        let bus = SheetSize(rows: 120, footer: 0)
        XCTAssertEqual(bus.rows(withFooter: 69) + 69, 120)
        XCTAssertEqual(bus.rows(withFooter: nil), 120)
        let stop = SheetSize(rows: 300, footer: 80)
        XCTAssertEqual(stop.rows(withFooter: 69), 300)
        XCTAssertEqual(stop.rows(withFooter: nil), 380)
        XCTAssertEqual(SheetSize(rows: 40, footer: 0).rows(withFooter: 69), 0)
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
