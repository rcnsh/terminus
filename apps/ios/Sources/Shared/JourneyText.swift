import SwiftUI

enum JourneyText {
    static func saysLive(_ j: Journey, failed: Bool) -> Bool { j.live && !failed }

    static func leaveIn(_ a: NextAnswer, _ j: Journey, now: Date) -> String {
        if a.phase == "waiting" { return a.leaveHeadline(now: now) ?? L("Leave now") }
        guard let time = leaveTime(a, j, now: now) else { return L("Leave now") }
        return L("Leave in %@", time)
    }

    static func leaveTime(_ a: NextAnswer, _ j: Journey, now: Date) -> String? {
        secondsToLeave(a, j, now: now).map { left in
            if left >= 120 { return L("%@ min", "\((left + 30) / 60)") }
            if left >= 60 { return L("%@ min %@ s", "\(left / 60)", "\(left % 60)") }
            return L("%@ s", "\(max(1, left))")
        }
    }

    static func leaveHead(_ a: NextAnswer, _ j: Journey, now: Date, inks: Inks) -> AttributedString {
        let time = leaveTime(a, j, now: now)
        var s = AttributedString(leaveIn(a, j, now: now))
        s.foregroundColor = a.leaveLate ? inks.late : inks.ink
        if !a.leaveLate {
            if let time, let r = s.range(of: time) {
                s[r].foregroundColor = inks.accent
            } else if time == nil {
                s.foregroundColor = inks.accent
            }
        }
        return s
    }

    static func secondsToLeave(_ a: NextAnswer, _ j: Journey, now: Date) -> Int? {
        guard a.phase != "waiting", let at = a.leaveAt, j.leave != nil, now < at else { return nil }
        return Int(at.timeIntervalSince(now))
    }

    static func to(_ j: Journey) -> String { j.title ?? j.to }

    static func by(_ a: NextAnswer, _ j: Journey, now: Date) -> String? {
        guard a.phase != "waiting", let at = a.leaveAt, now < at else { return nil }
        return j.byText
    }

    static func arriveWhere(_ j: Journey) -> String? { j.slack ?? j.arriveWhere }

    static func busIn(_ j: Journey, now: Date) -> String? {
        guard let at = j.boardDate else { return nil }
        let left = Int(at.timeIntervalSince(now))
        guard left > 0 else { return nil }
        return inTime(left)
    }

    static func inTime(_ left: Int) -> String {
        if left >= 120 { return L("in %@ min", "\((left + 30) / 60)") }
        return left >= 60 ? L("in %@ min %@ s", "\(left / 60)", "\(left % 60)") : L("in %@ s", "\(left)")
    }

    static func leaves(left: Int) -> String {
        left > 60
            ? L("Leaves in %@ min %@ s", "\(left / 60)", "\(left % 60)")
            : left > 0
                ? L("Leaves in %@ s", "\(left)")
                : L("Left %@ min ago", "\(max(1, (-left + 59) / 60))")
    }
}
