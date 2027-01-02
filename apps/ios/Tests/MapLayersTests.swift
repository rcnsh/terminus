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

    private func localStyle() throws -> URL {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("map-layers-\(UUID().uuidString).json")
        try Data(#"{"version":8,"sources":{},"layers":[{"id":"bg","type":"background","paint":{"background-color":"white"}}]}"#.utf8)
            .write(to: file)
        addTeardownBlock { try? FileManager.default.removeItem(at: file) }
        return file
    }

    private func withStyle(_ body: @MainActor (MLNMapView) async throws -> Void) async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let view = MLNMapView(frame: CGRect(x: 0, y: 0, width: 320, height: 480), styleURL: try localStyle())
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

    private func onTheMap(_ view: MLNMapView, _ stop: MapStop, line: [[Double]]) -> (MapModel, CampusMapView.Coordinator) {
        let map = MapModel()
        let route = MapRoute(svc: "D2", color: "#8e44ad", line: line)
        let c = CampusMapView.Coordinator(map: map, campus: CampusMap(stops: [stop], routes: ["D2": route], core: [stop.code]))
        view.delegate = c
        c.view = view
        c.still = true
        c.resized()
        map.showStop(stop.code)
        map.choose("D2")
        return (map, c)
    }

    private let utown = MapStop(code: "UTOWN", name: "UTown", lat: 1.3042, lon: 103.7745, services: ["D2"])
    private let d2 = [[103.7702, 1.2911], [103.7853, 1.3042]]

    func testALineChosenWithAStopOpenLeavesRoomForTheNameOfThatStop() throws {
        let view = StillSaysPan(frame: CGRect(x: 0, y: 0, width: 390, height: 784), styleURL: try localStyle())
        let (map, c) = onTheMap(view, utown, line: d2)
        c.cover = MapCover(top: 95, sheet: 200, buttons: false)
        c.follow()
        let area = c.cover.area(view.bounds.size, credit: view.attributionButton.bounds.size)
        let bounds = MapRoute(svc: "D2", color: "", line: d2).bounds
        let want = area.fit(bounds, minZoom: view.minimumZoomLevel, mark: Marked(utown))
        let to = try XCTUnwrap(view.moves.last)
        XCTAssertEqual(to.at.latitude, want.lat, accuracy: 1e-6)
        XCTAssertEqual(to.at.longitude, want.lon, accuracy: 1e-6)
        XCTAssertNotEqual(to.at.latitude, area.fit(bounds, minZoom: view.minimumZoomLevel).lat, accuracy: 1e-6)
        map.choose(nil)
    }

    func testAChangeInTheBusCountNeverMovesTheMap() throws {
        let view = StillSaysPan(frame: CGRect(x: 0, y: 0, width: 390, height: 784), styleURL: try localStyle())
        let (map, c) = onTheMap(view, utown, line: d2)
        func cover(_ count: CGRect) -> MapCover {
            MapCover(top: count.maxY, countShown: count.height, words: count, countLine: 33, sheet: 480, buttons: false)
        }
        c.cover = cover(CGRect(x: 137, y: 62, width: 116, height: 33))
        c.follow()
        let (moves, room) = (view.moves.count, c.cover.topRoom)
        XCTAssertGreaterThan(moves, 0)
        XCTAssertEqual(room, 95)
        for count in [
            CGRect(x: 80, y: 62, width: 230, height: 33), CGRect(x: 150, y: 62, width: 90, height: 33),
            CGRect(x: 133, y: 62, width: 124, height: 33), CGRect(x: 8, y: 62, width: 374, height: 52),
        ] {
            c.cover = cover(count)
            c.follow()
            XCTAssertEqual(c.cover.topRoom, room, "\(count)")
        }
        XCTAssertEqual(view.moves.count, moves)
        XCTAssertEqual(MapCover(top: 54, countLine: 33).topRoom, 54, "no line, so no count")
        map.choose(nil)
    }

    func testTheBusCountHidesWhereTheNameReallyIsAndOnlyOnceTheMapIsStill() async throws {
        let west = MapStop(code: "WEST", name: "West", lat: 1.305, lon: 103.76, services: ["D2"])
        let line = [[103.76, 1.285], [103.762, 1.305]]
        let view = MLNMapView(frame: CGRect(x: 0, y: 0, width: 375, height: 667), styleURL: try localStyle())
        let (map, c) = onTheMap(view, west, line: line)
        let bare = MapCover(top: 95, sheet: 440, buttons: false)
        c.cover = bare
        c.follow()
        let area = bare.area(view.bounds.size, credit: view.attributionButton.bounds.size)
        let wanted = area.fit(MapRoute(svc: "D2", color: "", line: line).bounds, minZoom: view.minimumZoomLevel, mark: Marked(west))
        func at() -> CGPoint { view.convert(CLLocationCoordinate2D(latitude: west.lat, longitude: west.lon), toPointTo: view) }
        func settles(_ hidden: Bool, _ why: String, line: UInt = #line) async throws {
            for _ in 0..<100 where (map.aside != nil) != hidden { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertEqual(map.aside != nil, hidden, why, line: line)
        }
        func count(at x: CGFloat) {
            c.cover = bare
            c.cover.words = CGRect(x: x - 20, y: at().y - 45, width: 40, height: 33)
            c.cover.countShown = 33
            c.cover.top = 95
            c.cover.countLine = 33
            c.follow()
        }
        func short() -> Double { (wanted.lon - view.centerCoordinate.longitude) / 360 * 512 * pow(2, view.zoomLevel) }
        for _ in 0..<200 where short() > -80 { try await Task.sleep(for: .milliseconds(10)) }
        let shift = short()
        XCTAssertLessThan(shift, -80, "the edge of the map stops it short")
        count(at: at().x - shift)
        try await settles(false, "the name never got there")
        count(at: at().x)
        try await settles(true, "the name is here")
        c.mapView(view, regionWillChangeWith: .gesturePan, animated: false)
        count(at: at().x - shift)
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertNotNil(map.aside, "nothing changes on the way")
        c.mapView(view, regionDidChangeAnimated: false)
        try await settles(false, "back once there is room")
        map.choose(nil)
    }

    func testOnlyTheRidersOwnPanStopsTheMapFollowingTheStop() throws {
        let map = MapModel()
        let stops = [
            MapStop(code: "UTOWN", name: "UTown", lat: 1.3036, lon: 103.7744, services: ["D2"]),
            MapStop(code: "PGP", name: "PGP", lat: 1.2917, lon: 103.7804, services: ["D2"]),
        ]
        let c = CampusMapView.Coordinator(map: map, campus: CampusMap(stops: stops, routes: [:], core: ["UTOWN", "PGP"]))
        let view = StillSaysPan(frame: CGRect(x: 0, y: 0, width: 390, height: 700), styleURL: try localStyle())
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
