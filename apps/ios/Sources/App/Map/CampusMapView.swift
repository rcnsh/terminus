import CoreLocation
import MapLibre
import SwiftUI
import UIKit

private let nearCampusDeg = 0.027

struct MapCover: Equatable {
    var top: CGFloat = 0
    var countShown: CGFloat = 0
    var words = CGRect.zero
    var countLine: CGFloat = 0
    var sheet: CGFloat = 0
    var floats = false
    var buttons = true
    var bars = UIEdgeInsets.zero
    var settled = true

    static let button = 44.0
    static let buttonsSide = 12.0
    static let buttonsBottom = 16.0
    static let buttonsGap = 10.0

    var left: CGFloat { bars.left + (floats && sheet > 0 ? mapSheetWidth + mapSheetGap : 0) }
    var under: CGFloat { sheet > 0 ? sheet + (floats ? mapSheetGap : 0) : 0 }

    func area(_ size: CGSize, credit: CGSize) -> VisibleArea {
        let (w, h, floor) = (size.width, size.height, size.height - bars.bottom)
        var covers = [CGRect(x: 0, y: 0, width: w, height: topRoom)]
        if bars.bottom > 0 { covers.append(CGRect(x: 0, y: floor, width: w, height: bars.bottom)) }
        if bars.left > 0 { covers.append(CGRect(x: 0, y: 0, width: bars.left, height: h)) }
        if bars.right > 0 { covers.append(CGRect(x: w - bars.right, y: 0, width: bars.right, height: h)) }
        if sheet > 0 { covers.append(CGRect(x: 0, y: floor - under, width: floats ? left : w, height: h - floor + under)) }
        if buttons {
            let (across, up) = (Self.button + Self.buttonsSide, 2 * Self.button + Self.buttonsGap + Self.buttonsBottom)
            covers.append(CGRect(x: w - bars.right - across, y: floor - up, width: across + bars.right, height: h - floor + up))
        }
        let corner = creditCorner
        covers.append(
            CGRect(
                x: 0, y: h - corner.y - credit.height, width: corner.x + credit.width + Self.creditGap, height: corner.y + credit.height))
        return VisibleArea(size: size, covers: covers.filter { $0.width > 0 && $0.height > 0 })
    }

    var topRoom: CGFloat { countShown == 0 ? top : top - countShown + countLine }

    func free(_ size: CGSize) -> Free {
        Free(left: left, right: size.width - bars.right, bottom: size.height - bars.bottom - (floats ? 0 : sheet))
    }

    static let creditGap = 8.0
    var creditCorner: CGPoint { CGPoint(x: left + Self.creditGap, y: bars.bottom + Self.creditGap + (floats ? 0 : sheet)) }
}

struct CampusMapView: UIViewRepresentable {
    let map: MapModel
    let campus: CampusMap
    let style: URL
    let dark: Bool
    let still: Bool
    let cover: MapCover
    let shown: Bool
    let drawn: Drawn

    struct Drawn: Equatable {
        let selected: String?
        let buses: [LiveBus]
        let answers: Int
        let stale: Bool
        let sheet: MapModel.Sheet?
        let me: MapModel.Spot?
        let aimTurn: Int
    }

    func makeCoordinator() -> Coordinator { Coordinator(map: map, campus: campus) }

    func makeUIView(context: Context) -> MLNMapView {
        let view = SizedMapView(frame: .zero, styleURL: style)
        view.sized = { [weak coordinator = context.coordinator] in coordinator?.resized() }
        view.delegate = context.coordinator
        view.compassView.isHidden = true
        view.logoView.isHidden = true
        view.attributionButtonPosition = .bottomLeft
        view.isRotateEnabled = false
        view.isPitchEnabled = false
        view.minimumZoomLevel = 13
        view.maximumZoomLevel = 19
        view.automaticallyAdjustsContentInset = false
        view.accessibilityIdentifier = "map"
        let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.tapped(_:)))
        for g in view.gestureRecognizers ?? [] {
            if let t = g as? UITapGestureRecognizer, t.numberOfTapsRequired == 2 { tap.require(toFail: t) }
        }
        view.addGestureRecognizer(tap)
        context.coordinator.view = view
        context.coordinator.styleURL = style
        return view
    }

    func updateUIView(_ view: MLNMapView, context: Context) {
        let c = context.coordinator
        c.campus = campus
        c.still = still
        c.shown = shown
        if c.cover != cover {
            c.cover = cover
        }
        if c.dark != dark {
            c.dark = dark
            c.applied = nil
        }
        if c.styleURL != style {
            c.styleURL = style
            c.loaded = false
            map.routesDrawn = false
            map.streetsDrawn = false
            view.styleURL = style
        }
        c.apply()
        c.settle()
    }

    static func dismantleUIView(_ view: MLNMapView, coordinator: Coordinator) {
        coordinator.stopAnimating()
        coordinator.settling?.cancel()
        view.delegate = nil
    }

    @MainActor final class Coordinator: NSObject, @preconcurrency MLNMapViewDelegate {
        let map: MapModel
        var campus: CampusMap
        weak var view: MLNMapView?
        var styleURL: URL?
        var dark = false
        var still = false
        var shown = true
        var loaded = false
        var cover = MapCover()
        var applied: (selected: String?, stretch: Bool, bus: String?, stale: Bool, stop: String?)?

        private var slides = Slides()
        private var slidesFor: String?
        private var lastAnswer = 0
        private var link: CADisplayLink?
        private var drawnCampus: CampusMap?
        private var drawnStretch: Data?
        private var drawnMe: Data?
        private var framed = false
        private var followed: Followed?
        private var goal: MapCamera?
        private var flight = 0
        private var arrived: Int?
        private var keeping = false
        private var ours = false
        private var moving = false
        fileprivate var settling: Task<Void, Never>?
        private var busesGivenAt: Date?

        private struct Followed: Equatable {
            let turn: Int
            let area: VisibleArea
        }

        init(map: MapModel, campus: CampusMap) {
            self.map = map
            self.campus = campus
        }

        private var paper: UIColor { dark ? UIColor(rgb: 0x1A1816) : .white }
        private var ink: UIColor { UIColor(rgb: dark ? 0xF2EFEB : 0x1C1917) }
        private var edge: UIColor { dark ? paper : ink }
        private var edgeAlpha: Double { dark ? 1 : 0.6 }
        private var color: String { campus.color(map.selected) }
        private var path: RoutePath? { map.selected.flatMap { campus.routes[$0]?.path } }

        func mapView(_ mapView: MLNMapView, didFinishLoading style: MLNStyle) {
            build(style)
            loaded = true
            applied = nil
            drawnStretch = nil
            drawnMe = nil
            apply()
            if let styleURL { MapFiles.styleLoaded(styleURL) }
        }

        func mapViewDidFinishRenderingFrame(_ mapView: MLNMapView, fullyRendered: Bool) {
            guard loaded else { return }
            lookForFirstBus()
            guard !map.routesDrawn else { return }
            map.routesDrawn = true
            if mapView.window != nil { Timings.shown(.mapFrame) }
        }

        private func lookForFirstBus() {
            guard let view, let busesGivenAt, slidesFor == map.selected, Timings.waiting(.mapBus) else { return }
            let seen = view.visibleFeatures(in: view.bounds, styleLayerIdentifiers: ["buses"])
            let drawn = Set(seen.compactMap { $0.attribute(forKey: "svc") as? String })
            switch FirstBus.of(drawn: drawn, chosen: map.selected, givenFor: Date().timeIntervalSince(busesGivenAt)) {
            case .drawn: Timings.answered(.mapBus)
            case .outOfView: Timings.drop(.mapBus)
            case .notYet: break
            }
        }

        private func gaveBuses() {
            guard busesGivenAt == nil, !map.buses.isEmpty else { return }
            busesGivenAt = Date()
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(FirstBus.longestOutOfViewS))
                self?.lookForFirstBus()
            }
        }

        func mapViewDidFinishRenderingMap(_ mapView: MLNMapView, fullyRendered: Bool) {
            guard loaded, fullyRendered, !map.streetsDrawn, let styleURL, MapFiles.readsTiles(styleURL) else { return }
            map.streetsDrawn = true
            if mapView.window != nil { Timings.shown(.mapStreets) }
        }

        func mapViewDidFailLoadingMap(_ mapView: MLNMapView, withError error: any Error) {
            guard let failed = mapView.styleURL, failed == styleURL else { return }
            Timings.drop(.mapFrame, .mapStreets)
            Task { await map.tilesFailed(failed) }
        }

        func mapView(_ mapView: MLNMapView, shouldChangeFrom oldCamera: MLNMapCamera, to newCamera: MLNMapCamera) -> Bool {
            let zoom = mapView.zoomLevel + log2(oldCamera.altitude / newCamera.altitude)
            if abs(zoom - mapView.zoomLevel) > 0.001 { return true }
            let box = centreBox(mapView, zoom: zoom)
            let off = offBy(newCamera.centerCoordinate, box)
            return off == 0 || off < offBy(oldCamera.centerCoordinate, box)
        }

        func mapView(_ mapView: MLNMapView, regionWillChangeWith reason: MLNCameraChangeReason, animated: Bool) {
            moving = true
            if !ours, !reason.intersection([.gesturePan, .gesturePinch, .gestureZoomIn, .gestureZoomOut, .gestureOneFingerZoom]).isEmpty {
                flight += 1
                goal = nil
                map.movedByHand()
                Timings.drop(.mapBus)
            }
        }

        func mapView(_ mapView: MLNMapView, regionDidChangeAnimated animated: Bool) {
            moving = false
            keepOnMap()
        }

        func resized() {
            guard let view, view.bounds.width > 100, view.bounds.height > 100 else { return }
            if !framed {
                framed = true
                if map.aim == nil { map.backToCampus() }
                if map.aim == .campus { startNearby() }
            }
            follow()
            keepOnMap()
        }

        private func startNearby() {
            guard let at = Locator.shared.last?.coordinate,
                let near = campus.stops.min(by: {
                    pow($0.lat - at.latitude, 2) + pow($0.lon - at.longitude, 2) < pow($1.lat - at.latitude, 2)
                        + pow($1.lon - at.longitude, 2)
                }),
                abs(near.lat - at.latitude) < nearCampusDeg, abs(near.lon - at.longitude) < nearCampusDeg
            else { return }
            map.movedByHand()
            ourselves {
                view?.setCenter(
                    CLLocationCoordinate2D(latitude: near.lat, longitude: near.lon), zoomLevel: VisibleArea.closeZoom, animated: false)
            }
        }

        func keepOnMap() {
            guard !keeping, goal == nil, let view, view.bounds.width > 0, view.bounds.height > 0 else { return }
            keeping = true
            defer {
                keeping = false
                giveWay()
            }
            limitZoom(view)
            let box = centreBox(view, zoom: view.zoomLevel)
            let c = view.centerCoordinate
            guard offBy(c, box) > 1e-9 else { return }
            ourselves {
                view.setCenter(
                    CLLocationCoordinate2D(
                        latitude: min(max(c.latitude, box[1]), box[3]), longitude: min(max(c.longitude, box[0]), box[2])),
                    animated: !still)
            }
        }

        private func limitZoom(_ view: MLNMapView) {
            let least = max(13, PanLimit.minZoom(width: view.bounds.width, height: view.bounds.height))
            if abs(view.minimumZoomLevel - least) > 1e-6 { view.minimumZoomLevel = least }
        }

        private func centreBox(_ view: MLNMapView, zoom: Double) -> [Double] {
            PanLimit.centre(
                width: view.bounds.width, height: view.bounds.height, zoom: zoom, left: cover.left,
                bottom: cover.bars.bottom + cover.under)
        }

        private func offBy(_ c: CLLocationCoordinate2D, _ box: [Double]) -> Double {
            max(box[0] - c.longitude, c.longitude - box[2], box[1] - c.latitude, c.latitude - box[3], 0)
        }

        private func build(_ style: MLNStyle) {
            let look = MapLayers.Look(
                paper: paper, ink: ink, edge: edge, edgeAlpha: edgeAlpha, brand: UIColor(rgb: dark ? 0xFB923C : 0xC2410C),
                ring: Self.ringImage(ink), heading: Self.headingImage())
            MapLayers.build(style, campus: campus, look: look, labelsOwnSource: true)
            drawnCampus = campus
        }

        func apply() {
            guard loaded, let style = view?.style else { return }
            if drawnCampus != campus {
                drawnCampus = campus
                applied = nil
                MapLayers.redraw(style, campus: campus)
            }
            let selected = map.selected
            let open = map.openBus
            let stretchData = MapGeoJson.stretch(color: color, path: path, open?.stretch)
            let stretchOn = stretchData != MapGeoJson.empty
            let stale = map.busesStale
            let now = (selected, stretchOn, open?.id, stale, map.openStop)
            if applied == nil || applied! != now {
                applied = now
                MapLayers.mark(style, stop: map.openStop)
                (style.layer(withIdentifier: "route-casing") as? MLNLineStyleLayer)?.lineOpacity = NSExpression(
                    forConstantValue: (selected == nil ? 0.9 : 0.3) * edgeAlpha)
                (style.layer(withIdentifier: "routes") as? MLNLineStyleLayer)?.lineOpacity = NSExpression(
                    forConstantValue: selected == nil ? 0.9 : 0.18)
                if let on = style.layer(withIdentifier: "route-on") as? MLNLineStyleLayer {
                    on.predicate = NSPredicate(format: "svc == %@", selected ?? "")
                    on.lineOpacity = NSExpression(forConstantValue: stretchOn ? 0.2 : 1)
                }
                let onRoute: Any = selected.map { ["in", " \($0) ", ["get", "services"]] } ?? true
                let fade = MapLayers.E(["case", onRoute, 1, 0.35])
                if let dots = style.layer(withIdentifier: "stops") as? MLNCircleStyleLayer {
                    dots.circleOpacity = fade
                    dots.circleStrokeOpacity = fade
                }
                (style.layer(withIdentifier: "stop-names") as? MLNSymbolStyleLayer)?.textOpacity = MapLayers.E(["case", onRoute, 1, 0.4])
                (style.layer(withIdentifier: "bus-on") as? MLNSymbolStyleLayer)?.predicate = NSPredicate(format: "id == %@", open?.id ?? "")
                style.setImage(Self.busImage(fill: UIColor(rgb: hexRGB(color) ?? 0x8A939C), ring: edge), forName: "bus")
                for id in ["buses", "bus-heading", "bus-on"] {
                    (style.layer(withIdentifier: id) as? MLNSymbolStyleLayer)?.iconOpacity = NSExpression(forConstantValue: stale ? 0.4 : 1)
                }
            }
            if stretchData != drawnStretch {
                drawnStretch = stretchData
                (style.source(withIdentifier: "stretch") as? MLNShapeSource)?.shape = MapLayers.shape(stretchData)
            }
            let meData = map.me.map { MapGeoJson.me(lat: $0.lat, lon: $0.lon) } ?? MapGeoJson.empty
            if meData != drawnMe {
                drawnMe = meData
                (style.source(withIdentifier: "me") as? MLNShapeSource)?.shape = MapLayers.shape(meData)
            }

            if slidesFor != selected {
                slides = Slides()
                slidesFor = selected
                busesGivenAt = nil
                lastAnswer = map.busAnswers - 1
            }
            if map.busAnswers != lastAnswer {
                lastAnswer = map.busAnswers
                slides.update(map.buses, path: path, now: Slides.clock, still: still || !shown)
                gaveBuses()
                animate()
            }
            drawBuses()
        }

        private func drawBuses() {
            guard let src = view?.style?.source(withIdentifier: "buses") as? MLNShapeSource else { return }
            let svc = map.selected ?? ""
            let color = color
            let features = slides.at(Slides.clock).map { b in
                let f = MLNPointFeature()
                f.coordinate = CLLocationCoordinate2D(latitude: b.lat, longitude: b.lon)
                f.attributes = MapGeoJson.busProperties(svc: svc, color: color, b)
                return f
            }
            src.shape = MLNShapeCollectionFeature(shapes: features)
        }

        private func animate() {
            guard link == nil, shown, view?.window != nil else { return }
            let l = CADisplayLink(target: LinkTarget(self), selector: #selector(LinkTarget.tick))
            l.preferredFrameRateRange = CAFrameRateRange(minimum: 15, maximum: 30, preferred: 30)
            l.add(to: .main, forMode: .common)
            link = l
        }

        func stopAnimating() {
            link?.invalidate()
            link = nil
        }

        fileprivate func frame() {
            guard shown, view?.window != nil else { return stopAnimating() }
            drawBuses()
            if !slides.moving(Slides.clock) { stopAnimating() }
        }

        func settle() {
            settling?.cancel()
            settling = Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(40))
                guard !Task.isCancelled, let self else { return }
                placeCredit()
                follow()
            }
        }

        private func placeCredit() {
            guard let view else { return }
            let at = CGPoint(x: MapCover.creditGap + cover.left - cover.bars.left, y: cover.creditCorner.y - cover.bars.bottom)
            guard cover.settled, view.attributionButtonMargins != at else { return }
            let glide = view.window != nil && !still
            view.layoutIfNeeded()
            view.attributionButtonMargins = at
            UIView.animate(withDuration: glide ? 0.28 : 0, delay: 0, options: [.curveEaseOut, .beginFromCurrentState]) {
                view.layoutIfNeeded()
            }
        }

        func follow() {
            guard framed, cover.settled, let view, view.bounds.width > 100, view.bounds.height > 100 else { return }
            guard let aim = map.aim else {
                followed = nil
                return giveWay()
            }
            let area = cover.area(view.bounds.size, credit: view.attributionButton.bounds.size)
            let now = Followed(turn: map.aimTurn, area: area)
            guard now != followed else { return giveWay() }
            let was = followed
            followed = now
            if was?.turn != now.turn, goal != nil { stop(view) }
            limitZoom(view)
            let from = goal ?? MapCamera(lat: view.centerCoordinate.latitude, lon: view.centerCoordinate.longitude, zoom: view.zoomLevel)
            let glide = was?.area.size == area.size || (was == nil && arrived != nil)
            let to = area.camera(
                for: aim, on: campus, open: map.openStop.flatMap(campus.stop), from: from, least: view.minimumZoomLevel,
                arriving: arrived != now.turn)
            arrived = now.turn
            guard let to else { return keepOnMap() }
            move(view, to: to, animated: glide && !still)
        }

        private func giveWay() {
            guard !moving, goal == nil, let view else { return }
            var aside: CGSize?
            if cover.words != .zero, let open = map.openStop.flatMap(campus.stop) {
                let at = view.convert(CLLocationCoordinate2D(latitude: open.lat, longitude: open.lon), toPointTo: view)
                aside = Marked(open).keep.stepAside(cover.words, at: at, free: cover.free(view.bounds.size))
            }
            Task { [map] in if map.aside != aside { map.aside = aside } }
        }

        private func move(_ view: MLNMapView, to: MapCamera, animated: Bool) {
            flight += 1
            let mine = flight
            goal = to
            ourselves {
                view.setCenter(
                    CLLocationCoordinate2D(latitude: to.lat, longitude: to.lon), zoomLevel: to.zoom, direction: 0, animated: animated
                ) { [weak self] in
                    guard let self, mine == flight else { return }
                    goal = nil
                    keepOnMap()
                }
            }
        }

        private func stop(_ view: MLNMapView) {
            flight += 1
            goal = nil
            ourselves { view.setCenter(view.centerCoordinate, zoomLevel: view.zoomLevel, animated: false) }
        }

        private func ourselves(_ move: () -> Void) {
            let was = ours
            ours = true
            move()
            ours = was
        }

        @objc func tapped(_ g: UITapGestureRecognizer) {
            guard let view, g.state == .ended else { return }
            let p = g.location(in: view)
            let busRect = CGRect(x: p.x - 18, y: p.y - 18, width: 36, height: 36)
            if let id = view.visibleFeatures(in: busRect, styleLayerIdentifiers: ["buses"]).first?.attribute(forKey: "id") as? String {
                map.open(bus: id)
                return
            }
            let stopRect = CGRect(x: p.x - 22, y: p.y - 22, width: 44, height: 44)
            let codes = view.visibleFeatures(in: stopRect, styleLayerIdentifiers: MapLayers.tappedStops).compactMap {
                $0.attribute(forKey: "code") as? String
            }
            let at = view.convert(p, toCoordinateFrom: view)
            if let code = campus.nearest(codes, lat: at.latitude, lon: at.longitude) {
                map.open(stop: code)
            } else if map.sheet != nil {
                map.closeSheet()
            }
        }

        static func busImage(fill: UIColor, ring: UIColor) -> UIImage {
            UIGraphicsImageRenderer(size: CGSize(width: 27, height: 27)).image { ctx in
                let r = CGRect(x: 0, y: 0, width: 27, height: 27)
                ring.setFill()
                ctx.cgContext.fillEllipse(in: r)
                fill.setFill()
                ctx.cgContext.fillEllipse(in: r.insetBy(dx: 2.5, dy: 2.5))
            }
        }

        static func ringImage(_ ink: UIColor) -> UIImage {
            UIGraphicsImageRenderer(size: CGSize(width: 40, height: 40)).image { ctx in
                ink.setStroke()
                ctx.cgContext.setLineWidth(2.5)
                ctx.cgContext.strokeEllipse(in: CGRect(x: 3.5, y: 3.5, width: 33, height: 33))
            }
        }

        static func headingImage() -> UIImage {
            UIGraphicsImageRenderer(size: CGSize(width: 12, height: 12)).image { ctx in
                let p = UIBezierPath()
                p.move(to: CGPoint(x: 6, y: 1.5))
                p.addLine(to: CGPoint(x: 9.5, y: 8.5))
                p.addLine(to: CGPoint(x: 6, y: 6.8))
                p.addLine(to: CGPoint(x: 2.5, y: 8.5))
                p.close()
                UIColor.white.setFill()
                p.fill()
            }
        }
    }
}

@MainActor private final class LinkTarget: NSObject {
    weak var coordinator: CampusMapView.Coordinator?

    init(_ coordinator: CampusMapView.Coordinator) { self.coordinator = coordinator }

    @objc func tick(_ link: CADisplayLink) {
        guard let coordinator else { return link.invalidate() }
        coordinator.frame()
    }
}

private final class SizedMapView: MLNMapView {
    var sized: (() -> Void)?

    override func layoutSubviews() {
        super.layoutSubviews()
        DispatchQueue.main.async { [weak self] in self?.sized?() }
    }
}
