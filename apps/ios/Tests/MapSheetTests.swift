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
        await FakeServer.untilNowIsUp { app.signedIn(token: "first-token") }
        await FakeServer.until("the map's profile") { map.profile != nil }
        await FakeServer.quiet()
        map.open(stop: "COM3")
        await map.refreshBoard()
    }

    override func tearDown() async throws {
        if map.selected != nil { map.choose(nil) }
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

    func testChoosingAServiceFoldsTheStopAndKeepsIt() {
        map.unfold(true)
        XCTAssertEqual(map.sheet, .stop("COM3", open: true))
        map.choose("D2")
        XCTAssertEqual(map.sheet, .stop("COM3", line: true))
        XCTAssertEqual(map.aim, .line("D2"))
        map.unfold(true)
        XCTAssertEqual(map.sheet, .stop("COM3", open: true, line: true))
        XCTAssertEqual(map.aim, .line("D2"), "its arrivals open over the same line")
        XCTAssertNotNil(map.board)
        map.choose("D2")
        XCTAssertEqual(map.sheet, .stop("COM3", open: true))
        XCTAssertEqual(map.aim, .stop("COM3"))
    }

    func testTappingTheOpenStopAgainShowsItWithoutAsking() {
        map.unfold(true)
        map.movedByHand()
        XCTAssertNil(map.aim)
        let turn = map.aimTurn
        map.open(stop: "COM3")
        XCTAssertEqual(map.sheet, .stop("COM3", open: true))
        XCTAssertEqual(map.aim, .stop("COM3"))
        XCTAssertEqual(map.aimTurn, turn + 1)
        XCTAssertNotNil(map.board)
    }

    func testAnotherStopStartsFoldedAndTakesTheAim() {
        map.unfold(true)
        let turn = map.aimTurn
        map.open(stop: "UTOWN")
        XCTAssertEqual(map.sheet, .stop("UTOWN"))
        XCTAssertEqual(map.aim, .stop("UTOWN"))
        XCTAssertGreaterThan(map.aimTurn, turn)
    }

    func testTheRidersOwnMoveOutlastsRefreshesAndUnfolding() async {
        map.movedByHand()
        await map.refreshBoard()
        map.unfold(true)
        map.unfold(false)
        XCTAssertNil(map.aim)
    }

    func testClosingTheSheetKeepsTheLineInView() {
        map.closeSheet()
        XCTAssertNil(map.aim)
        map.open(stop: "COM3")
        map.choose("D2")
        defer { map.choose("D2") }
        map.closeSheet()
        XCTAssertEqual(map.aim, .line("D2"))
    }
}
