import SwiftUI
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

    private func summary() -> String {
        let stop = MapStop(code: "COM3", name: "COM 3", lat: 1.2949, lon: 103.7737, services: ["D2"])
        let lost = map.timesLost(folded: true)
        return StopSummary.of(stop, board: map.board?.aged(ServerClock.now), selected: "D2", following: true, lost: lost != nil).words(
            note: lost, now: Date()
        )
        .shown
    }

    func testTimesThatCouldNotBeRefreshedGoUntilTheyCanBe() async {
        let good = FakeServer.Reply(body: #"{"stop":{"code":"COM3"},"board":[{"svc":"D2","etaS":120,"quality":"live"}]}"#)
        let (offline, failed) = ("Live times need a connection.", "Couldn't load the times. Trying again.")
        for (says, code, reply) in [
            (offline, URLError.Code.notConnectedToInternet, good), (offline, .timedOut, good), (failed, nil, .init(status: 503)),
            (failed, nil, .init(body: "<html>")),
        ] as [(String, URLError.Code?, FakeServer.Reply)] {
            FakeServer.reply(arrivals, good)
            FakeServer.fail(arrivals, nil)
            await map.refreshBoard()
            XCTAssertNil(map.timesLost(folded: false))
            XCTAssertTrue(summary().contains("2 min"), summary())
            FakeServer.reply(arrivals, reply)
            FakeServer.fail(arrivals, code)
            let isLost = await map.refreshBoard()
            XCTAssertTrue(isLost)
            XCTAssertEqual(summary(), "Couldn't update")
            XCTAssertEqual(map.timesLost(folded: false), says, "the open sheet says why")
        }
        FakeServer.reply(arrivals, good)
        FakeServer.fail(arrivals, nil)
        await map.refreshBoard()
        XCTAssertNil(map.timesLost(folded: false))
        XCTAssertTrue(summary().contains("2 min"), "back with the next answer")
    }

    func testTheOpenListOfAStopKeepsWhenAClosedServiceStartsWhateverFails() async throws {
        let iso = { (s: TimeInterval) in Date(timeIntervalSinceNow: s).ISO8601Format() }
        let off = #""offHours":[{"from":"\#(iso(-60))","until":"\#(iso(3_600))"}]"#
        let starts =
            #"{"heading":"Service starts","words":[{"from":"\#(iso(-60))","title":"1 service starts later","days":[{"label":"Later","until":null}]}]}"#
        let rows = #"[{"svc":"D2","etaS":null,"quality":"scheduled","running":true,\#(off)},{"svc":"K","etaS":120,"quality":"live"}]"#
        FakeServer.reply(arrivals, .init(body: #"{"stop":{"code":"COM3"},"board":\#(rows),"starts":\#(starts)}"#))
        await map.refreshBoard()
        let failed = "Couldn't load the times. Trying again."
        for (says, code, reply) in [
            ("Live times need a connection.", .notConnectedToInternet, nil), (failed, nil, .init(status: 503)),
            (failed, nil, .init(body: "<html>")),
        ] as [(String, URLError.Code?, FakeServer.Reply?)] {
            FakeServer.fail(arrivals, code)
            if let reply { FakeServer.reply(arrivals, reply) }
            await map.refreshBoard()
            XCTAssertEqual(map.timesLost(folded: false), says)
            let board = try XCTUnwrap(map.board)
            let stopped = board.rows.split(at: Date()).stopped
            XCTAssertEqual(stopped.map(\.svc), ["D2"])
            XCTAssertNotNil(board.starts)
            XCTAssertTrue(summary().contains("No live times"), summary())
            let stop = MapStop(code: "COM3", name: "COM 3", lat: 1.2949, lon: 103.7737, services: ["D2", "K"])
            XCTAssertEqual(stop.unlisted(stopped), ["K"], "listed or offered, never both")
        }
        FakeServer.fail(arrivals, nil)
    }

    func testAnAnswerThatFailsAfterAnotherStopWasOpenedSaysNothingAboutThatOne() async {
        for (code, reply) in [
            (URLError.Code.notConnectedToInternet, FakeServer.Reply()), (nil, .init(status: 503)), (nil, .init(body: "<html>")),
        ] as [(URLError.Code?, FakeServer.Reply)] {
            map.open(stop: "COM3")
            FakeServer.hold(arrivals)
            let asking = Task { await map.refreshBoard() }
            await FakeServer.until("asked") { FakeServer.waiting(arrivals) == 1 }
            map.open(stop: "UTOWN")
            FakeServer.reply(arrivals, reply)
            FakeServer.fail(arrivals, code)
            FakeServer.release(arrivals)
            _ = await asking.value
            XCTAssertNil(map.timesLost(folded: false))
            XCTAssertNil(map.board)
        }
    }

    func testOnlyACountFadesAndAMessageStepsAside() {
        defer { (map.busStatus, map.busesStale, map.aside) = (nil, false, nil) }
        let by = CGSize(width: 72, height: 5)
        for status in [MapModel.BusStatus.running(3), .noneRunning, .old, .unavailable, .finding] {
            map.busStatus = status
            map.aside = nil
            XCTAssertFalse(map.wordsFade)
            XCTAssertEqual(map.wordsMove, .zero)
            map.aside = by
            XCTAssertEqual(map.wordsFade, status == .running(3))
            XCTAssertEqual(map.wordsMove, status == .running(3) ? .zero : by)
        }
        map.busStatus = .running(3)
        map.busesStale = true
        XCTAssertFalse(map.wordsFade, "the count stays with a message beside it")
        XCTAssertEqual(map.wordsMove, by)
    }

    func testAnOldEmptyListOfBusesDoesNotSayNoneAreRunning() async {
        let bus = #"{"id":"b1","lat":1.3,"lon":103.77}"#
        map.choose("D1")
        for (available, stale, buses, says) in [
            (true, false, "", "No D1 buses running right now."), (true, true, "", "Bus positions may be out of date"),
            (true, true, bus, "1 bus on D1"), (false, false, "", "Live buses aren't available right now."),
        ] {
            FakeServer.reply(
                "GET /api/buses", .init(body: #"{"svc":"D1","available":\#(available),"stale":\#(stale),"buses":[\#(buses)]}"#))
            await map.refreshBuses()
            XCTAssertEqual(map.busStatus?.text("D1"), says)
            XCTAssertEqual(map.busesStale, stale && !buses.isEmpty, "the words below a count")
        }
    }

    func testEveryBoardIsAskedForWithTheServicesThatHaveStopped() async throws {
        let api = Api(token: "first-token")
        _ = try? await api.nearby(lat: nil, lon: nil)
        _ = try? await api.pinnedStops(["COM3"], lat: nil, lon: nil)
        for line in [arrivals, "GET /api/me/nearby", FakeServer.stops] {
            let query = try XCTUnwrap(FakeServer.asked(line).last?.query, line)
            XCTAssertTrue(query.split(separator: "&").contains("stopped=1"), "\(line): \(query)")
        }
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

    func testATabLeftAndComeBackToKeepsWhereTheWordsAre() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let (tab, seen) = (Tabs(), Seen())
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: TwoTabs(map: map, tab: tab, seen: seen))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        map.choose("D2")
        map.busStatus = .noneRunning
        await FakeServer.until("the words are measured") { seen.place.box.width > 0 && seen.place.count > 0 }
        let before = seen.place
        tab.open = 1
        await FakeServer.until("the map's tab is gone") { seen.left == 1 }
        tab.open = 0
        await FakeServer.until("the map's tab is back") { seen.came == 2 }
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(seen.place, before)
        map.busStatus = nil
        await FakeServer.until("nothing said covers nothing") { seen.place == MapWords.Place() }
    }
}

@MainActor @Observable private final class Tabs { var open = 0 }

@MainActor private final class Seen {
    var place = MapWords.Place()
    var came = 0
    var left = 0
}

private struct TwoTabs: View {
    let map: MapModel
    @Bindable var tab: Tabs
    let seen: Seen
    @State private var placed = MapWords.Place()

    var body: some View {
        TabView(selection: $tab.open) {
            VStack { if map.saysAnything { MapWords(map: map, placed: $placed) } }
                .onChange(of: placed.now(map), initial: true) { seen.place = placed.now(map) }
                .onAppear { seen.came += 1 }
                .onDisappear { seen.left += 1 }
                .tabItem { Text(verbatim: "1") }
                .tag(0)
            Text(verbatim: "2").tabItem { Text(verbatim: "2") }.tag(1)
        }
    }
}
