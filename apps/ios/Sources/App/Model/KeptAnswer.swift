import Foundation

extension NextAnswer {
    func fromEarlierDay(at now: Date) -> Bool { saidAt.map { OfflineDay.sgtDate($0) < OfflineDay.sgtDate(now) } ?? false }
}

extension DayPlan {
    func isFor(_ now: Date) -> Bool { date == OfflineDay.sgtDate(now) }
}

extension AppModel {
    private var nextCard: NextAnswer? { target == .plan ? answer : nil }

    func todayIsOld(at now: Date) -> Bool {
        TodayAge.isOld(listAt: dayAt, now: now, oldNext: nextCard.flatMap { $0.isPast(at: now) ? $0 : nil })
    }

    var todayTurns: [Date] {
        [nextCard?.wentOldAt, dayAt?.addingTimeInterval(TodayAge.longest)]
            .compactMap { $0?.addingTimeInterval(-ServerClock.skew) }.sorted()
    }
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
