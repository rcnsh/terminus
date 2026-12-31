import Foundation

enum TripPrefs {
    static var leaveAlerts: Bool {
        get { Shared.defaults.bool(forKey: "leaveAlerts") }
        set { Shared.defaults.set(newValue, forKey: "leaveAlerts") }
    }

    static var liveActivity: Bool {
        get { Shared.defaults.bool(forKey: "liveUpdates") }
        set { Shared.defaults.set(newValue, forKey: "liveUpdates") }
    }

    static let tripPhases: Set<String> = ["due", "heading", "waiting", "riding", "missed"]
}

enum EndedTrips {
    static let keptFor: TimeInterval = 24 * 3600
    static let key = "live.ended"

    static func all(now: Date = ServerClock.now) -> [String: Date] {
        (Shared.defaults.dictionary(forKey: key) as? [String: Date] ?? [:]).filter { now.timeIntervalSince($0.value) < keptFor }
    }

    static func has(_ trip: String, now: Date = ServerClock.now) -> Bool { all(now: now)[trip] != nil }

    static func add(_ trip: String, now: Date = ServerClock.now) {
        Shared.defaults.set(all(now: now).merging([trip: now]) { $1 }, forKey: key)
    }

    static func forget() { Shared.defaults.removeObject(forKey: key) }
}
