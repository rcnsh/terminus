import Foundation

struct Freshness: Equatable, Sendable {
    enum Age: Equatable, Sendable { case current, old, earlierDay }

    let age: Age
    let refreshFailed: Bool

    var isOld: Bool { age != .current }
    var isTrusted: Bool { !isOld && !refreshFailed }

    func saysLive(_ live: Bool) -> Bool { live && isTrusted }
}

protocol KeptAnswer {
    var hasCard: Bool { get }
    var saidAt: Date? { get }
    var staleAt: Date? { get }
    var rideEnds: Date? { get }
    var refreshFailed: Bool { get }
}

extension KeptAnswer {
    var goneAt: Date? {
        guard let midnight = saidAt.flatMap(OfflineDay.midnight(after:)) else { return nil }
        return max(midnight, rideEnds?.addingTimeInterval(OfflineDay.classGrace) ?? midnight)
    }

    var wentOldAt: Date? { [staleAt, goneAt].compactMap { $0 }.min() }

    func age(at now: Date) -> Freshness.Age {
        if let goneAt, now >= goneAt { return .earlierDay }
        if !hasCard { return .old }
        return staleAt.map { now >= $0 } ?? false ? .old : .current
    }

    func freshness(at now: Date) -> Freshness { Freshness(age: age(at: now), refreshFailed: refreshFailed) }

    func isPast(at now: Date) -> Bool { age(at: now) != .current }

    func fromEarlierDay(at now: Date) -> Bool { age(at: now) == .earlierDay }

    func unlessEarlierDay(at now: Date) -> Self? { fromEarlierDay(at: now) ? nil : self }
}
