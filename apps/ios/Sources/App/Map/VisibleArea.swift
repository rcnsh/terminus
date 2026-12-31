import CoreGraphics
import Foundation

struct MapCamera: Equatable {
    let lat: Double
    let lon: Double
    let zoom: Double
}

enum MapAim: Equatable {
    case campus
    case line(String)
    case stop(String, close: Bool = false)
    case spot(lat: Double, lon: Double, close: Bool = false)

    var ofSheet: Bool {
        switch self {
        case .stop, .spot: true
        case .campus, .line: false
        }
    }
}

struct VisibleArea: Equatable {
    static let margin = 24.0
    private static let marker = 12.0
    private static let tight = 4.0
    private static let tile = 512.0
    private static let lineMaxZoom = 16.5

    let size: CGSize
    let covers: [CGRect]

    func show(lat: Double, lon: Double, from camera: MapCamera) -> MapCamera? {
        let world = Self.world(camera.zoom)
        let at = CGPoint(
            x: size.width / 2 + (Self.x(lon) - Self.x(camera.lon)) * world, y: size.height / 2 + (Self.y(lat) - Self.y(camera.lat)) * world)
        let near = nearest(at, margin: Self.marker)
        guard hypot(near.x - at.x, near.y - at.y) >= 0.5 else { return nil }
        return look(x: Self.x(lon), y: Self.y(lat), at: nearest(at, margin: Self.margin), zoom: camera.zoom)
    }

    func centre(lat: Double, lon: Double, zoom: Double) -> MapCamera {
        look(x: Self.x(lon), y: Self.y(lat), at: Self.largest(rooms).centre, zoom: zoom)
    }

    func fit(_ bounds: [Double], minZoom: Double, maxZoom: Double = lineMaxZoom) -> MapCamera {
        let (west, east) = (Self.x(bounds[0]), Self.x(bounds[2]))
        let (south, north) = (Self.y(bounds[1]), Self.y(bounds[3]))
        let rooms = rooms
        func best(_ margin: Double) -> (room: CGRect, zoom: Double) {
            rooms.map { $0.inside(margin) }
                .map { ($0, log2(min($0.width / (east - west), $0.height / (south - north)) / Self.tile)) }
                .max { $0.1 < $1.1 }!
        }
        var (room, zoom) = best(Self.margin)
        if zoom < minZoom { (room, zoom) = best(Self.tight) }
        return look(x: (west + east) / 2, y: (south + north) / 2, at: room.centre, zoom: min(max(zoom, minZoom), maxZoom))
    }

    var free: [CGRect] {
        let whole = CGRect(origin: .zero, size: size)
        let free = covers.reduce([whole]) { free, c in
            let real = free.flatMap { $0.cut(by: c) }.filter { $0.width >= 1 && $0.height >= 1 }
            return real.enumerated().filter { i, r in
                !real.enumerated().contains { j, o in j != i && o.contains(r) && (j < i || !r.contains(o)) }
            }.map(\.element)
        }
        return free.isEmpty ? [whole] : free
    }

    private var rooms: [CGRect] {
        let free = free
        let roomy = free.filter { min($0.width, $0.height) >= 2 * Self.margin }
        return roomy.isEmpty ? [Self.largest(free)] : roomy
    }

    private static func largest(_ rooms: [CGRect]) -> CGRect { rooms.max { $0.width * $0.height < $1.width * $1.height }! }

    private func nearest(_ at: CGPoint, margin: Double) -> CGPoint {
        rooms.map { free in
            let r = free.inside(margin)
            return CGPoint(x: min(max(at.x, r.minX), r.maxX), y: min(max(at.y, r.minY), r.maxY))
        }.min { hypot($0.x - at.x, $0.y - at.y) < hypot($1.x - at.x, $1.y - at.y) }!
    }

    private func look(x: Double, y: Double, at: CGPoint, zoom: Double) -> MapCamera {
        let world = Self.world(zoom)
        return MapCamera(
            lat: Self.lat(y + (size.height / 2 - at.y) / world), lon: (x + (size.width / 2 - at.x) / world) * 360 - 180, zoom: zoom)
    }

    private static func world(_ zoom: Double) -> Double { tile * pow(2, zoom) }
    private static func x(_ lon: Double) -> Double { (lon + 180) / 360 }
    private static func y(_ lat: Double) -> Double { (1 - log(tan(.pi / 4 + lat * .pi / 360)) / .pi) / 2 }
    private static func lat(_ y: Double) -> Double { atan(sinh(.pi * (1 - 2 * y))) * 180 / .pi }
}

extension VisibleArea {
    static let closeZoom = 17.0

    func camera(for aim: MapAim, on campus: CampusMap, from: MapCamera, least: Double, arriving: Bool) -> MapCamera? {
        func point(_ lat: Double, _ lon: Double, _ close: Bool) -> MapCamera? {
            close && arriving ? centre(lat: lat, lon: lon, zoom: max(from.zoom, Self.closeZoom)) : show(lat: lat, lon: lon, from: from)
        }
        switch aim {
        case .campus: return fit(campus.coreBounds, minZoom: least)
        case .line(let svc): return campus.routes[svc].map { fit($0.bounds, minZoom: least) }
        case .stop(let code, let close): return campus.stop(code).flatMap { point($0.lat, $0.lon, close) }
        case .spot(let lat, let lon, let close): return point(lat, lon, close)
        }
    }
}

extension CGRect {
    fileprivate var centre: CGPoint { CGPoint(x: midX, y: midY) }

    fileprivate func inside(_ margin: Double) -> CGRect { insetBy(dx: min(margin, width / 4), dy: min(margin, height / 4)) }

    fileprivate func cut(by c: CGRect) -> [CGRect] {
        if c.minX >= maxX || c.maxX <= minX || c.minY >= maxY || c.maxY <= minY { return [self] }
        return [
            CGRect(x: minX, y: minY, width: width, height: max(0, c.minY - minY)),
            CGRect(x: minX, y: c.maxY, width: width, height: max(0, maxY - c.maxY)),
            CGRect(x: minX, y: minY, width: max(0, c.minX - minX), height: height),
            CGRect(x: c.maxX, y: minY, width: max(0, maxX - c.maxX), height: height),
        ]
    }
}
