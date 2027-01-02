import AppKit
import CoreLocation
import MapLibre
import Testing

@testable import Terminus

@MainActor @Suite(.serialized) struct KeepOnMapTests {
    private func spin(_ s: TimeInterval) async throws { try await Task.sleep(for: .seconds(s)) }

    private static let named: Void = {
        let m = class_getInstanceMethod(Bundle.self, #selector(getter: Bundle.bundleIdentifier))!
        let original = unsafeBitCast(method_getImplementation(m), to: (@convention(c) (Bundle, Selector) -> String?).self)
        let sel = #selector(getter: Bundle.bundleIdentifier)
        let block: @convention(block) (Bundle) -> String? = { b in original(b, sel) ?? (b == Bundle.main ? "run.terminus.tests" : nil) }
        method_setImplementation(m, imp_implementationWithBlock(block))
    }()

    init() { _ = Self.named }

    private func window(zoom: Double, lat: Double, lon: Double) async throws -> (NSWindow, MLNMapView, CampusMapView.Coordinator) {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("terminus-map-tests")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let style = dir.appendingPathComponent("style.json")
        try? Data(#"{"version":8,"sources":{},"layers":[{"id":"bg","type":"background","paint":{"background-color":"white"}}]}"#.utf8)
            .write(to: style)
        let w = NSWindow(
            contentRect: NSRect(x: 100, y: 100, width: 600, height: 400), styleMask: [.titled], backing: .buffered, defer: false)
        let view = MLNMapView(frame: NSRect(x: 0, y: 0, width: 600, height: 400), styleURL: style)
        w.isReleasedWhenClosed = false
        w.contentView = view
        w.orderFront(nil)
        view.zoomLevel = zoom
        view.setCenter(CLLocationCoordinate2D(latitude: lat, longitude: lon), animated: false)
        try await spin(1)
        let c = CampusMapView.Coordinator(map: MapModel(), campus: CampusMap(stops: [], routes: [:], core: []))
        c.view = view
        view.delegate = c
        return (w, view, c)
    }

    private static var closed: [(NSWindow, MLNMapView, CampusMapView.Coordinator)] = []

    private func close(_ w: NSWindow, _ view: MLNMapView, _ c: CampusMapView.Coordinator) {
        view.delegate = nil
        w.close()
        Self.closed.append((w, view, c))
    }

    private func off(_ view: MLNMapView) -> Double {
        let box = PanLimit.centre(width: view.bounds.width, height: view.bounds.height, zoom: view.zoomLevel)
        let c = view.centerCoordinate
        return max(box[0] - c.longitude, c.longitude - box[2], box[1] - c.latitude, c.latitude - box[3], 0)
    }

    private func settlesOnTheMap(_ view: MLNMapView, zoom: Double) async throws -> Bool {
        await until(within: 10) { abs(view.zoomLevel - zoom) < 1e-3 && off(view) < 1e-6 }
        for _ in 0..<50 {
            guard off(view) < 1e-6 else { return false }
            try await spin(0.01)
        }
        return off(view) < 1e-6
    }

    @Test func aMoveOffTheMapIsBroughtBack() async throws {
        let (w, view, c) = try await window(zoom: 16, lat: 1.30, lon: 103.78)
        defer { close(w, view, c) }
        view.setCenter(CLLocationCoordinate2D(latitude: 1.30, longitude: 103.70), animated: false)
        await until(within: 3) { off(view) < 1e-6 }
        #expect(off(view) < 1e-6)
    }

    @Test func aSecondZoomOutByTheEdgeStillEndsOnTheMap() async throws {
        let (w, view, c) = try await window(zoom: 16, lat: 1.30, lon: 103.759)
        defer { close(w, view, c) }
        view.setZoomLevel(14.5, animated: true)
        try await spin(0.15)
        view.setZoomLevel(14, animated: true)
        #expect(try await settlesOnTheMap(view, zoom: 14))
        view.setCenter(CLLocationCoordinate2D(latitude: 1.30, longitude: 103.70), animated: false)
        #expect(try await settlesOnTheMap(view, zoom: 14))
    }

    @Test func aZoomOutDuringTheMoveBackStillEndsOnTheMap() async throws {
        let (w, view, c) = try await window(zoom: 16, lat: 1.30, lon: 103.78)
        defer { close(w, view, c) }
        view.setCenter(CLLocationCoordinate2D(latitude: 1.30, longitude: 103.70), animated: false)
        try await spin(0.1)
        view.setZoomLevel(14, animated: true)
        #expect(try await settlesOnTheMap(view, zoom: 14))
    }
}

extension KeepOnMapTests {
    fileprivate static let campus = """
        {"stops":[{"code":"W","name":"W","lat":1.295,"lon":103.775},{"code":"E","name":"E","lat":1.305,"lon":103.785}],
         "routes":{"D2":{"color":"#CC3300","line":[[103.775,1.295],[103.785,1.305]]},
                   "A1":{"color":"#CC3300","line":[[103.776,1.294],[103.786,1.306]]}}}
        """

    private func picking(_ svc: String = "D2") async throws -> (NSWindow, MLNMapView, CampusMapView.Coordinator) {
        let (w, view, c) = try await window(zoom: 15, lat: 1.30, lon: 103.78)
        c.campus = try #require(CampusMap.parse(Data(Self.campus.utf8)))
        c.still = true
        c.mapView(view, didFinishLoading: try #require(view.style))
        c.map.choose(svc)
        c.apply()
        #expect(Marks.waiting(.mapFirstBus))
        return (w, view, c)
    }

    @Test func theOpenStopIsMarkedUntilAnotherIsOpenedOrItsCardCloses() async throws {
        let (w, view, c) = try await picking()
        defer { close(w, view, c) }
        func marked() -> [String?] {
            ["stop-on", "stop-on-dot", "stop-on-name", "stop-names"].map {
                (view.style?.layer(withIdentifier: $0) as? MLNVectorStyleLayer)?.predicate?.predicateFormat
            }
        }
        func marks(_ code: String) -> [String?] { Array(repeating: "code == \"\(code)\"", count: 3) + ["code != \"\(code)\""] }
        #expect(marked() == marks(""))
        for code in ["W", "E"] {
            c.map.sheet = .stop(code)
            c.apply()
            #expect(marked() == marks(code), "with a line shown too")
        }
        c.map.sheet = nil
        c.apply()
        #expect(marked() == marks(""))
        #expect(view.style?.layers.last?.identifier == "stop-on-name")
    }

    private func chosen() async throws -> (NSWindow, MLNMapView, CampusMapView.Coordinator, MapStop, MapRoute) {
        let (w, view, c) = try await window(zoom: 14, lat: 1.30, lon: 103.78)
        let utown = MapStop(code: "UTOWN", name: "UTown", lat: 1.3042, lon: 103.7745, services: ["D2"])
        let route = MapRoute(svc: "D2", color: "#8e44ad", line: [[103.7702, 1.2911], [103.7853, 1.3042]])
        c.campus = CampusMap(stops: [utown], routes: ["D2": route], core: ["UTOWN"])
        c.still = true
        c.map.sheet = .stop("UTOWN")
        c.map.choose("D2")
        c.cover = MapCover(
            top: 90, countShown: 32, words: CGRect(x: 245, y: 58, width: 110, height: 32), countLine: 32,
            card: CGRect(x: 16, y: 250, width: 200, height: 130))
        c.resized()
        return (w, view, c, utown, route)
    }

    @Test func aLineChosenWithAStopOpenLeavesRoomForTheNameOfThatStop() async throws {
        let (w, view, c, utown, route) = try await chosen()
        defer { close(w, view, c) }
        let area = c.cover.area(view.bounds.size, credit: CampusMapView.Coordinator.credit(of: view))
        #expect(area.covers.first == CGRect(x: 0, y: 0, width: view.bounds.width, height: 90))
        let to = area.fit(route.bounds, minZoom: view.minimumZoomLevel, mark: Marked(utown))
        #expect(abs(view.centerCoordinate.latitude - to.lat) < 1e-5 && abs(view.centerCoordinate.longitude - to.lon) < 1e-5)
        #expect(abs(area.fit(route.bounds, minZoom: view.minimumZoomLevel).lat - to.lat) > 1e-4, "not where the line alone goes")
    }

    @Test func theBusCountNeverMovesTheMapAndHidesWhileTheNameIsUnderIt() async throws {
        let (w, view, c, utown, _) = try await chosen()
        defer { close(w, view, c) }
        func at() -> CGPoint {
            let p = view.convert(CLLocationCoordinate2D(latitude: utown.lat, longitude: utown.lon), toPointTo: view)
            return CGPoint(x: p.x, y: view.isFlipped ? p.y : view.bounds.height - p.y)
        }
        func settles(_ hidden: Bool) async throws -> Bool {
            for _ in 0..<100 where (c.map.aside != nil) != hidden { try await Task.sleep(for: .milliseconds(10)) }
            return (c.map.aside != nil) == hidden
        }
        c.mapView(view, didFinishLoading: try #require(view.style))
        let was = view.centerCoordinate
        let name = at()
        #expect(try await settles(false))
        for (count, hides) in [
            (CGRect(x: 200, y: 58, width: 200, height: 32), false), (CGRect(x: 100, y: 58, width: 400, height: 49), false),
            (CGRect(x: name.x - 60, y: name.y - 45, width: 120, height: 32), true), (CGRect(x: 270, y: 58, width: 60, height: 32), false),
        ] {
            c.cover.words = count
            c.cover.countShown = count.height
            c.cover.top = 58 + count.height
            c.apply()
            #expect(c.cover.topRoom == 90)
            #expect(try await settles(hides), "\(count)")
            #expect(view.centerCoordinate.latitude == was.latitude && view.centerCoordinate.longitude == was.longitude)
        }
    }

    @Test func onlyACountFadesAndAMessageStepsAside() {
        let map = MapModel()
        let by = CGSize(width: 72, height: 5)
        for status in [MapModel.BusStatus.running(3), .noneRunning, .unavailable, .offline, .stale, .finding] {
            map.busStatus = status
            map.aside = nil
            #expect(!map.wordsFade && map.wordsMove == .zero)
            map.aside = by
            #expect(map.wordsFade == (status == .running(3)))
            #expect(map.wordsMove == (status == .running(3) ? .zero : by))
        }
        map.busStatus = .running(3)
        map.downloadFailed = true
        #expect(!map.wordsFade && map.wordsMove == by, "a message with the count keeps both")
    }

    @Test func theCornerKeptForTheCreditIsTheOneItIsIn() async throws {
        let (w, view, c) = try await window(zoom: 15, lat: 1.30, lon: 103.78)
        defer { close(w, view, c) }
        let drawn = view.attributionView.convert(view.attributionView.bounds, to: nil)
        let size = view.bounds.size
        let credit = CGRect(x: drawn.minX, y: size.height - drawn.maxY, width: drawn.width, height: drawn.height)
        #expect(credit.midX < size.width / 2 && credit.midY > size.height / 2)
        let covers = MapCover(top: 40).area(size, credit: CampusMapView.Coordinator.credit(of: view)).covers
        #expect(covers.contains { $0.contains(credit) })
        #expect(!covers.contains { $0.contains(CGPoint(x: size.width - 4, y: size.height - 4)) }, "the other corner is free")
    }

    private func answer(_ c: CampusMapView.Coordinator, lat: Double, lon: Double) throws {
        c.map.buses = [LiveBus(id: "1", lat: lat, lon: lon)]
        c.map.busAnswers += 1
        c.apply()
        c.mapViewDidFinishRenderingFrame(try #require(c.view), fullyRendered: false)
    }

    @Test func movingTheMapByAButtonEndsTheWaitForABus() async throws {
        let moves: [(MapModel) -> Void] = [
            { $0.zoom(by: 1) }, { $0.zoom(by: -1) }, { $0.backToCampus() },
            { $0.pick(stop: MapStop(code: "COM3", name: "COM3", lat: 1.3, lon: 103.78, services: [])) },
        ]
        let (w, view, c) = try await picking()
        defer { close(w, view, c) }
        for move in moves {
            Marks.began(.mapFirstBus)
            move(c.map)
            #expect(!Marks.waiting(.mapFirstBus))
        }
    }

    @Test func movingTheMapByHandEndsTheWaitForABus() async throws {
        let (w, view, c) = try await picking()
        defer { close(w, view, c) }
        let from = view.camera
        let to = view.camera
        to.altitude = from.altitude / 4
        #expect(c.mapView(view, shouldChangeFrom: from, to: to))
        #expect(!Marks.waiting(.mapFirstBus))
    }

    @Test func busesShownOutOfViewEndTheWait() async throws {
        let (w, view, c) = try await picking()
        defer { close(w, view, c) }
        try answer(c, lat: 1.40, lon: 103.90)
        #expect(!Marks.waiting(.mapFirstBus))
    }

    @Test func busesInViewAreWaitedForUntilTheyAreDrawn() async throws {
        let (w, view, c) = try await picking()
        defer { close(w, view, c) }
        try answer(c, lat: 1.30, lon: 103.78)
        #expect(Marks.waiting(.mapFirstBus))
        c.map.choose("A1")
        c.apply()
        c.mapViewDidFinishRenderingFrame(view, fullyRendered: false)
        #expect(Marks.waiting(.mapFirstBus))
    }

    @Test func aLineChosenAgainWithTheMapWhereItLeftItMovesNothing() async throws {
        let (w, view, c) = try await picking()
        defer { close(w, view, c) }
        try await spin(0.2)
        let zoom = view.zoomLevel
        for _ in 0..<2 {
            c.map.choose("D2")
            c.apply()
        }
        #expect(c.map.selected == "D2")
        #expect(view.zoomLevel == zoom)
    }

    @Test func aReopenedMapCarriesOnWhereTheClosedOneWas() async throws {
        let (w, view, c) = try await picking()
        defer { close(w, view, c) }
        c.frameCampus()
        c.map.zoom(by: 1)
        c.apply()
        try await spin(0.2)
        view.setCenter(CLLocationCoordinate2D(latitude: 1.301, longitude: 103.781), animated: false)
        let (zoom, at) = (view.zoomLevel, view.centerCoordinate)
        let fresh = MLNMapView(frame: view.frame, styleURL: view.styleURL)
        let next = CampusMapView.Coordinator(map: c.map, campus: c.campus)
        next.view = fresh
        next.still = true
        next.frameCampus()
        next.apply()
        #expect(abs(fresh.zoomLevel - zoom) < 0.01)
        #expect(abs(fresh.centerCoordinate.latitude - at.latitude) < 1e-4)
        #expect(abs(fresh.centerCoordinate.longitude - at.longitude) < 1e-4)
        Self.closed.append((w, fresh, next))
    }

    @Test func theAppsOwnMoveToALineKeepsTheWait() async throws {
        let (w, view, c) = try await picking()
        defer { close(w, view, c) }
        c.still = false
        view.zoomLevel = 18
        view.setCenter(CLLocationCoordinate2D(latitude: 1.28, longitude: 103.80), animated: false)
        c.map.choose("A1")
        try answer(c, lat: 1.30, lon: 103.78)
        #expect(Marks.waiting(.mapFirstBus))
    }
}

extension KeepOnMapTests {
    private func sRGB(_ color: NSColor?) -> [Double] {
        guard let c = color?.usingColorSpace(.sRGB) else { return [] }
        return [c.redComponent, c.greenComponent, c.blueComponent, c.alphaComponent].map { ($0 * 255).rounded() }
    }

    @Test(arguments: [false, true]) func theMapsLayersAreInOrderAndInTheMacsLook(dark: Bool) async throws {
        let (w, view, c) = try await window(zoom: 15, lat: 1.30, lon: 103.78)
        defer { close(w, view, c) }
        c.campus = try #require(CampusMap.parse(Data(Self.campus.utf8)))
        c.dark = dark
        let style = try #require(view.style)
        c.mapView(view, didFinishLoading: style)

        let drawn = style.layers.map(\.identifier).drop { $0 != "route-casing" }
        #expect(
            Array(drawn) == [
                "route-casing", "routes", "route-on", "stretch-casing", "stretch", "stops", "stop-names", "stop-marks", "stop-on",
                "stop-on-dot", "me-halo", "me",
                "bus-on", "buses", "bus-heading", "stop-on-name",
            ])
        #expect(style.source(withIdentifier: "stop-labels") == nil)
        for id in ["stop-names", "stop-marks"] {
            #expect((style.layer(withIdentifier: id) as? MLNVectorStyleLayer)?.sourceIdentifier == "stops")
        }
        let paper: [Double] = dark ? [0x1A, 0x18, 0x16, 255] : [255, 255, 255, 255]
        for id in ["route-casing", "stretch-casing"] {
            let casing = try #require(style.layer(withIdentifier: id) as? MLNLineStyleLayer)
            #expect(sRGB(casing.lineColor.constantValue as? NSColor) == paper)
        }
        let stretchCasing = try #require(style.layer(withIdentifier: "stretch-casing") as? MLNLineStyleLayer)
        #expect(stretchCasing.lineOpacity.constantValue as? Double == 1)
        for name in ["stop-mark", "bus-on", "heading", "bus"] { #expect(style.image(forName: name) != nil) }
    }
}

extension KeepOnMapTests {
    @Test func aNewerCampusRedrawsTheRoutesAndStops() async throws {
        let (w, view, c) = try await picking()
        defer { close(w, view, c) }
        let source = { (id: String) in try #require(view.style?.source(withIdentifier: id) as? MLNShapeSource) }
        let (routes, stops) = (try source("routes"), try source("stops"))
        let drawn = { (of: MLNShapeSource, key: String) in
            Set(of.features(matching: nil).compactMap { $0.attribute(forKey: key) as? String })
        }
        await until(within: 5) { drawn(routes, "svc") == ["A1", "D2"] && drawn(stops, "name") == ["E", "W"] }
        let newer = """
            {"stops":[{"code":"W","name":"West","lat":1.295,"lon":103.775}],
             "routes":{"D2":{"color":"#00CC33","line":[[103.775,1.295],[103.785,1.305]]}}}
            """
        c.campus = try #require(CampusMap.parse(Data(newer.utf8)))
        c.apply()
        await until(within: 5) {
            drawn(routes, "svc") == ["D2"] && drawn(routes, "color") == ["#00cc33"] && drawn(stops, "name") == ["West"]
        }
        let shape = routes.shape
        c.campus = try #require(CampusMap.parse(Data(newer.utf8)))
        c.apply()
        #expect(shape != nil && routes.shape === shape, "the same campus is not drawn again")
    }
}

extension TokenStoreTests {
    @MainActor private func letBothStylesArrive() { usleep(300_000) }

    private func clearMapFiles() {
        MapServer.clearAsked()
        try? FileManager.default.removeItem(at: dir)
    }

    @MainActor @Test func aThemeChangedDuringTheFirstDownloadIsTheOneShown() async throws {
        URLProtocol.registerClass(MapServer.self)
        clearMapFiles()
        defer {
            URLProtocol.unregisterClass(MapServer.self)
            clearMapFiles()
        }
        let app = AppModel(snapshot: true)
        MapServer.up = ["/map/style.json", "/map/campus.pmtiles"]
        for dark in Array(repeating: [true, false], count: 10).flatMap({ $0 }) {
            MapFiles.dropTiles()
            let map = MapModel()
            map.campus = try #require(CampusMap.parse(Data(KeepOnMapTests.campus.utf8)))
            await map.open(dark: dark, zh: false, app: app)
            await map.open(dark: !dark, zh: false, app: app)
            MapFiles.dropTiles()
            MapServer.hold = true
            let before = Task { await map.open(dark: !dark, zh: false, app: app) }
            await until(within: 5) { map.downloading }
            let after = Task { await map.open(dark: dark, zh: false, app: app) }
            await until(within: 5) { map.style?.lastPathComponent.contains(dark ? "dark" : "light") == true }
            MapServer.hold = false
            await before.value
            await after.value
            #expect(map.style?.lastPathComponent.contains(dark ? "dark" : "light") == true)
            #expect(map.style.map(MapFiles.readsTiles) == true)
        }
    }

    @MainActor @Test func aThemeChangedWhileABrokenMapIsDroppedIsTheOneShown() async throws {
        URLProtocol.registerClass(MapServer.self)
        clearMapFiles()
        defer {
            MapServer.hold = false
            URLProtocol.unregisterClass(MapServer.self)
            clearMapFiles()
        }
        let app = AppModel(snapshot: true)
        let map = MapModel()
        map.campus = try #require(CampusMap.parse(Data(KeepOnMapTests.campus.utf8)))
        MapServer.up = ["/map/style.json", "/map/campus.pmtiles"]
        for dark in [true, false] { await map.open(dark: dark, zh: false, app: app) }
        let shown = try #require(map.style)
        try Data("broken".utf8).write(to: try #require(MapFiles.current))
        try FileManager.default.removeItem(at: MapFiles.dir.appendingPathComponent("style-light-en.json"))
        MapServer.up = ["/map/style.json"]
        MapServer.hold = true
        MapServer.clearAsked()
        let failed = Task { await map.tilesFailed(shown) }
        await until(within: 5) { MapServer.asked == ["/map/style.json"] }
        let opened = Task { await map.open(dark: true, zh: false, app: app) }
        await until(within: 5) { map.style?.lastPathComponent.contains("dark") == true }
        MapServer.hold = false
        await failed.value
        await opened.value
        #expect(map.style?.lastPathComponent.contains("dark") == true)
    }

    @MainActor @Test func aStyleThatArrivesAfterTheThemeChangedLeavesTheShownOneAlone() async throws {
        URLProtocol.registerClass(MapServer.self)
        clearMapFiles()
        defer {
            MapServer.hold = false
            URLProtocol.unregisterClass(MapServer.self)
            clearMapFiles()
        }
        let app = AppModel(snapshot: true)
        let map = MapModel()
        map.campus = try #require(CampusMap.parse(Data(KeepOnMapTests.campus.utf8)))
        MapServer.up = ["/map/style.json", "/map/campus.pmtiles"]
        await map.open(dark: true, zh: false, app: app)
        MapServer.clearAsked()
        MapServer.hold = true
        let light = Task { await map.open(dark: false, zh: false, app: app) }
        await until(within: 5) { MapServer.asked == ["/map/style.json"] }
        await map.open(dark: true, zh: false, app: app)
        MapServer.hold = false
        await light.value
        let shown = try #require(map.style)
        #expect(shown.lastPathComponent.contains("dark"))
        #expect(FileManager.default.fileExists(atPath: shown.path))
        await map.open(dark: false, zh: false, app: app)
        let left = try FileManager.default.contentsOfDirectory(atPath: MapFiles.dir.path).filter { $0.hasPrefix("shown-") }
        #expect(left == [try #require(map.style).lastPathComponent])
    }

    @MainActor @Test func aBrokenMapDroppedWhileTheThemeChangesLeavesAStyleThatIsThere() async throws {
        URLProtocol.registerClass(MapServer.self)
        clearMapFiles()
        defer {
            MapServer.hold = false
            URLProtocol.unregisterClass(MapServer.self)
            clearMapFiles()
        }
        let app = AppModel(snapshot: true)
        let map = MapModel()
        map.campus = try #require(CampusMap.parse(Data(KeepOnMapTests.campus.utf8)))
        for i in 0..<3 {
            MapServer.up = ["/map/style.json", "/map/campus.pmtiles"]
            await map.open(dark: true, zh: false, app: app)
            let shown = try #require(map.style)
            try Data("broken".utf8).write(to: try #require(MapFiles.current))
            try? FileManager.default.removeItem(at: MapFiles.dir.appendingPathComponent("style-light-en.json"))
            MapServer.up = ["/map/style.json"]
            MapServer.clearAsked()
            MapServer.hold = true
            let opened = Task { await map.open(dark: false, zh: false, app: app) }
            await until(within: 5) { MapServer.asked.count == 1 }
            let failed = Task { await map.tilesFailed(shown) }
            await until(within: 5) { MapServer.asked.count == 2 }
            MapServer.hold = false
            letBothStylesArrive()
            await opened.value
            await failed.value
            let style = try #require(map.style)
            #expect(style.lastPathComponent.contains("light") && FileManager.default.fileExists(atPath: style.path), "round \(i)")
        }
    }

    @MainActor @Test func aMapThatFailedToLoadIsTriedAgain() async throws {
        URLProtocol.registerClass(MapServer.self)
        clearMapFiles()
        defer {
            URLProtocol.unregisterClass(MapServer.self)
            clearMapFiles()
        }
        let app = AppModel(snapshot: true)
        let map = MapModel()
        map.campus = try #require(CampusMap.parse(Data(KeepOnMapTests.campus.utf8)))
        await map.retry(app: app)
        #expect(MapServer.asked == [], "the window's own first load has not begun")

        MapServer.up = []
        await map.open(dark: true, zh: false, app: app)
        #expect(map.failed && map.style == nil)

        MapServer.up = ["/map/style.json"]
        await map.retry(app: app)
        #expect(!map.failed && map.downloadFailed && !map.downloading)
        let plain = try #require(map.style)
        #expect(plain.lastPathComponent.contains("dark"))
        await map.retry(app: app)
        #expect(map.style == plain && map.downloadFailed, "a drawn map is not reloaded for nothing")

        MapServer.up = ["/map/style.json", "/map/campus.pmtiles"]
        MapServer.hold = true
        let first = Task { await map.retry(app: app) }
        await until(within: 5) { map.downloading }
        MapServer.clearAsked()
        await map.retry(app: app)
        #expect(MapServer.asked.filter { $0 == "/map/style.json" } == [])
        #expect(map.downloading, "one load at a time")
        MapServer.hold = false
        await first.value
        #expect(!map.downloadFailed && !map.downloading && map.style.map(MapFiles.readsTiles) == true)

        MapServer.clearAsked()
        await map.retry(app: app)
        #expect(MapServer.asked == [])

        try Data("broken".utf8).write(to: try #require(MapFiles.current))
        await map.tilesFailed(try #require(map.style))
        #expect(map.downloadFailed && map.style.map(MapFiles.readsTiles) == false)
        await map.retry(app: app)
        #expect(!map.downloadFailed && map.style.map(MapFiles.readsTiles) == true)
    }
}

private final class MapServer: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var state = (up: Set<String>(), hold: false, asked: [String]())
    static var up: Set<String> {
        get { lock.withLock { state.up } }
        set { lock.withLock { state.up = newValue } }
    }
    static var hold: Bool {
        get { lock.withLock { state.hold } }
        set { lock.withLock { state.hold = newValue } }
    }
    static var asked: [String] { lock.withLock { state.asked } }
    static func clearAsked() { lock.withLock { state.asked = [] } }

    override class func canInit(with request: URLRequest) -> Bool { request.url?.path.hasPrefix("/map/") == true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let path = request.url?.path ?? ""
        Self.lock.withLock { Self.state.asked.append(path) }
        answer(path)
    }
    private func answer(_ path: String) {
        if Self.hold {
            DispatchQueue.global().asyncAfter(deadline: .now() + 0.02) { self.answer(path) }
            return
        }
        let up = Self.up.contains(path)
        let style =
            #"{"version":8,"sources":{"protomaps":{"type":"vector","url":"pmtiles://https://example.com/campus.pmtiles"}},"layers":[{"id":"background","type":"background"}]}"#
        let tiles = Data("PMTiles".utf8) + Data([3]) + Data(count: MapFiles.minTilesBytes)
        let http = HTTPURLResponse(url: request.url!, statusCode: up ? 200 : 500, httpVersion: "HTTP/1.1", headerFields: [:])!
        client?.urlProtocol(self, didReceive: http, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: path.hasSuffix(".pmtiles") ? tiles : Data(style.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
