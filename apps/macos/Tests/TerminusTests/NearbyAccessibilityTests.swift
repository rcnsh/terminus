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

    private final class Found: @unchecked Sendable {
        var elements: [Element] = []
        var done = false
    }

    private let stops = Snapshots.nearbySample(at: parseISODate("2026-11-04T03:55:00Z")!, zh: false)

    @Test func oneLine() throws {
        let elements = tree(width: 336)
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

    @Test func stacked() throws {
        let width: CGFloat = 200
        #expect(NearbyLayout(stops, rowWidth: width - 20).stacks)
        let rows = try check(tree(width: width))
        #expect(
            rows.first { $0.label.hasPrefix("Bus D2, ") }?.label
                == "Bus D2, via PGP, 2 minutes, live, then 14 minutes, then about 26 minutes"
        )
    }

    @Test(arguments: [nil, "D1"] as [String?])
    func aStartThatPicksItsServiceCanBePressed(picked: String?) throws {
        let now = parseISODate("2026-08-27T15:50:00Z")!
        let file = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../../fixtures/answers/nearby-night.json")
        let stop = try #require(try JSONDecoder().decode(NearbyReply.self, from: Data(contentsOf: file)).stops.first)
        let list = StartsList(
            starts: stop.starts, rows: stop.board, now: now, alone: true, pick: .init(svc: picked, help: { $0.svc }, choose: { _ in })
        ) { Text($0.svc) }
        let rows = tree(list, width: 336).filter { $0.label.hasPrefix("Bus ") }
        #expect(rows.count == stop.board.count, "each row one element")
        #expect(rows.allSatisfy { $0.role == "AXButton" && $0.children == 0 })
        #expect(rows.allSatisfy { $0.actions.contains("AXPress") }, "\(rows.map(\.actions))")
        #expect(rows.first?.label.contains("Tomorrow") == true)
    }

    @Test func withNoAnswerSinceTheTimesCountDownAndThenThereAreNone() throws {
        func said(_ age: TimeInterval) throws -> [String] {
            let rows = tree(NearbyList(stops: stops, got: ServerClock.now.addingTimeInterval(-age)), width: 336)
            return rows.map(\.label).filter { $0.hasPrefix("Bus D2, ") }
        }
        #expect(try said(20) == ["Bus D2, via PGP, 2 minutes, live, then 14 minutes, then about 26 minutes"])
        #expect(try said(70) == ["Bus D2, via PGP, about 1 minute, then about 13 minutes, then about 25 minutes"])
        #expect(try said(4 * 60 + 5) == ["Bus D2, via PGP, about 10 minutes, then about 22 minutes"])
        #expect(try said(3_600) == ["Bus D2, via PGP, No live times"])
        let got = parseISODate("2026-08-27T15:50:00Z")!
        let stopped = BoardRow(svc: "D1", etaS: nil, quality: "ended", runs: false, resumesAt: "2026-08-27T23:15:00.000Z")
        func at(_ iso: String) -> [String] {
            let row = stopped.aged(got: got, now: parseISODate(iso)!)
            return [row.running ? "running" : "stopped", row.quality]
        }
        #expect(at("2026-08-27T23:14:00Z") == ["stopped", "ended"])
        #expect(at("2026-08-27T23:15:00Z") == ["running", "unknown"], "its first bus is due and nothing says where")
    }

    @Test func aStopsCardOffersEveryServiceWhenSomeHaveNoTimeAndTheRestHaveStopped() throws {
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
        let buttons = tree(card, width: 320).filter { $0.role == "AXButton" }.map(\.label)
        #expect(buttons.contains("D1: No time yet"), "\(buttons)")
        #expect(buttons.contains("K: No live times"), "\(buttons)")
        #expect(buttons.contains { $0.hasPrefix("Bus R1, ") }, "\(buttons)")
        #expect(!tree(card, width: 320).contains { $0.text == "No buses due" })
    }

    private func starts(_ note: String? = nil) -> Starts {
        let days = [Starts.Day(label: "Tomorrow", until: nil)]
        return Starts(
            heading: "Service starts", words: [.init(from: .distantPast, title: "1 service starts later", days: days)], note: note)
    }
    private let later = BoardRow(svc: "R1", etaS: nil, quality: "unknown", runs: false, resumesAt: "2126-08-27T23:15:00.000Z")

    @Test func aStartListSaysWhatItLacksAndWhetherItIsOpen() throws {
        let list = StartsList(starts: starts("No live data for some services"), rows: [later], now: .now, alone: false) { Text($0.svc) }
        func more(_ open: Bool) throws -> Element {
            let all = tree(list.environment(\.startsOpen, open), width: 320)
            #expect(all.contains { $0.text == "No live data for some services" })
            #expect(all.contains { $0.label.hasPrefix("Bus R1, ") } == open)
            return try #require(all.first { $0.label == "1 service starts later" })
        }
        #expect(try more(false).value == "Collapsed")
        #expect(try more(true).value == "Expanded")
    }

    @Test func withTheFeedDownEveryServiceIsStillListed() throws {
        let running = ["D1", "D2"].map { BoardRow(svc: $0, etaS: nil, quality: "unknown", runs: true) }
        func popover(_ board: [BoardRow], available: Bool, _ starts: Starts?) throws -> [String] {
            let json = #"{"stop":{"code":"UTOWN","name":"UTown"},"available":\#(available),"board":[]}"#
            var stop = try JSONDecoder().decode(NearbyStop.self, from: Data(json.utf8))
            (stop.board, stop.starts) = (board, starts)
            return tree(NearbyList(stops: [stop], got: nil), width: 336).map(\.text)
        }
        let evening = try popover(running + [later], available: false, starts())
        #expect(evening.contains("No live data") && evening.contains("1 service starts later"), "\(evening)")
        for svc in ["D1", "D2"] {
            #expect(evening.contains { $0.hasPrefix("Bus \(svc), ") && $0.hasSuffix("No live times") }, "\(evening)")
        }
        #expect(try popover([later], available: true, nil).contains("Nothing due"), "an older server sends no start times")

        let stop = MapStop(code: "UTOWN", name: "UTown", lat: 1.3, lon: 103.77, services: ["R1"])
        let map = MapModel()
        map.board = StopBoard(available: false, rows: [later], starts: starts())
        let card = StopCard(
            stop: stop, map: map, campus: CampusMap(stops: [stop], routes: [:], core: ["UTOWN"]), app: AppModel(snapshot: true))
        let said = tree(card, width: 320).map(\.text)
        #expect(said.contains("No times right now") && said.contains { $0.hasPrefix("Bus R1, ") }, "\(said)")
    }

    @Test func aBusThatEndsHereSaysSoUntilItHasGone() throws {
        let ending = BoardRow(
            svc: "D2", etaS: 120, quality: "live", later: [.init(etaS: 900, quality: "live", eta: "15 min")], eta: "2 min", dest: "to PGP",
            destPlace: "PGP", ends: true)
        let got = Date.now
        #expect(NearbyBoard.dest(ending.aged(got: got, now: got.addingTimeInterval(90))).lead == "Ends here")
        #expect(NearbyBoard.dest(ending.aged(got: got, now: got.addingTimeInterval(300))).place == "PGP", "the next one goes on")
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

    private func tree(width: CGFloat) -> [Element] { tree(NearbyList(stops: stops, got: nil), width: width) }

    private func tree(_ view: some View, width: CGFloat) -> [Element] {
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
        defer { window.close() }
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        let found = Found()
        let pid = getpid()
        Thread.detachNewThread {
            func attr(_ e: AXUIElement, _ a: String) -> AnyObject? {
                var v: AnyObject?
                return AXUIElementCopyAttributeValue(e, a as CFString, &v) == .success ? v : nil
            }
            func walk(_ e: AXUIElement, into elements: inout [Element]) {
                let children = attr(e, kAXChildrenAttribute) as? [AXUIElement] ?? []
                var actions: CFArray?
                AXUIElementCopyActionNames(e, &actions)
                elements.append(
                    Element(
                        role: attr(e, kAXRoleAttribute) as? String ?? "", label: attr(e, kAXDescriptionAttribute) as? String ?? "",
                        value: attr(e, kAXValueAttribute) as? String ?? "", children: children.count,
                        actions: actions as? [String] ?? []))
                for child in children { walk(child, into: &elements) }
            }
            let app = AXUIElementCreateApplication(pid)
            _ = attr(app, kAXWindowsAttribute)
            var before: [Element] = []
            for _ in 0..<60 {
                Thread.sleep(forTimeInterval: 0.3)
                let windows = attr(app, kAXWindowsAttribute) as? [AXUIElement] ?? []
                var now: [Element] = []
                if let ours = windows.first(where: { attr($0, kAXTitleAttribute) as? String == "nearby-accessibility" }) {
                    walk(ours, into: &now)
                }
                found.elements = now
                if !now.isEmpty, now == before { break }
                before = now
            }
            found.done = true
        }
        let deadline = Date().addingTimeInterval(20)
        while !found.done, Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
        return found.elements
    }
}
