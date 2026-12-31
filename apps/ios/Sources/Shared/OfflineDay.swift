import Foundation

enum OfflineDay {
    static let classGrace: TimeInterval = 15 * 60
    static let homeFor: TimeInterval = 60 * 60

    enum Step: String { case leaveBy, leaveNow, onBus, noLeave, home, lesson }

    struct Pick {
        let item: DayPlan.Item
        let step: Step
    }

    private static let isoDay = Date.ISO8601FormatStyle(timeZone: .campus).year().month().day()

    static func sgtDate(_ now: Date) -> String { now.formatted(isoDay) }

    static func midnight(after d: Date) -> Date? {
        Calendar.campus.dateInterval(of: .day, for: d)?.end
    }

    static func next(_ day: DayPlan?, now: Date) -> Pick? {
        guard let day, day.date == sgtDate(now) else { return nil }
        var lesson: Pick?
        for item in day.items where item.status != "done" && item.status != "skipped" {
            guard let starts = item.starts else { continue }
            if item.kind == "class" {
                if now >= starts.addingTimeInterval(classGrace) { continue }
                return Pick(item: item, step: classStep(item, starts: starts, now: now))
            }
            let end = item.endsAt.flatMap(parseISODate) ?? starts.addingTimeInterval(homeFor)
            if now >= end { continue }
            if item.kind != "lesson" { return Pick(item: item, step: .home) }
            lesson = lesson ?? Pick(item: item, step: .lesson)
        }
        return lesson
    }

    private static func offAt(_ item: DayPlan.Item, starts: Date) -> Date? {
        item.onBus.map { $0.arrive.flatMap(parseISODate) ?? starts }
    }

    private static func classStep(_ item: DayPlan.Item, starts: Date, now: Date) -> Step {
        if let off = offAt(item, starts: starts) { return item.line != nil && now < off ? .onBus : .noLeave }
        guard let leave = item.leave.flatMap({ parseISODate($0.at) }) else { return .noLeave }
        return now < leave ? .leaveBy : .leaveNow
    }

    static func nextChange(_ day: DayPlan?, now: Date) -> Date? {
        guard let day, day.date == sgtDate(now) else { return nil }
        let marks = day.items.filter { $0.status != "done" && $0.status != "skipped" }.flatMap { item -> [Date] in
            guard let starts = item.starts else { return [] }
            if item.kind == "class" {
                return [
                    item.leave.flatMap { parseISODate($0.at) }, offAt(item, starts: starts), starts.addingTimeInterval(classGrace),
                ].compactMap { $0 }
            }
            return [item.endsAt.flatMap(parseISODate) ?? starts.addingTimeInterval(homeFor)]
        }
        return marks.filter { $0 > now }.min()
    }

    struct Lines: Equatable {
        let head: String
        let big: String
        let how: String?
    }

    static func lines(_ p: Pick) -> Lines {
        let item = p.item
        let starts = item.starts.map(campusTime) ?? ""
        if p.step == .home { return Lines(head: starts, big: item.title, how: nil) }
        if p.step == .onBus || p.step == .noLeave || p.step == .lesson {
            return Lines(head: L("starts %@", starts), big: item.title, how: p.step == .noLeave ? nil : item.line)
        }
        let at = item.leave.flatMap { parseISODate($0.at) }
        let big = p.step == .leaveBy && at != nil ? L("Leave by %@", L("~%@", campusTime(at!))) : L("Leave now")
        var how: String?
        if let svc = item.leave?.svc {
            how = L("%@ from %@", item.leave?.paid == true ? "\(svc) ($)" : svc, item.leave?.stop ?? item.fromName ?? "")
        } else if at != nil {
            how = L("walk")
        }
        let first = how.map { $0.prefix(1).uppercased(with: Lang.locale) + $0.dropFirst() }
        return Lines(head: "\(item.title) · \(L("starts %@", starts))", big: big, how: first)
    }
}
