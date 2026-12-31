import MapLibre

#if os(macOS)
    import AppKit

    typealias MapColor = NSColor
    typealias MapImage = NSImage
#else
    import UIKit

    typealias MapColor = UIColor
    typealias MapImage = UIImage
#endif

@MainActor enum MapLayers {
    struct Look {
        let paper: MapColor
        let ink: MapColor
        let edge: MapColor
        let edgeAlpha: Double
        let brand: MapColor
        let ring: MapImage
        let heading: MapImage
    }

    static func E(_ json: Any) -> NSExpression { NSExpression(mglJSONObject: json) }

    static func zoomed(_ stops: Double...) -> NSExpression {
        var j: [Any] = ["interpolate", ["linear"], ["zoom"]]
        for s in stops { j.append(s) }
        return E(j)
    }

    static func shape(_ data: Data) -> MLNShape? { try? MLNShape(data: data, encoding: String.Encoding.utf8.rawValue) }

    private static let meBlue = MapColor(rgb: 0x2B7BF3)

    private static var blank: MapImage {
        #if os(macOS)
            NSImage(size: NSSize(width: 16, height: 16), flipped: false) { _ in true }
        #else
            UIGraphicsImageRenderer(size: CGSize(width: 16, height: 16)).image { _ in }
        #endif
    }

    private static func above(_ ems: Double) -> NSValue {
        #if os(macOS)
            var up = CGVector(dx: 0, dy: ems)
            return NSValue(bytes: &up, objCType: "{CGVector=dd}")
        #else
            return NSValue(cgVector: CGVector(dx: 0, dy: -ems))
        #endif
    }

    private static func source(_ id: String, _ data: Data) -> MLNShapeSource {
        MLNShapeSource(identifier: id, shape: shape(data), options: nil)
    }

    private static func line(_ id: String, _ src: MLNSource, color: NSExpression, width: NSExpression) -> MLNLineStyleLayer {
        let l = MLNLineStyleLayer(identifier: id, source: src)
        l.lineColor = color
        l.lineWidth = width
        l.lineCap = NSExpression(forConstantValue: "round")
        l.lineJoin = NSExpression(forConstantValue: "round")
        return l
    }

    private static func busIcon(_ id: String, image: String, _ src: MLNSource) -> MLNSymbolStyleLayer {
        let l = MLNSymbolStyleLayer(identifier: id, source: src)
        l.iconImageName = NSExpression(forConstantValue: image)
        l.iconScale = zoomed(13, 0.64, 17, 1)
        l.iconRotation = E(["get", "heading"])
        l.iconRotationAlignment = NSExpression(forConstantValue: "map")
        l.iconOffset = E(["get", "offset"])
        l.iconAllowsOverlap = NSExpression(forConstantValue: true)
        return l
    }

    static let tappedStops: Set = ["stops", "stop-names", "stop-on", "stop-on-name"]

    static func mark(_ style: MLNStyle, stop code: String?) {
        for id in ["stop-on", "stop-on-dot", "stop-on-name"] {
            (style.layer(withIdentifier: id) as? MLNVectorStyleLayer)?.predicate = NSPredicate(format: "code == %@", code ?? "")
        }
        (style.layer(withIdentifier: "stop-names") as? MLNVectorStyleLayer)?.predicate = NSPredicate(format: "code != %@", code ?? "")
    }

    static func redraw(_ style: MLNStyle, campus: CampusMap) {
        func give(_ id: String, _ shape: MLNShape?) { (style.source(withIdentifier: id) as? MLNShapeSource)?.shape = shape }
        let stops = MapGeoJson.stops(campus)
        give("routes", shape(MapGeoJson.routes(campus)))
        give("stops", shape(stops))
        give("stop-labels", shape(stops))
    }

    static func build(_ style: MLNStyle, campus: CampusMap, look: Look, labelsOwnSource: Bool) {
        let routes = source("routes", MapGeoJson.routes(campus))
        let stops = source("stops", MapGeoJson.stops(campus))
        let labels = labelsOwnSource ? source("stop-labels", MapGeoJson.stops(campus)) : stops
        let stretch = source("stretch", MapGeoJson.empty)
        let me = source("me", MapGeoJson.empty)
        let buses = source("buses", MapGeoJson.empty)
        for s in [routes, stops] + (labelsOwnSource ? [labels] : []) + [stretch, me, buses] { style.addSource(s) }
        let byColor = E(["to-color", ["get", "color"]])

        style.addLayer(line("route-casing", routes, color: NSExpression(forConstantValue: look.edge), width: zoomed(13, 3, 16, 7, 18, 11)))
        style.addLayer(line("routes", routes, color: byColor, width: zoomed(13, 1.5, 16, 4, 18, 7)))
        let on = line("route-on", routes, color: byColor, width: zoomed(13, 3, 16, 6, 18, 9))
        on.predicate = NSPredicate(format: "svc == %@", "")
        style.addLayer(on)
        let stretchCasing = line(
            "stretch-casing", stretch, color: NSExpression(forConstantValue: look.edge), width: zoomed(13, 7, 16, 13, 18, 18))
        stretchCasing.lineOpacity = NSExpression(forConstantValue: look.edgeAlpha)
        style.addLayer(stretchCasing)
        style.addLayer(line("stretch", stretch, color: byColor, width: zoomed(13, 5, 16, 9, 18, 13)))

        let dots = MLNCircleStyleLayer(identifier: "stops", source: stops)
        dots.circleRadius = zoomed(13, 2.5, 16, 5.5, 18, 8)
        dots.circleColor = NSExpression(forConstantValue: look.paper)
        dots.circleStrokeColor = NSExpression(forConstantValue: look.ink)
        dots.circleStrokeWidth = zoomed(13, 1, 16, 2)
        style.addLayer(dots)

        let names = MLNSymbolStyleLayer(identifier: "stop-names", source: labels)
        names.minimumZoomLevel = 15
        names.text = E(["get", "name"])
        names.textFontNames = NSExpression(forConstantValue: ["Noto Sans Medium"])
        names.textFontSize = zoomed(15, 11, 18, 14)
        names.textColor = NSExpression(forConstantValue: look.ink)
        names.textHaloColor = NSExpression(forConstantValue: look.paper)
        names.textHaloWidth = NSExpression(forConstantValue: 2.5)
        names.textVariableAnchor = NSExpression(forConstantValue: ["top", "bottom", "right", "left"])
        names.textRadialOffset = NSExpression(forConstantValue: 0.9)
        names.textOptional = NSExpression(forConstantValue: true)
        names.maximumTextWidth = NSExpression(forConstantValue: 8)
        style.addLayer(names)
        style.setImage(blank, forName: "stop-mark")
        let marks = MLNSymbolStyleLayer(identifier: "stop-marks", source: labels)
        marks.minimumZoomLevel = 15
        marks.iconImageName = NSExpression(forConstantValue: "stop-mark")
        marks.iconScale = zoomed(15, 0.6, 18, 1)
        marks.iconAllowsOverlap = NSExpression(forConstantValue: true)
        marks.iconOpacity = NSExpression(forConstantValue: 0)
        style.addLayer(marks)

        let ringed = MLNCircleStyleLayer(identifier: "stop-on", source: stops)
        ringed.circleRadius = zoomed(13, 9, 16, 11.5, 18, 14)
        ringed.circleColor = NSExpression(forConstantValue: look.brand)
        ringed.circleStrokeColor = NSExpression(forConstantValue: look.paper)
        ringed.circleStrokeWidth = NSExpression(forConstantValue: 2)
        style.addLayer(ringed)
        let centre = MLNCircleStyleLayer(identifier: "stop-on-dot", source: stops)
        centre.circleRadius = zoomed(13, 3, 16, 4, 18, 5)
        centre.circleColor = NSExpression(forConstantValue: look.ink)
        centre.circleStrokeColor = NSExpression(forConstantValue: look.paper)
        centre.circleStrokeWidth = zoomed(13, 2.5, 18, 4)
        style.addLayer(centre)

        let halo = MLNCircleStyleLayer(identifier: "me-halo", source: me)
        halo.circleRadius = NSExpression(forConstantValue: 14)
        halo.circleColor = NSExpression(forConstantValue: meBlue)
        halo.circleOpacity = NSExpression(forConstantValue: 0.18)
        style.addLayer(halo)
        let dot = MLNCircleStyleLayer(identifier: "me", source: me)
        dot.circleRadius = NSExpression(forConstantValue: 6.5)
        dot.circleColor = NSExpression(forConstantValue: meBlue)
        dot.circleStrokeColor = NSExpression(forConstantValue: MapColor.white)
        dot.circleStrokeWidth = NSExpression(forConstantValue: 2.5)
        style.addLayer(dot)

        let ring = busIcon("bus-on", image: "bus-on", buses)
        ring.iconIgnoresPlacement = NSExpression(forConstantValue: true)
        ring.predicate = NSPredicate(format: "id == %@", "")
        style.addLayer(ring)
        for (id, image) in [("buses", "bus"), ("bus-heading", "heading")] {
            let l = busIcon(id, image: image, buses)
            l.iconIgnoresPlacement = NSExpression(forConstantValue: id == "bus-heading")
            style.addLayer(l)
        }
        let name = MLNSymbolStyleLayer(identifier: "stop-on-name", source: labels)
        name.text = E(["get", "name"])
        name.textFontNames = NSExpression(forConstantValue: ["Noto Sans Medium"])
        name.textFontSize = NSExpression(forConstantValue: Keep.nameSize)
        name.textColor = NSExpression(forConstantValue: look.ink)
        name.textHaloColor = NSExpression(forConstantValue: look.paper)
        name.textHaloWidth = NSExpression(forConstantValue: 3)
        name.textAnchor = NSExpression(forConstantValue: "bottom")
        name.textOffset = NSExpression(forConstantValue: above(Keep.nameLift / Keep.nameSize))
        name.maximumTextWidth = NSExpression(forConstantValue: 20)
        name.textAllowsOverlap = NSExpression(forConstantValue: true)
        style.addLayer(name)
        mark(style, stop: nil)
        style.setImage(look.ring, forName: "bus-on")
        style.setImage(look.heading, forName: "heading")
    }
}
