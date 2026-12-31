import SwiftUI

enum OfflineDay {
    static let classGrace: TimeInterval = 15 * 60
    static let homeFor: TimeInterval = 60 * 60

    enum Step: String { case leaveBy, leaveNow, onBus, noLeave, home, lesson }

    struct Pick {
        let item: DayPlan.Item
        let step: Step
    }

    static func sgtDate(_ now: Date) -> String {
        let c = Calendar.campus.dateComponents([.year, .month, .day], from: now)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    static func midnight(after now: Date) -> Date? {
        Calendar.campus.dateInterval(of: .day, for: now)?.end
    }

    static func next(_ day: DayPlan?, now: Date) -> Pick? {
        guard let day, day.date == sgtDate(now) else { return nil }
        var lesson: Pick?
        for item in day.items {
            if item.status == "done" || item.status == "skipped" { continue }
            guard let start = parseISODate(item.startsAt) else { continue }
            if item.kind == "class" {
                if now >= start.addingTimeInterval(classGrace) { continue }
                return Pick(item: item, step: step(item, start: start, now: now))
            }
            let end = item.endsAt.flatMap(parseISODate) ?? start.addingTimeInterval(homeFor)
            if now >= end { continue }
            if item.kind != "lesson" { return Pick(item: item, step: .home) }
            lesson = lesson ?? Pick(item: item, step: .lesson)
        }
        return lesson
    }

    private static func step(_ item: DayPlan.Item, start: Date, now: Date) -> Step {
        if let bus = item.onBus {
            let off = bus.arrive.flatMap(parseISODate) ?? start
            return item.line != nil && now < off ? .onBus : .noLeave
        }
        guard let leave = item.leave.flatMap({ parseISODate($0.at) }) else { return .noLeave }
        return now < leave ? .leaveBy : .leaveNow
    }

    private static func capitalised(_ s: String) -> String { s.prefix(1).uppercased() + s.dropFirst() }

    struct Lines {
        let head: String
        let big: String
        let how: String?
    }

    static func lines(_ p: Pick) -> Lines {
        let item = p.item
        let start = parseISODate(item.startsAt).map(campusTime) ?? ""
        if p.step == .home { return Lines(head: start, big: item.title, how: nil) }
        if p.step == .onBus || p.step == .noLeave || p.step == .lesson {
            return Lines(head: capitalised(L("starts %@", start)), big: item.title, how: p.step == .noLeave ? nil : item.line)
        }
        let head = "\(item.title) · \(L("starts %@", start))"
        let leave = item.leave
        let at = leave.flatMap { parseISODate($0.at) }
        let big: String
        if p.step == .leaveBy, let at {
            big = L("Leave by %@", L("~%@", campusTime(at)))
        } else {
            big = L("Leave now")
        }
        let how = leave.map { l in
            l.svc.map { L("%@ from %@", busName($0, paid: l.paid == true), l.stop ?? item.fromName ?? "") } ?? L("walk")
        }
        return Lines(head: head, big: big, how: how.map(capitalised))
    }

    static func menuTitle(_ p: Pick) -> String? {
        switch p.step {
        case .leaveBy: return p.item.leave.flatMap { parseISODate($0.at) }.map { L("Leave %@", L("~%@", campusTime($0))) }
        case .leaveNow: return L("Leave now")
        case .onBus, .noLeave, .home, .lesson: return nil
        }
    }
}

struct OfflineDetail: View {
    let pick: OfflineDay.Pick

    private var icon: String {
        if pick.step == .lesson { return "mappin.and.ellipse" }
        return pick.step != .onBus && pick.item.leave?.svc == nil ? "figure.walk" : "bus.fill"
    }

    var body: some View {
        if let how = OfflineDay.lines(pick).how {
            Label(how, systemImage: icon)
                .fontWeight(.semibold)
                .font(.callout)
                .frame(maxWidth: .infinity, alignment: .leading)
                .card()
        }
    }
}
