import Foundation

enum NearbyShared {
    private static var d: UserDefaults { Shared.defaults }

    static let refetch: TimeInterval = 60
    static let keep: TimeInterval = 30 * 60

    static var fetchedAt: Date? {
        get { Kept.isMine ? d.object(forKey: "nearby.at") as? Date : nil }
        set { d.set(newValue, forKey: "nearby.at") }
    }

    static var placed: Bool {
        get { fetchedAt != nil && d.bool(forKey: "nearby.placed") }
        set { d.set(newValue, forKey: "nearby.placed") }
    }

    static var error: String? {
        get { d.string(forKey: "nearby.error") }
        set { d.set(newValue, forKey: "nearby.error") }
    }

    private static var everyWidgetWarns: Bool {
        get { d.bool(forKey: "nearby.everyWidgetWarns") }
        set { d.set(newValue, forKey: "nearby.everyWidgetWarns") }
    }

    enum Origin: Equatable, Sendable {
        case here, lastPlace, unknown
        case home(NearHome)

        var label: String? {
            switch self {
            case .here, .unknown: nil
            case .lastPlace: L("Last location")
            case .home(let home): home.label
            }
        }

        var near: String {
            switch self {
            case .here: L("Buses near you")
            case .unknown: L("Nearby")
            case .lastPlace: L("Buses near your last location")
            case .home: L("Buses near home")
            }
        }
    }

    private(set) static var fromLastPlace: Bool {
        get { d.bool(forKey: "nearby.lastPlace") }
        set { d.set(newValue, forKey: "nearby.lastPlace") }
    }

    private static var asked: Date? {
        get { d.object(forKey: "nearby.asked") as? Date }
        set { d.set(newValue, forKey: "nearby.asked") }
    }

    private static func isOvertaken(_ mine: Date) -> Bool { asked.map { $0 > mine && $0 <= Date() } ?? false }

    static func reply() -> NearbyReply? { Shared.lastNearby.flatMap { try? JSONDecoder().decode(NearbyReply.self, from: $0) } }

    static func stops() -> [NearbyStop]? { reply()?.stops }

    static func board() -> (stops: [NearbyStop], origin: Origin)? {
        reply().map { r in
            guard r.isPlaced else { return (r.stops, .unknown) }
            return (r.stops, r.home.map(Origin.home) ?? (fromLastPlace ? .lastPlace : .here))
        }
    }

    @discardableResult
    static func keep(
        _ data: Data, sentWith token: String, placed: Bool, fromLastPlace: Bool = false, asked mine: Date, at: Date = Date()
    ) -> Bool {
        guard TokenStore.read() == token, !isOvertaken(mine), (try? JSONDecoder().decode(NearbyReply.self, from: data)) != nil
        else { return false }
        asked = mine
        Shared.lastNearby = data
        fetchedAt = at
        self.placed = placed
        self.fromLastPlace = fromLastPlace
        error = nil
        everyWidgetWarns = false
        return true
    }

    static var wanted: Bool { d.integer(forKey: "widgets.nearby") > 0 }

    static func recent(now: Date = Date()) -> Bool {
        Shared.lastNearby != nil && fetchedAt.map { now.timeIntervalSince($0) < refetch } ?? false
    }

    static func due(now: Date = Date()) -> Bool {
        TokenStore.read() != nil && now >= Quiet.until(.app) && !recent(now: now)
    }

    static func refreshIfDue(needsPlace: Bool = false) async {
        guard due(), !needsPlace || isPlace(WidgetStore.nearbyLocation) else { return }
        _ = await refreshUnlessRecent()
    }

    static func refreshUnlessRecent() async -> String? {
        guard let token = TokenStore.read() else { return nil }
        return await ask(token, unlessRecent: true)?.value
    }

    @discardableResult
    static func refresh(tapped: Bool) async -> String? {
        guard let token = TokenStore.read() else { return nil }
        if tapped { error = WidgetFace.updating }
        let problem = await ask(token)?.value
        if tapped, TokenStore.read() == token { say(problem) }
        return problem
    }

    private static func say(_ problem: String?) {
        guard error != problem else { return }
        error = problem
        everyWidgetWarns = problem != nil
        WidgetReload.redrawNearby()
    }

    private static func isPlace(_ loc: (lat: Double, lon: Double, acc: Double?)?) -> Bool {
        loc.map { Api.takesPlace(acc: $0.acc) } ?? false
    }

    private struct Asking {
        let id: UUID
        let token: String
        let placed: Bool
        let board: Date?
        let task: Task<String?, Never>
        var failedAt: Date?
    }

    private static let asking = Mutex<Asking?>(nil)

    private static func ask(_ token: String, unlessRecent: Bool = false) -> Task<String?, Never>? {
        let loc = WidgetStore.nearbyLocation
        let placed = isPlace(loc)
        return asking.withLock { now in
            if let now, now.token == token, now.placed == placed {
                guard let failed = now.failedAt else { return now.task }
                if unlessRecent, now.board == fetchedAt, Date().timeIntervalSince(failed) < refetch { return now.task }
            }
            if unlessRecent, recent() { return nil }
            let id = UUID()
            let board = fetchedAt
            let task = Task {
                let failure = await fetch(token, from: loc) { asking.withLock { $0?.id } == id }
                let problem = fetchedAt == board ? failure : nil
                if TokenStore.read() == token {
                    if error == WidgetFace.updating {
                        say(problem)
                    } else if let problem, asking.withLock({ $0?.id }) == id {
                        error = problem
                    }
                }
                asking.withLock {
                    guard $0?.id == id else { return }
                    if problem == nil { $0 = nil } else { $0?.failedAt = Date() }
                }
                return problem
            }
            now = Asking(id: id, token: token, placed: placed, board: board, task: task)
            return task
        }
    }

    private static func fetch(
        _ token: String, from loc: (lat: Double, lon: Double, acc: Double?)?, isNewest: @Sendable () -> Bool
    ) async -> String? {
        var problem: String?
        let fromLastPlace = isPlace(loc) && !isPlace(WidgetStore.location)
        let asked = Date()
        do {
            let (_, data) = try await Api(token: token, fast: true).nearby(lat: loc?.lat, lon: loc?.lon, acc: loc?.acc, stopped: true)
            let redrawsAll = everyWidgetWarns || error == WidgetFace.updating
            if isNewest(), keep(data, sentWith: token, placed: isPlace(loc), fromLastPlace: fromLastPlace, asked: asked) {
                if redrawsAll { WidgetReload.redrawNearby() } else { WidgetReload.clearNearbyWarnings() }
            }
        } catch let e as ApiError where e.status == 401 {
            WidgetStore.refused(token)
            return signedOutHere
        } catch let e as ApiError {
            let isRough = loc != nil || WidgetStore.hasOnlyApproximate
            let noStart = isRough ? L("Set a home. Location is approximate") : L("Turn on location, or set a home")
            problem = e.status == 400 ? noStart : e.message
        } catch is DecodingError {
            problem = L("Unexpected response from terminus")
        } catch {
            problem = L("Offline")
        }
        return problem
    }

    static func forget() {
        asking.withLock { $0 = nil }
        Shared.lastNearby = nil
        asked = nil
        fetchedAt = nil
        placed = false
        fromLastPlace = false
        error = nil
        everyWidgetWarns = false
    }
}

enum NewToNus {
    private static let key = "newToNus"

    static var on: Bool {
        get { Shared.defaults.bool(forKey: key) }
        set { Shared.defaults.set(newValue, forKey: key) }
    }
}
