import MapLibre
import XCTest

@testable import Terminus

private final class StillSaysPan: MLNMapView {
    var moves: [(at: CLLocationCoordinate2D, zoom: Double)] = []

    override func setCenter(
        _ at: CLLocationCoordinate2D, zoomLevel: Double, direction: CLLocationDirection, animated: Bool, completionHandler: (() -> Void)?
    ) {
        moves.append((at, zoomLevel))
        delegate?.mapView?(self, regionWillChangeWith: .gesturePan, animated: animated)
    }
}

@MainActor final class MapLayersTests: XCTestCase {
    private func sRGB(_ color: UIColor?) -> [Double] {
        var (r, g, b, a): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
        guard let color, color.getRed(&r, green: &g, blue: &b, alpha: &a) else { return [] }
        return [r, g, b, a].map { (Double($0) * 255).rounded() }
    }

    private func withStyle(_ body: @MainActor (MLNMapView) async throws -> Void) async throws {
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
        try await body(view)
    }

    private func check(dark: Bool) async throws { try await withStyle { try check($0, dark: dark) } }

    private func check(_ view: MLNMapView, dark: Bool) throws {
        let style = try XCTUnwrap(view.style)
        let c = CampusMapView.Coordinator(map: MapModel(), campus: CampusMap(stops: [], routes: [:], core: []))
        c.view = view
        c.dark = dark
        c.mapView(view, didFinishLoading: style)

        let drawn = style.layers.map(\.identifier).drop { $0 != "route-casing" }
        XCTAssertEqual(
            Array(drawn),
            [
                "route-casing", "routes", "route-on", "stretch-casing", "stretch", "stops", "stop-names", "stop-marks", "stop-on",
                "stop-on-dot", "me-halo", "me", "bus-on", "buses", "bus-heading", "stop-on-name",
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
        let ring = try XCTUnwrap(style.layer(withIdentifier: "stop-on") as? MLNCircleStyleLayer)
        XCTAssertEqual(sRGB(ring.circleColor.constantValue as? UIColor), dark ? [0xFB, 0x92, 0x3C, 255] : [0xC2, 0x41, 0x0C, 255])
        let stretchCasing = try XCTUnwrap(style.layer(withIdentifier: "stretch-casing") as? MLNLineStyleLayer)
        XCTAssertEqual(try XCTUnwrap(stretchCasing.lineOpacity.constantValue as? Double), dark ? 1 : 0.6, accuracy: 0.001)
        for name in ["stop-mark", "bus-on", "heading", "bus"] { XCTAssertNotNil(style.image(forName: name), name) }
    }

    func testTheMapsLayersAreInOrderAndInTheIPhonesLook() async throws {
        try await check(dark: false)
        try await check(dark: true)
    }

    func testANewerCampusIsDrawnOnTheOpenMap() async throws {
        func campus(_ stop: String, _ svc: String) -> CampusMap {
            CampusMap(
                stops: [MapStop(code: stop, name: stop, lat: 1.29, lon: 103.77, services: [svc])],
                routes: [svc: MapRoute(svc: svc, color: "#e53935", line: [[103.77, 1.29], [103.78, 1.30]])], core: [stop])
        }
        try await withStyle { view in
            view.setCenter(CLLocationCoordinate2D(latitude: 1.29, longitude: 103.77), zoomLevel: 15, animated: false)
            @MainActor func drawn(_ id: String, _ key: String) -> Set<String> {
                let features = (view.style?.source(withIdentifier: id) as? MLNShapeSource)?.features(matching: nil) ?? []
                return Set(features.compactMap { $0.attribute(forKey: key) as? String })
            }
            @MainActor func draws(_ stop: String, _ svc: String) async {
                @MainActor func all() -> [Set<String>] { [drawn("routes", "svc"), drawn("stops", "code"), drawn("stop-labels", "code")] }
                for _ in 0..<500 where all() != [[svc], [stop], [stop]] { try? await Task.sleep(for: .milliseconds(10)) }
                XCTAssertEqual(all(), [[svc], [stop], [stop]])
            }
            let c = CampusMapView.Coordinator(map: MapModel(), campus: campus("COM3", "D1"))
            c.view = view
            c.mapView(view, didFinishLoading: try XCTUnwrap(view.style))
            let style = try XCTUnwrap(view.style)
            style.removeLayer(try XCTUnwrap(style.layer(withIdentifier: "stop-names")))
            await draws("COM3", "D1")
            c.campus = campus("PGP", "D2")
            c.apply()
            await draws("PGP", "D2")
        }
    }

    func testTheOpenStopIsMarkedUntilAnotherIsOpenedOrItsSheetCloses() async throws {
        let stops = ["UTOWN", "PGP"].map { MapStop(code: $0, name: $0, lat: 1.3, lon: 103.77, services: ["D2"]) }
        try await withStyle { view in
            let map = MapModel()
            let c = CampusMapView.Coordinator(map: map, campus: CampusMap(stops: stops, routes: [:], core: []))
            c.view = view
            c.mapView(view, didFinishLoading: try XCTUnwrap(view.style))
            func marks(_ code: String, line: UInt = #line) {
                for id in ["stop-on", "stop-on-dot", "stop-on-name", "stop-names"] {
                    let predicate = (view.style?.layer(withIdentifier: id) as? MLNVectorStyleLayer)?.predicate
                    XCTAssertEqual(predicate?.predicateFormat, "code \(id == "stop-names" ? "!=" : "==") \"\(code)\"", id, line: line)
                }
            }
            marks("")
            map.showStop("UTOWN")
            c.apply()
            marks("UTOWN")
            map.choose("D2")
            c.apply()
            marks("UTOWN")
            map.showStop("PGP")
            c.apply()
            marks("PGP")
            map.closeSheet()
            c.apply()
            marks("")
        }
    }

    func testALineChosenWithAStopOpenLeavesRoomForTheNameOfThatStop() async throws {
        let map = MapModel()
        let utown = MapStop(code: "UTOWN", name: "UTown", lat: 1.3042, lon: 103.7745, services: ["D2"])
        let route = MapRoute(svc: "D2", color: "#8e44ad", line: [[103.7735, 1.298], [103.7755, 1.3042]])
        let c = CampusMapView.Coordinator(map: map, campus: CampusMap(stops: [utown], routes: ["D2": route], core: ["UTOWN"]))
        let view = StillSaysPan(frame: CGRect(x: 0, y: 0, width: 390, height: 784))
        view.delegate = c
        c.view = view
        c.still = true
        c.resized()
        map.showStop("UTOWN")
        map.choose("D2")
        for (width, yields) in [(116.0, false), (300, true)] {
            c.cover = MapCover(top: 95, notes: CGSize(width: width, height: 41), sheet: 580, buttons: false)
            c.follow()
            let area = c.cover.area(view.bounds.size, credit: view.attributionButton.bounds.size)
            let to = try XCTUnwrap(view.moves.last)
            let want = area.beside(c.cover.count(view.bounds.size), from: MapCamera(lat: 1.3, lon: 103.77, zoom: 13), mark: Marked(utown)) {
                $0.fit(route.bounds, minZoom: view.minimumZoomLevel, mark: Marked(utown))
            }
            XCTAssertEqual(to.at.latitude, try XCTUnwrap(want.to).lat, accuracy: 1e-6)
            XCTAssertEqual(to.at.longitude, try XCTUnwrap(want.to).lon, accuracy: 1e-6)
            XCTAssertNotEqual(to.at.latitude, area.fit(route.bounds, minZoom: view.minimumZoomLevel).lat, accuracy: 1e-6)
            for _ in 0..<100 where map.countYields != yields { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertEqual(want.countYields, yields)
            XCTAssertEqual(map.countYields, yields, "a count \(width) wide")
        }
        c.mapView(view, regionWillChangeWith: .gesturePan, animated: false)
        c.follow()
        for _ in 0..<100 where map.countYields { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertFalse(map.countYields, "back once the rider moves the map")
        map.choose(nil)
    }

    func testOnlyTheRidersOwnPanStopsTheMapFollowingTheStop() {
        let map = MapModel()
        let stops = [
            MapStop(code: "UTOWN", name: "UTown", lat: 1.3036, lon: 103.7744, services: ["D2"]),
            MapStop(code: "PGP", name: "PGP", lat: 1.2917, lon: 103.7804, services: ["D2"]),
        ]
        let c = CampusMapView.Coordinator(map: map, campus: CampusMap(stops: stops, routes: [:], core: ["UTOWN", "PGP"]))
        let view = StillSaysPan(frame: CGRect(x: 0, y: 0, width: 390, height: 700))
        view.delegate = c
        c.view = view
        c.still = true
        c.resized()
        XCTAssertEqual(map.aim, .campus)
        map.showStop("UTOWN")
        c.cover = MapCover(top: 80, sheet: 200)
        c.follow()
        XCTAssertEqual(map.aim, .stop("UTOWN", close: true))
        c.cover = MapCover(top: 80, sheet: 420)
        let before = view.moves.count
        c.follow()
        XCTAssertEqual(map.aim, .stop("UTOWN", close: true))
        XCTAssertGreaterThan(view.moves.count, before)

        c.mapView(view, regionWillChangeWith: .gesturePan, animated: false)
        XCTAssertNil(map.aim)
        let moved = view.moves.count
        c.cover = MapCover(top: 80, sheet: 200)
        c.follow()
        XCTAssertEqual(view.moves.count, moved)
    }
}
