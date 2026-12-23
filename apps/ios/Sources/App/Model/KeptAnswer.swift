import Foundation

extension NextAnswer {
    var saidAt: Date? { asOf.flatMap(parseISODate) }

    func fromEarlierDay(at now: Date) -> Bool { saidAt.map { OfflineDay.sgtDate($0) < OfflineDay.sgtDate(now) } ?? false }

    func isPast(at now: Date) -> Bool { card == nil || isOld(at: now) || fromEarlierDay(at: now) }
}

extension DayPlan {
    func isFor(_ now: Date) -> Bool { date == OfflineDay.sgtDate(now) }
}

enum KeptClock {
    private static let key = "clock.skew"

    static func open() { ServerClock.assume(skew: Shared.defaults.double(forKey: key)) }

    static func keep() { Shared.defaults.set(ServerClock.skew, forKey: key) }

    static func forget() { Shared.defaults.removeObject(forKey: key) }
}

enum CardShown: Equatable {
    case none, old
    case asked(Date)

    static func of(_ a: NextAnswer?, now: Date) -> CardShown {
        guard let a, !a.fromEarlierDay(at: now) else { return .none }
        return a.isPast(at: now) ? .old : .asked(a.asked)
    }
}
