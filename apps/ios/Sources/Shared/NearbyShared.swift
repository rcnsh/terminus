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

    static func stops() -> [NearbyStop]? {
        struct R: Decodable { let stops: [NearbyStop] }
        return Shared.lastNearby.flatMap { try? JSONDecoder().decode(R.self, from: $0).stops }
    }

    @discardableResult
    static func keep(_ data: Data, sentWith token: String, placed: Bool, at: Date = Date()) -> Bool {
        struct R: Decodable { let stops: [NearbyStop] }
        guard TokenStore.read() == token, (try? JSONDecoder().decode(R.self, from: data)) != nil else { return false }
        Shared.lastNearby = data
        fetchedAt = at
        self.placed = placed
        error = nil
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
        guard due(), !needsPlace || WidgetStore.location != nil else { return }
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
        if tapped, TokenStore.read() == token { error = problem }
        return problem
    }

    private struct Asking {
        let id: UUID
        let token: String
        let placed: Bool
        let task: Task<String?, Never>
    }

    private static let asking = Mutex<Asking?>(nil)

    private static func ask(_ token: String, unlessRecent: Bool = false) -> Task<String?, Never>? {
        let loc = WidgetStore.location
        return asking.withLock { now in
            if let now, now.token == token, now.placed == (loc != nil) { return now.task }
            if unlessRecent, recent() { return nil }
            let id = UUID()
            let task = Task {
                let problem = await fetch(token, from: loc) { asking.withLock { $0?.id } == id }
                asking.withLock { if $0?.id == id { $0 = nil } }
                return problem
            }
            now = Asking(id: id, token: token, placed: loc != nil, task: task)
            return task
        }
    }

    private static func fetch(
        _ token: String, from loc: (lat: Double, lon: Double, acc: Double?)?, isNewest: @Sendable () -> Bool
    ) async -> String? {
        var problem: String?
        do {
            let (_, data) = try await Api(token: token, fast: true).nearby(lat: loc?.lat, lon: loc?.lon, acc: loc?.acc, stopped: true)
            if isNewest() { keep(data, sentWith: token, placed: loc != nil) }
        } catch let e as ApiError where e.status == 401 {
            WidgetStore.refused(token)
            return signedOutHere
        } catch let e as ApiError {
            problem = e.status == 400 ? L("Turn on location, or set a home") : e.message
        } catch is DecodingError {
            problem = L("Unexpected response from terminus")
        } catch {
            problem = L("Offline")
        }
        if TokenStore.read() == token, error == WidgetFace.updating { error = problem }
        return problem
    }

    static func forget() {
        Shared.lastNearby = nil
        fetchedAt = nil
        placed = false
        error = nil
    }
}

enum NewToNus {
    private static let key = "newToNus"

    static var on: Bool {
        get { Shared.defaults.bool(forKey: key) }
        set { Shared.defaults.set(newValue, forKey: key) }
    }
}
