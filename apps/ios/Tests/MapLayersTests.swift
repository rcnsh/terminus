import MapLibre
import XCTest

@testable import Terminus

@MainActor final class MapLayersTests: XCTestCase {
    private func sRGB(_ color: UIColor?) -> [Double] {
        var (r, g, b, a): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
        guard let color, color.getRed(&r, green: &g, blue: &b, alpha: &a) else { return [] }
        return [r, g, b, a].map { (Double($0) * 255).rounded() }
    }

    private func check(dark: Bool) async throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("map-layers-\(UUID().uuidString).json")
        try Data(#"{"version":8,"sources":{},"layers":[{"id":"bg","type":"background","paint":{"background-color":"white"}}]}"#.utf8)
            .write(to: file)
        defer { try? FileManager.default.removeItem(at: file) }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let view = MLNMapView(frame: CGRect(x: 0, y: 0, width: 320, height: 480), styleURL: file)
        window.addSubview(view)
        window.isHidden = false
        defer { window.isHidden = true }
        for _ in 0..<500 where view.style == nil { try await Task.sleep(for: .milliseconds(10)) }
        let style = try XCTUnwrap(view.style)
        let c = CampusMapView.Coordinator(map: MapModel(), campus: CampusMap(stops: [], routes: [:], core: []))
        c.view = view
        c.dark = dark
        c.mapView(view, didFinishLoading: style)

        let drawn = style.layers.map(\.identifier).drop { $0 != "route-casing" }
        XCTAssertEqual(
            Array(drawn),
            [
                "route-casing", "routes", "route-on", "stretch-casing", "stretch", "stops", "stop-names", "stop-marks", "me-halo", "me",
                "bus-on", "buses", "bus-heading",
            ])
        XCTAssertNotNil(style.source(withIdentifier: "stop-labels"))
        for id in ["stop-names", "stop-marks"] {
            XCTAssertEqual((style.layer(withIdentifier: id) as? MLNVectorStyleLayer)?.sourceIdentifier, "stop-labels")
        }
        let edge: [Double] = dark ? [0x1A, 0x18, 0x16, 255] : [0x1C, 0x19, 0x17, 255]
        for id in ["route-casing", "stretch-casing"] {
            let casing = try XCTUnwrap(style.layer(withIdentifier: id) as? MLNLineStyleLayer)
            XCTAssertEqual(sRGB(casing.lineColor.constantValue as? UIColor), edge, "\(id), dark \(dark)")
        }
        let stretchCasing = try XCTUnwrap(style.layer(withIdentifier: "stretch-casing") as? MLNLineStyleLayer)
        XCTAssertEqual(try XCTUnwrap(stretchCasing.lineOpacity.constantValue as? Double), dark ? 1 : 0.6, accuracy: 0.001)
        for name in ["stop-mark", "bus-on", "heading", "bus"] { XCTAssertNotNil(style.image(forName: name), name) }
    }

    func testTheMapsLayersAreInOrderAndInTheIPhonesLook() async throws {
        try await check(dark: false)
        try await check(dark: true)
    }
}
