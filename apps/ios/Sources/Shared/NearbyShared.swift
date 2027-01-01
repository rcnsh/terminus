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
        get { isTapOut ? WidgetFace.updating : said }
        set { d.set(newValue, forKey: "nearby.error") }
    }

    static var said: String? { d.string(forKey: "nearby.error").flatMap { $0 == WidgetFace.updating ? nil : $0 } }

    static let longestTap: TimeInterval = 30

    static func tapBegins() { tapAsked = Date() }

    private static var tapAsked: Date? {
        get { d.object(forKey: "nearby.tapAsked") as? Date }
        set { d.set(newValue, forKey: "nearby.tapAsked") }
    }

    static func tapEnds(after asked: Date) -> Date {
        Date(timeIntervalSince1970: asked.addingTimeInterval(longestTap).timeIntervalSince1970.rounded(.up))
    }

    static var tapEnds: Date? { tapAsked.map(tapEnds(after:)) }

    static func isOut(_ asked: Date) -> Bool { (0..<longestTap).contains(Date().timeIntervalSince(asked)) }

    private static var isTapOut: Bool { tapAsked.map(isOut(_:)) ?? false }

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

    private static var newestHeard: Date? {
        get { d.object(forKey: "nearby.heard") as? Date }
        set { d.set(newValue, forKey: "nearby.heard") }
    }

    private static func isOvertaken(_ mine: Date, by other: Date?) -> Bool { other.map { $0 > mine && $0 <= Date() } ?? false }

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
        guard (try? JSONDecoder().decode(NearbyReply.self, from: data)) != nil else { return false }
        return hearing.withLock { _ in
            let heard = hear(.board(data, placed: placed, fromLastPlace: fromLastPlace), asked: mine, sentWith: token, at: at)
            if heard.isNewest { everyWidgetWarns = false }
            return heard.isKept
        }
    }

    private static let hearing = Mutex(())

    private enum Reply {
        case board(Data, placed: Bool, fromLastPlace: Bool)
        case failed(String)
    }

    private static func hear(
        _ reply: Reply, asked mine: Date, sentWith token: String, at: Date = Date()
    ) -> (isNewest: Bool, isKept: Bool) {
        guard TokenStore.read() == token else { return (false, false) }
        let isNewest = !isOvertaken(mine, by: newestHeard)
        var (problem, isKept) = (String?.none, false)
        switch reply {
        case .failed(let words): problem = words
        case .board(let data, let placed, let fromLastPlace):
            guard !isOvertaken(mine, by: asked) else { break }
            asked = mine
            Shared.lastNearby = data
            fetchedAt = at
            self.placed = placed
            self.fromLastPlace = fromLastPlace
            isKept = true
        }
        if isNewest {
            newestHeard = mine
            error = problem
        }
        return (isNewest, isKept)
    }

    private static func settle(_ reply: Reply, asked mine: Date, sentWith token: String) -> String? {
        let heard = hear(reply, asked: mine, sentWith: token)
        guard TokenStore.read() == token else { return nil }
        if tapAsked == mine || tapAsked != nil && !isTapOut {
            tapAsked = nil
            everyWidgetWarns = said != nil
            WidgetReload.redrawNearby()
        } else if heard.isNewest, said == nil {
            if everyWidgetWarns {
                everyWidgetWarns = false
                WidgetReload.redrawNearby()
            } else {
                WidgetReload.clearNearbyWarnings()
            }
        } else if heard.isKept {
            WidgetReload.redrawNearbyKeepingTurns(onlyWarned: !everyWidgetWarns)
        }
        return said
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
        return await ask(token, tapped: tapped)?.value
    }

    private static func isPlace(_ loc: (lat: Double, lon: Double, acc: Double?)?) -> Bool {
        loc.map { Api.takesPlace(acc: $0.acc) } ?? false
    }

    private struct Asking {
        let id: UUID
        let token: String
        let placed: Bool
        let board: Date?
        let asked: Date
        let task: Task<String?, Never>
        var failedAt: Date?
    }

    private static let asking = Mutex<Asking?>(nil)

    private static func ask(_ token: String, unlessRecent: Bool = false, tapped: Bool = false) -> Task<String?, Never>? {
        let loc = WidgetStore.nearbyLocation
        let placed = isPlace(loc)
        return asking.withLock { now in
            if let now, now.token == token, now.placed == placed {
                guard let failed = now.failedAt else {
                    if tapped { tapAsked = now.asked }
                    return now.task
                }
                if unlessRecent, now.board == fetchedAt, Date().timeIntervalSince(failed) < refetch { return now.task }
            }
            if unlessRecent, recent() { return nil }
            let (id, board, mine) = (UUID(), fetchedAt, Date())
            if tapped { tapAsked = mine }
            let task = Task {
                let reply = await fetch(token, from: loc)
                let said = hearing.withLock { _ in settle(reply, asked: mine, sentWith: token) }
                let isJoinedLate = asking.withLock { now in
                    if now?.id == id {
                        if case .failed = reply { now?.failedAt = Date() } else { now = nil }
                    }
                    return tapAsked == mine
                }
                return isJoinedLate ? hearing.withLock { _ in settle(reply, asked: mine, sentWith: token) } : said
            }
            now = Asking(id: id, token: token, placed: placed, board: board, asked: mine, task: task)
            return task
        }
    }

    private static func fetch(_ token: String, from loc: (lat: Double, lon: Double, acc: Double?)?) async -> Reply {
        let fromLastPlace = isPlace(loc) && !isPlace(WidgetStore.location)
        do {
            let (_, data) = try await Api(token: token, fast: true).nearby(lat: loc?.lat, lon: loc?.lon, acc: loc?.acc)
            return .board(data, placed: isPlace(loc), fromLastPlace: fromLastPlace)
        } catch let e as ApiError where e.status == 401 {
            WidgetStore.refused(token)
            return .failed(signedOutHere)
        } catch let e as ApiError {
            let isRough = loc != nil || WidgetStore.hasOnlyApproximate
            let noStart = isRough ? L("Set a home. Location is approximate") : L("Turn on location, or set a home")
            return .failed(e.status == 400 ? noStart : e.message)
        } catch is DecodingError {
            return .failed(L("Unexpected response from terminus"))
        } catch {
            return .failed(L("Offline"))
        }
    }

    static func forget() {
        asking.withLock { $0 = nil }
        Shared.lastNearby = nil
        asked = nil
        newestHeard = nil
        tapAsked = nil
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
