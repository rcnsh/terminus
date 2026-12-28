import SwiftUI
import XCTest

@testable import Terminus

@MainActor
final class PaneBandsTests: XCTestCase {
    private var window: UIWindow?

    override func tearDown() async throws { window = nil }

    private func host(_ view: some View, bands: PaneBands) async throws -> UIView {
        let controller = UIHostingController(rootView: view.environment(\.paneBands, bands).ignoresSafeArea())
        let w = UIWindow(frame: CGRect(x: 0, y: 0, width: 800, height: 600))
        w.rootViewController = controller
        w.isHidden = false
        window = w
        try await settle()
        return controller.view
    }

    private func settle() async throws {
        window?.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(200))
    }

    func testAnEmptyPaneWithNoRoomKeepsItsBandAtTheTop() async throws {
        func end(width: CGFloat, height: CGFloat) async throws -> CGFloat {
            let bands = PaneBands()
            _ = try await host(
                VStack(spacing: 0) {
                    PaneEmpty(text: "Choose a stop").frame(width: width, height: height)
                    Spacer(minLength: 0)
                }, bands: bands)
            return bands.bottom
        }
        let roomy = try await end(width: 400, height: 500)
        XCTAssertGreaterThan(roomy, 0)
        let none = try await end(width: 48, height: 0)
        XCTAssertEqual(none, roomy)
    }

    func testScrollingAPaneThatStartsAtTheTopOfTheWindowLeavesTheBandsAlone() async throws {
        let bands = PaneBands()
        let view = try await host(
            ScrollView {
                VStack(spacing: 0) {
                    SkyBand { Color.clear.frame(height: 40) }
                    Color.clear.frame(height: 2_000)
                }
            }, bands: bands)
        let rest = bands.bottom
        XCTAssertGreaterThan(rest, 0)
        let scroll = try XCTUnwrap(find(view))
        scroll.contentOffset.y += 50
        try await settle()
        XCTAssertEqual(bands.bottom, rest)
    }

    private func find(_ view: UIView) -> UIScrollView? {
        (view as? UIScrollView) ?? view.subviews.lazy.compactMap(self.find).first
    }
}
