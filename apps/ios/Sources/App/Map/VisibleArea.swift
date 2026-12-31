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

struct Keep: Equatable {
    static let nameSize = 14.0
    static let nameLift = 19.0
    static let mark = Keep(left: 16, top: 16, right: 16, bottom: 16)
    private static let spare = 4.0
    private static let letter = 0.66
    private static let wideFrom: UInt32 = 0x2E80

    let left: Double
    let top: Double
    let right: Double
    let bottom: Double

    static func named(_ name: String, text: Double = nameSize) -> Keep {
        let wide = name.unicodeScalars.reduce(0) { $0 + ($1.value >= wideFrom ? 1 : letter) } * text
        let side = max(mark.left, wide / 2 + spare)
        return Keep(left: side, top: nameLift + 1.3 * text, right: side, bottom: mark.bottom)
    }
}

struct Marked: Equatable {
    let lat: Double
    let lon: Double
    let keep: Keep

    init(lat: Double, lon: Double, keep: Keep) { (self.lat, self.lon, self.keep) = (lat, lon, keep) }
    init(_ stop: MapStop) { self.init(lat: stop.lat, lon: stop.lon, keep: .named(stop.name)) }
}

struct VisibleArea: Equatable {
    static let margin = 24.0
    private static let air = 8.0
    private static let tight = 4.0
    private static let touch = 0.5
    fileprivate static let tile = 512.0
    private static let lineMaxZoom = 16.5

    let size: CGSize
    let covers: [CGRect]

    func show(lat: Double, lon: Double, from camera: MapCamera, keep: Keep = .mark) -> MapCamera? {
        let at = point(lat: lat, lon: lon, in: camera)
        let rooms = rooms
        func within(_ keep: Keep, _ by: Double) -> [CGRect] { rooms.compactMap { $0.inside(keep, by) } }
        let kept = [keep, .mark].first { !within($0, Self.air).isEmpty }
        func nearest(_ by: Double) -> CGPoint {
            let near = (kept.map { within($0, by) } ?? []).map { $0.nearest(to: at) }
            return near.min { hypot($0.x - at.x, $0.y - at.y) < hypot($1.x - at.x, $1.y - at.y) } ?? Self.largest(rooms).centre
        }
        let near = nearest(0)
        guard hypot(near.x - at.x, near.y - at.y) >= 0.5 else { return nil }
        return look(x: Self.x(lon), y: Self.y(lat), at: nearest(Self.air), zoom: camera.zoom)
    }

    func centre(lat: Double, lon: Double, zoom: Double, keep: Keep = .mark) -> MapCamera {
        let room = Self.largest(rooms)
        let inner = room.inside(keep, 0) ?? room.inside(.mark, 0) ?? room
        return look(x: Self.x(lon), y: Self.y(lat), at: inner.centre, zoom: zoom)
    }

    private struct Edge {
        let at: Double
        let by: Double
    }

    private struct Fit {
        let room: CGRect
        let west: [Edge]
        let east: [Edge]
        let north: [Edge]
        let south: [Edge]

        var zoom: Double {
            let world = min(Self.world(west, east, room.width), Self.world(north, south, room.height))
            return world > 0 ? log2(world / VisibleArea.tile) : -.infinity
        }

        private static func world(_ from: [Edge], _ to: [Edge], _ room: Double) -> Double {
            from.flatMap { a in to.filter { $0.at > a.at }.map { (room - a.by - $0.by) / ($0.at - a.at) } }.min() ?? .infinity
        }

        static func middle(_ from: [Edge], _ to: [Edge], _ world: Double) -> Double {
            let first = from.map { $0.at * world - $0.by }.min() ?? 0
            let last = to.map { $0.at * world + $0.by }.max() ?? 0
            return (first + last) / 2 / world
        }

        static func spare(_ from: [Edge], _ to: [Edge], _ room: Double, _ world: Double) -> Double {
            let first = from.map { $0.at * world - $0.by }.min() ?? 0
            let last = to.map { $0.at * world + $0.by }.max() ?? 0
            return max(0, (room - last + first) / 2)
        }
    }

    private func fits(_ bounds: [Double], margin: Double, mark: Marked?, keep: Keep?, holding: Keep? = nil) -> Fit? {
        rooms.filter { r in (holding ?? keep).map { r.inside($0, 0) != nil } ?? true }
            .map { r in
                let (across, down) = (min(margin, r.width / 4), min(margin, r.height / 4))
                func edges(_ end: Double, _ by: Double, _ at: Double?, _ kept: Double?) -> [Edge] {
                    guard let at, let kept else { return [Edge(at: end, by: by)] }
                    return [Edge(at: end, by: by), Edge(at: at, by: kept)]
                }
                let (x, y) = (mark.map { Self.x($0.lon) }, mark.map { Self.y($0.lat) })
                return Fit(
                    room: r,
                    west: edges(Self.x(bounds[0]), across, x, keep?.left), east: edges(Self.x(bounds[2]), across, x, keep?.right),
                    north: edges(Self.y(bounds[3]), down, y, keep?.top), south: edges(Self.y(bounds[1]), down, y, keep?.bottom))
            }
            .max { $0.zoom < $1.zoom }
    }

    func fit(_ bounds: [Double], minZoom: Double, maxZoom: Double = lineMaxZoom, mark: Marked? = nil) -> MapCamera {
        func centred(_ fit: Fit) -> MapCamera {
            let zoom = min(max(fit.zoom, minZoom), maxZoom)
            let world = Self.world(zoom)
            return look(
                x: Fit.middle(fit.west, fit.east, world), y: Fit.middle(fit.north, fit.south, world), at: fit.room.centre, zoom: zoom)
        }
        func whole(_ margin: Double, _ keep: Keep?) -> Fit? {
            fits(bounds, margin: margin, mark: mark, keep: keep).flatMap { $0.zoom >= minZoom ? $0 : nil }
        }
        let alone = fits(bounds, margin: Self.tight, mark: nil, keep: nil)!
        guard let mark else { return centred(whole(Self.margin, nil) ?? alone) }
        if let named = whole(Self.margin, mark.keep) ?? whole(Self.tight, mark.keep) { return centred(named) }
        func aimed(_ at: CGPoint, _ zoom: Double) -> MapCamera { look(x: Self.x(mark.lon), y: Self.y(mark.lat), at: at, zoom: zoom) }
        if alone.zoom < minZoom {
            for keep in [mark.keep, .mark] {
                guard let fit = fits(bounds, margin: Self.tight, mark: nil, keep: nil, holding: keep),
                    let inner = fit.room.inside(keep, 0)
                else { continue }
                let to = centred(fit)
                return aimed(inner.nearest(to: point(lat: mark.lat, lon: mark.lon, in: to)), to.zoom)
            }
            return centred(alone)
        }
        let bare = whole(Self.tight, .mark)
        let fit = bare ?? alone
        let to = centred(fit)
        let p = point(lat: mark.lat, lon: mark.lon, in: to)
        let near = fit.room.inside(.mark, 0)?.nearest(to: p) ?? p
        let world = Self.world(to.zoom)
        let across = Fit.spare(fit.west, fit.east, fit.room.width, world)
        let down = Fit.spare(fit.north, fit.south, fit.room.height, world)
        let reach =
            bare == nil
            ? CGRect(x: p.x - across, y: near.y, width: 2 * across, height: 0)
            : CGRect(x: p.x - across, y: p.y - down, width: 2 * across, height: 2 * down)
        let spots = free.compactMap { $0.inside(mark.keep, 0)?.meet(reach)?.nearest(to: near) }
        return aimed(spots.min { hypot($0.x - near.x, $0.y - near.y) < hypot($1.x - near.x, $1.y - near.y) } ?? near, to.zoom)
    }

    private func showsName(_ mark: Marked, from camera: MapCamera) -> Bool {
        let at = point(lat: mark.lat, lon: mark.lon, in: camera)
        let keep = mark.keep
        let name = CGRect(x: at.x - keep.left, y: at.y - keep.top, width: keep.left + keep.right, height: keep.top + keep.bottom)
            .insetBy(dx: Self.touch, dy: Self.touch)
        return CGRect(origin: .zero, size: size).contains(name) && !covers.contains { $0.intersects(name) }
    }

    func beside(_ count: CGRect?, from: MapCamera, mark: Marked?, camera: (VisibleArea) -> MapCamera?) -> (
        to: MapCamera?, countYields: Bool
    ) {
        guard let count else { return (camera(self), false) }
        let with = VisibleArea(size: size, covers: covers + [count])
        let to = camera(with)
        guard let mark, !with.showsName(mark, from: to ?? from) else { return (to, false) }
        let without = camera(self)
        let best = showsName(mark, from: without ?? from) ? without : to
        return (best, !VisibleArea(size: size, covers: [count]).showsName(mark, from: best ?? from))
    }

    private func point(lat: Double, lon: Double, in camera: MapCamera) -> CGPoint {
        let world = Self.world(camera.zoom)
        return CGPoint(
            x: size.width / 2 + (Self.x(lon) - Self.x(camera.lon)) * world, y: size.height / 2 + (Self.y(lat) - Self.y(camera.lat)) * world)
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

    func camera(for aim: MapAim, on campus: CampusMap, open: MapStop?, from: MapCamera, least: Double, arriving: Bool) -> MapCamera? {
        func point(_ lat: Double, _ lon: Double, _ close: Bool, _ keep: Keep) -> MapCamera? {
            close && arriving
                ? centre(lat: lat, lon: lon, zoom: max(from.zoom, Self.closeZoom), keep: keep)
                : show(lat: lat, lon: lon, from: from, keep: keep)
        }
        switch aim {
        case .campus: return fit(campus.coreBounds, minZoom: least)
        case .line(let svc): return campus.routes[svc].map { fit($0.bounds, minZoom: least, mark: open.map(Marked.init)) }
        case .stop(let code, let close): return campus.stop(code).flatMap { point($0.lat, $0.lon, close, Marked($0).keep) }
        case .spot(let lat, let lon, let close): return point(lat, lon, close, .mark)
        }
    }
}

extension CGRect {
    fileprivate var centre: CGPoint { CGPoint(x: midX, y: midY) }

    fileprivate func nearest(to p: CGPoint) -> CGPoint { CGPoint(x: min(max(p.x, minX), maxX), y: min(max(p.y, minY), maxY)) }

    fileprivate func inside(_ k: Keep, _ by: Double) -> CGRect? {
        let (w, h) = (width - k.left - k.right - 2 * by, height - k.top - k.bottom - 2 * by)
        return w >= 0 && h >= 0 ? CGRect(x: minX + k.left + by, y: minY + k.top + by, width: w, height: h) : nil
    }

    fileprivate func meet(_ o: CGRect) -> CGRect? {
        let (left, top, right, bottom) = (max(minX, o.minX), max(minY, o.minY), min(maxX, o.maxX), min(maxY, o.maxY))
        return right >= left && bottom >= top ? CGRect(x: left, y: top, width: right - left, height: bottom - top) : nil
    }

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
