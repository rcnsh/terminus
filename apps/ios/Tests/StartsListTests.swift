import SwiftUI
import XCTest

@testable import Terminus

@MainActor final class StartsListTests: XCTestCase {
    private struct Said: Equatable {
        let id: String
        let label: String
        let value: String
        let isPicked: Bool
    }

    @Observable fileprivate final class Shown {
        var board: Board
        init(_ board: Board) { self.board = board }
    }

    private struct Page: View {
        let shown: Shown
        var body: some View { BusBoardCard(board: shown.board, failed: false, colors: [:]) { _ in } }
    }

    private let title = "1 service starts later"
    private let note = "No live data for some services"

    override func setUp() async throws {
        Lang.pref = "en"
        typealias Switch = @convention(c) (Int32) -> Void
        let library = dlopen("/usr/lib/libAccessibility.dylib", RTLD_NOW)
        let turnOn = try XCTUnwrap(dlsym(library, "_AXSSetAutomationEnabled"))
        unsafeBitCast(turnOn, to: Switch.self)(1)
    }

    private func board(_ code: String, available: Bool = true, note: String? = nil) throws -> Board {
        let json = """
            {"stop":{"code":"\(code)","name":"\(code)"},"available":\(available),"board":[
            {"svc":"D1","etaS":null,"quality":"unknown","running":true},
            {"svc":"R1","etaS":null,"quality":"unknown","running":false,"stopped":"ended","resumesAt":"2126-08-27T23:15:00.000Z"}]}
            """
        var board = try JSONDecoder().decode(Board.self, from: Data(json.utf8))
        let days = [Starts.Day(label: "Tomorrow", until: nil)]
        board.starts = Starts(heading: "Service starts", words: [.init(from: .distantPast, title: title, days: days)], note: note)
        board.got = ServerClock.now
        return board
    }

    private func drawn(_ view: some View, _ test: (UIView) async throws -> Void) async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: view)
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        try await test(window)
    }

    private func elements(_ of: NSObject) -> [NSObject] {
        let own = (of.accessibilityElements as? [NSObject]) ?? []
        let inside = own.isEmpty ? ((of as? UIView)?.subviews ?? []) : own
        return [of] + inside.flatMap(elements)
    }

    private func said(_ view: UIView) -> [Said] {
        elements(view).filter(\.isAccessibilityElement).map {
            Said(
                id: ($0 as? UIAccessibilityIdentification)?.accessibilityIdentifier ?? "", label: $0.accessibilityLabel ?? "",
                value: $0.accessibilityValue ?? "", isPicked: $0.accessibilityTraits.contains(.selected))
        }
    }

    private func more(_ view: UIView) -> Said? { said(view).first { $0.id == "starts.more" } }

    func testAStopsPageSaysWhatItLacksAndItsListClosesAtTheNextStop() async throws {
        let shown = Shown(try board("COM3", available: false, note: note))
        try await drawn(Page(shown: shown)) { view in
            await FakeServer.until("the list") { more(view) != nil }
            XCTAssertEqual(more(view)?.label, title)
            XCTAssertEqual(more(view)?.value, "Collapsed")
            let words = said(view).map(\.label)
            XCTAssertTrue(words.contains("Live times aren't available right now."), "\(words)")
            XCTAssertTrue(words.contains(note), "\(words)")
            XCTAssertTrue(words.contains { $0.hasPrefix("Bus D1") && $0.contains("No live times") }, "\(words)")
            let button = elements(view).first { ($0 as? UIAccessibilityIdentification)?.accessibilityIdentifier == "starts.more" }
            XCTAssertEqual(button?.accessibilityActivate(), true)
            await FakeServer.until("open") { more(view)?.value == "Expanded" }
            XCTAssertTrue(said(view).contains { $0.label.hasPrefix("Bus R1") })
            shown.board = try board("COM3-OPP")
            await FakeServer.until("closed at the stop across the road") { more(view)?.value == "Collapsed" }
        }
    }

    func testAStoppedServicePickedOnTheMapIsMarked() async throws {
        let starts = try XCTUnwrap(try board("COM3").starts)
        let rows = try board("COM3").rows.filter { !$0.running }
        for picked in ["R1", "D1"] {
            let list = StartsList(
                starts: starts, rows: rows, now: .now, alone: true, picked: .init(svc: picked, hex: { _ in "#123456" }),
                badge: { Text(verbatim: $0.svc) }, onRow: { _ in })
            try await drawn(list) { view in
                await FakeServer.until("its row") { said(view).contains { $0.id == "start-R1" } }
                XCTAssertEqual(said(view).first { $0.id == "start-R1" }?.isPicked, picked == "R1")
            }
        }
    }
}
