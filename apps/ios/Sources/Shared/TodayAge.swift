import Foundation

enum TodayAge {
    static let longest: TimeInterval = 15 * 60
    static let widgetRefetch: TimeInterval = 60 * 60
    static let widgetLateness: TimeInterval = 2 * 60 * 60
    static let widgetLongest = widgetRefetch + widgetLateness
    static let clockSlip: TimeInterval = 60

    static func isAhead(_ at: Date, of now: Date) -> Bool { at.timeIntervalSince(now) > clockSlip }

    static func isOld(listAt: Date?, now: Date, oldNext: NextAnswer?, longest: TimeInterval = longest) -> Bool {
        guard let listAt, !isAhead(listAt, of: now), now.timeIntervalSince(listAt) < longest else { return true }
        guard let oldNext else { return false }
        return oldNext.wentOldAt.map { listAt < $0 } ?? true
    }
}

extension DayPlan {
    func toCome(at now: Date) -> [Item] {
        guard date == nil || date == OfflineDay.sgtDate(now) else { return [] }
        return items.filter { ["now", "next", "later"].contains($0.status) }
    }
}

extension NextAnswer {
    var saidAt: Date? { asOf.flatMap(parseISODate) }

    var goneAt: Date? {
        guard let midnight = saidAt.flatMap(OfflineDay.midnight(after:)) else { return nil }
        let ride = phase == "riding" ? card?.ride : nil
        return max(midnight, ride?.arriveAt.addingTimeInterval(OfflineDay.classGrace) ?? midnight)
    }

    var wentOldAt: Date? { [staleAt, goneAt].compactMap { $0 }.min() }

    func isPast(at now: Date) -> Bool { card == nil || wentOldAt.map { now >= $0 } ?? false }

    func fromEarlierDay(at now: Date) -> Bool { goneAt.map { now >= $0 } ?? false }

    func unlessEarlierDay(at now: Date) -> NextAnswer? { fromEarlierDay(at: now) ? nil : self }
}

extension WidgetFace {
    static func todayIsOld(listAt: Date?, listNow: Date? = nil, mode: WidgetMode, answer: NextAnswer?, now: Date) -> Bool {
        let next = mode == .timetable ? answer : nil
        return TodayAge.isOld(
            listAt: listAt, now: listNow ?? now, oldNext: next.flatMap { $0.isPast(at: now) ? $0 : nil },
            longest: TodayAge.widgetLongest)
    }
}
