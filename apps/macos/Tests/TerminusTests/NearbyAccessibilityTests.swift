import AppKit
import ApplicationServices
import SwiftUI
import Testing

@testable import Terminus

@MainActor @Suite(.enabled(if: AXIsProcessTrusted()), .serialized)
struct NearbyAccessibilityTests {
    struct Element: Equatable {
        let role: String
        let label: String
        let value: String
        let children: Int
        let actions: [String]
        var text: String { label.isEmpty ? value : label }
    }

    private let stops = Snapshots.nearbySample(at: parseISODate("2026-11-04T03:55:00Z")!, zh: false)

    @Test func oneLine() async throws {
        let elements = try await tree(width: 336)
        let rows = try check(elements)
        for svc in ["D2", "BTC1"] {
            let label = try #require(rows.first { $0.label.hasPrefix("Bus \(svc), ") }).label
            #expect(!label.contains("catch"), "\(label)")
            #expect(label.contains("about"), "\(label)")
            #expect(label.contains("minute"), "\(label)")
            #expect(!label.contains("~"), "\(label)")
            #expect(label.range(of: #"\bmin\b"#, options: .regularExpression) == nil, "\(label)")
        }
        let d2 = try #require(rows.first { $0.label.hasPrefix("Bus D2, ") }).label
        #expect(d2 == "Bus D2, via PGP, 2 minutes, live, then 14 minutes, then about 26 minutes")
    }

    @Test func stacked() async throws {
        let width: CGFloat = 200
        #expect(NearbyLayout(stops, rowWidth: width - 20).stacks)
        let rows = try check(await tree(width: width))
        #expect(
            rows.first { $0.label.hasPrefix("Bus D2, ") }?.label
                == "Bus D2, via PGP, 2 minutes, live, then 14 minutes, then about 26 minutes"
        )
    }

    @Test(arguments: [nil, "D1"] as [String?])
    func aStartThatPicksItsServiceCanBePressed(picked: String?) async throws {
        let now = parseISODate("2026-08-27T15:50:00Z")!
        let file = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../../fixtures/answers/nearby-night.json")
        let stop = try #require(try JSONDecoder().decode(NearbyReply.self, from: Data(contentsOf: file)).stops.first)
        let list = StartsList(
            starts: stop.starts, rows: stop.board, now: now, alone: true, pick: .init(svc: picked, help: { $0.svc }, choose: { _ in })
        ) { Text($0.svc) }
        let rows = try await tree(list, width: 336).filter { $0.label.hasPrefix("Bus ") }
        #expect(rows.count == stop.board.count, "each row one element")
        #expect(rows.allSatisfy { $0.role == "AXButton" && $0.children == 0 })
        #expect(rows.allSatisfy { $0.actions.contains("AXPress") }, "\(rows.map(\.actions))")
        #expect(rows.first?.label.contains("Tomorrow") == true)
    }

    @Test func withNoAnswerSinceTheTimesCountDownAndThenThereAreNone() async throws {
        func said(_ age: TimeInterval) async throws -> [String] {
            let list = NearbyList(stops: stops, got: ServerClock.now.addingTimeInterval(-age), oldS: AppModel.nearbyOldS(lowPower: false))
            let rows = try await tree(list, width: 336)
            return rows.map(\.label).filter { $0.hasPrefix("Bus D2, ") }
        }
        #expect(try await said(20) == ["Bus D2, via PGP, 2 minutes, live, then 14 minutes, then about 26 minutes"])
        #expect(try await said(80) == ["Bus D2, via PGP, about 1 minute, then about 13 minutes, then about 25 minutes"])
        #expect(try await said(4 * 60 + 5) == ["Bus D2, via PGP, about 10 minutes, then about 22 minutes"])
        #expect(try await said(3_600) == ["Bus D2, via PGP, No live times"])
        let got = parseISODate("2026-08-27T15:50:00Z")!
        let stopped = BoardRow(svc: "D1", etaS: nil, quality: "ended", runs: false, resumesAt: "2026-08-27T23:15:00.000Z")
        func at(_ iso: String) -> [String] {
            let row = stopped.aged(got: got, now: parseISODate(iso)!, old: AppModel.nearbyOldS(lowPower: false))
            return [row.running ? "running" : "stopped", row.quality]
        }
        #expect(at("2026-08-27T23:14:00Z") == ["stopped", "ended"])
        #expect(at("2026-08-27T23:15:00Z") == ["running", "unknown"], "its first bus is due and nothing says where")
    }

    @Test func aStopsCardWithNoConnectionKeepsWhenAClosedServiceStarts() async throws {
        let stop = MapStop(code: "YIH", name: "YIH", lat: 1.2988, lon: 103.7745, services: ["D1", "K"])
        let map = MapModel()
        let data = #"""
            {"available": true, "board": [
              {"svc": "D1", "etaS": null, "quality": "scheduled", "running": true,
               "offHours": [{"from": "2026-08-27T15:00:00.000Z", "until": "2126-08-27T23:15:00.000Z"}]},
              {"svc": "K", "etaS": 240, "eta": "4 min", "quality": "live", "running": true, "offHours": []}],
             "starts": {"heading": "Service starts", "words": [
              {"from": "2026-08-27T15:00:00.000Z", "title": "1 service starts later", "days": [{"label": "Later", "until": null}]}]}}
            """#
        map.board = StopBoard.parse(Data(data.utf8))
        map.boardFailed = true
        let campus = CampusMap(stops: [stop], routes: [:], core: ["YIH"])
        let card = StopCard(stop: stop, map: map, campus: campus, app: AppModel(snapshot: true)).environment(\.startsOpen, true)
        let buttons = try await tree(card, width: 320).filter { $0.role == "AXButton" }.map(\.label)
        #expect(buttons.contains { $0.hasPrefix("Bus D1, ") }, "\(buttons)")
        #expect(!buttons.contains { $0.contains("4 min") }, "\(buttons)")
        #expect(
            buttons.filter { $0.contains("D1") }.count == 1 && buttons.contains { $0.contains("K") },
            "listed or offered, never both: \(buttons)")
    }

    @Test func aStopsListStaysOpenOrFoldedWhileItsTimesAreLostAndComeBack() async throws {
        let stop = MapStop(code: "YIH", name: "YIH", lat: 1.2988, lon: 103.7745, services: ["D1", "R1"])
        let map = MapModel()
        let running = BoardRow(svc: "D1", etaS: 240, quality: "live", runs: true)
        map.board = StopBoard(available: true, rows: [running, later], starts: starts())
        let campus = CampusMap(stops: [stop], routes: [:], core: ["YIH"])
        let window = show(StopCard(stop: stop, map: map, campus: campus, app: AppModel(snapshot: true)), width: 320)
        defer { window.close() }
        func list() async throws -> [String] {
            let all = try await settled(window)
            let more = try #require(all.first { $0.label == "1 service starts later" })
            return [more.value] + all.filter { $0.label.hasPrefix("Bus R1, ") }.map { _ in "R1" }
        }
        #expect(try await list() == ["Collapsed"])
        map.boardFailed = true
        #expect(try await list() == ["Collapsed"])
        #expect(OnScreen.press("1 service starts later", in: window))
        #expect(try await list() == ["Expanded", "R1"])
        map.boardFailed = false
        #expect(try await list() == ["Expanded", "R1"])
        map.boardFailed = true
        #expect(try await list() == ["Expanded", "R1"])
    }

    @Test func aServiceClosedByItsHoursAloneIsInDoubtAndOneReadAsStoppedIsNot() throws {
        let night = OffHours(from: "2026-08-27T15:00:00.000Z", until: "2026-08-27T23:15:00.000Z")
        let now = parseISODate("2026-08-27T15:10:00Z")!
        let open = BoardRow(svc: "D1", etaS: 120, quality: "live", eta: "2 min", runs: true, hours: [night])
        let closed = try #require([open].split(at: now).stopped.first)
        #expect([closed.quality, closed.resumesAt] == ["unknown", night.until])
        #expect(closed.etaS == nil && closed.eta == nil)
        let read = BoardRow(svc: "D1", etaS: nil, quality: "ended", runs: false, resumesAt: night.until, hours: [night])
        #expect(try #require([read].split(at: now).stopped.first).quality == "ended")
    }

    @Test func aStopsCardOffersEveryServiceWhenSomeHaveNoTimeAndTheRestHaveStopped() async throws {
        let stop = MapStop(code: "YIH", name: "YIH", lat: 1.2988, lon: 103.7745, services: ["D1", "K", "R1"])
        let map = MapModel()
        map.board = StopBoard(
            available: true,
            rows: [
                BoardRow(svc: "D1", etaS: nil, quality: "scheduled", runs: true),
                BoardRow(svc: "K", etaS: nil, quality: "unknown", runs: true),
                BoardRow(svc: "R1", etaS: nil, quality: "ended", runs: false, resumesAt: "2126-08-27T23:15:00.000Z"),
            ],
            starts: Starts(
                heading: "Service starts",
                words: [.init(from: .distantPast, title: "1 service finished for today", days: [.init(label: "Tomorrow", until: nil)])]))
        let campus = CampusMap(stops: [stop], routes: [:], core: ["YIH"])
        let card = StopCard(stop: stop, map: map, campus: campus, app: AppModel(snapshot: true)).environment(\.startsOpen, true)
        let elements = try await tree(card, width: 320)
        let buttons = elements.filter { $0.role == "AXButton" }.map(\.label)
        #expect(buttons.contains("D1: No time yet"), "\(buttons)")
        #expect(buttons.contains("K: No live times"), "\(buttons)")
        #expect(buttons.contains { $0.hasPrefix("Bus R1, ") }, "\(buttons)")
        #expect(!elements.contains { $0.text == "No buses due" })
    }

    private func starts(_ note: String? = nil) -> Starts {
        let days = [Starts.Day(label: "Tomorrow", until: nil)]
        return Starts(
            heading: "Service starts", words: [.init(from: .distantPast, title: "1 service starts later", days: days)], note: note)
    }
    private let later = BoardRow(svc: "R1", etaS: nil, quality: "unknown", runs: false, resumesAt: "2126-08-27T23:15:00.000Z")

    @Test func aStartListSaysWhatItLacksAndWhetherItIsOpen() async throws {
        let list = StartsList(starts: starts("No live data for some services"), rows: [later], now: .now, alone: false) { Text($0.svc) }
        func more(_ open: Bool) async throws -> Element {
            let all = try await tree(list.environment(\.startsOpen, open), width: 320)
            #expect(all.contains { $0.text == "No live data for some services" })
            #expect(all.contains { $0.label.hasPrefix("Bus R1, ") } == open)
            return try #require(all.first { $0.label == "1 service starts later" })
        }
        #expect(try await more(false).value == "Collapsed")
        #expect(try await more(true).value == "Expanded")
    }

    @Test func withTheFeedDownEveryServiceIsStillListed() async throws {
        let running = ["D1", "D2"].map { BoardRow(svc: $0, etaS: nil, quality: "unknown", runs: true) }
        func popover(_ board: [BoardRow], available: Bool, _ starts: Starts?) async throws -> [String] {
            let json = #"{"stop":{"code":"UTOWN","name":"UTown"},"available":\#(available),"board":[]}"#
            var stop = try JSONDecoder().decode(NearbyStop.self, from: Data(json.utf8))
            (stop.board, stop.starts) = (board, starts)
            return try await tree(NearbyList(stops: [stop], got: nil), width: 336).map(\.text)
        }
        let evening = try await popover(running + [later], available: false, starts())
        #expect(evening.contains("No live data") && evening.contains("1 service starts later"), "\(evening)")
        for svc in ["D1", "D2"] {
            #expect(evening.contains { $0.hasPrefix("Bus \(svc), ") && $0.hasSuffix("No live times") }, "\(evening)")
        }
        #expect(try await popover([later], available: true, nil).contains("Nothing due"), "an older server sends no start times")
        let night = try await popover([later], available: true, starts())
        #expect(!night.contains("Nothing due") && night.contains { $0.hasPrefix("Bus R1, ") }, "\(night)")

        let stop = MapStop(code: "UTOWN", name: "UTown", lat: 1.3, lon: 103.77, services: ["R1"])
        let map = MapModel()
        map.board = StopBoard(available: false, rows: [later], starts: starts())
        let card = StopCard(
            stop: stop, map: map, campus: CampusMap(stops: [stop], routes: [:], core: ["UTOWN"]), app: AppModel(snapshot: true))
        let said = try await tree(card, width: 320).map(\.text)
        #expect(said.contains("No times right now") && said.contains { $0.hasPrefix("Bus R1, ") }, "\(said)")
    }

    @Test func aBusThatEndsHereSaysSoUntilItHasGone() throws {
        let ending = BoardRow(
            svc: "D2", etaS: 120, quality: "live", later: [.init(etaS: 900, quality: "live", eta: "15 min")], eta: "2 min", dest: "to PGP",
            destPlace: "PGP", ends: true)
        let got = Date.now
        func dest(_ s: TimeInterval) -> (lead: String, place: String?, trail: String) {
            NearbyBoard.dest(ending.aged(got: got, now: got.addingTimeInterval(s), old: 60))
        }
        #expect(dest(90).lead == "Ends here")
        #expect(dest(300).place == "PGP", "the next one goes on")
        func image(_ row: BoardRow) throws -> Data {
            let stop = MapStop(code: "UTOWN", name: "UTown", lat: 1.3, lon: 103.77, services: ["D2"])
            let map = MapModel()
            map.board = StopBoard(available: true, rows: [row], starts: nil)
            let campus = CampusMap(stops: [stop], routes: [:], core: ["UTOWN"])
            let card = StopCard(stop: stop, map: map, campus: campus, app: AppModel(snapshot: true)).frame(width: 320)
            return try #require(ImageRenderer(content: card).nsImage?.tiffRepresentation)
        }
        var on = ending
        on.ends = false
        #expect(try image(ending) != image(on))
    }

    private func check(_ elements: [Element]) throws -> [Element] {
        let board = stops.flatMap(\.board)
        let rows = elements.filter { e in
            board.contains { e.label.hasPrefix("Bus \($0.svc), ") || e.label.hasPrefix("Public bus \($0.svc), ") }
        }
        #expect(rows.count == board.count, "each row one element")
        #expect(rows.allSatisfy { $0.children == 0 }, "nothing inside a row is an element of its own")
        #expect(!elements.contains { $0.role == "AXRadioGroup" }, "minutes only: no switch to clock times")
        #expect(!rows.contains { $0.label.contains(", in ") }, "no clock time's wait: \(rows.map(\.label))")
        let heads = ["Next", "Then", "After"].map { $0.uppercased() }
        #expect(!elements.contains { heads.contains($0.text) }, "the heading isn't read")
        let texts = elements.map(\.text)
        let com3 = try #require(texts.firstIndex(of: "COM 3"))
        let clb = try #require(texts.firstIndex(of: "CLB"))
        let at = { (svc: String) in texts.firstIndex { $0.hasPrefix("Bus \(svc), ") || $0.hasPrefix("Public bus \(svc), ") } ?? -1 }
        #expect(com3 < at("D2") && at("D2") < at("D1") && at("95") < clb && clb < at("A1") && at("A1") < at("BTC1"))
        let foot = try #require(texts.firstIndex { $0.hasPrefix("~ is an estimate") })
        #expect(foot > at("BTC1") && texts.lastIndex { $0.hasPrefix("~ is an estimate") } == texts.count - 1)
        return rows
    }

    private func tree(width: CGFloat) async throws -> [Element] { try await tree(NearbyList(stops: stops, got: nil), width: width) }

    private func tree(_ view: some View, width: CGFloat) async throws -> [Element] {
        let window = show(view, width: width)
        defer { window.close() }
        return try await settled(window)
    }

    private func show(_ view: some View, width: CGFloat) -> NSWindow {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        app.finishLaunching()
        let host = NSHostingView(rootView: view.frame(width: width))
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: width, height: 1400), styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.title = "nearby-accessibility"
        window.contentView = host
        window.orderFrontRegardless()
        return window
    }

    private func settled(_ window: NSWindow) async throws -> [Element] {
        _ = OnScreen.window(window.title)
        let deadline = Date().addingTimeInterval(20)
        var before: [Element] = []
        while Date() < deadline {
            try await Task.sleep(for: .milliseconds(300))
            let now = OnScreen.window(window.title).map(elements) ?? []
            if !now.isEmpty, now == before { return now }
            before = now
        }
        return before
    }

    private func elements(_ e: AXUIElement) -> [Element] {
        let children = OnScreen.children(e)
        var actions: CFArray?
        AXUIElementCopyActionNames(e, &actions)
        func text(_ name: String) -> String { OnScreen.attribute(e, name) as? String ?? "" }
        let own = Element(
            role: text(kAXRoleAttribute), label: text(kAXDescriptionAttribute), value: text(kAXValueAttribute), children: children.count,
            actions: actions as? [String] ?? [])
        return [own] + children.flatMap(elements)
    }
}
