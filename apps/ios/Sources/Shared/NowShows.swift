import Foundation

enum NowShows {
    case nearby
    case checking
    case waiting(String)
    case offline(OfflineDay.Lines)
    case dayDone(NextAnswer)
    case journey(NextAnswer, Journey)
    case classPlan(NextAnswer)
    case plain(NextAnswer, old: Bool)

    static func of(
        nearby: Bool, answer a: NextAnswer?, onPlan: Bool, paired: Bool, error: String?, loading: Bool, day: DayPlan?, now: Date
    ) -> NowShows {
        if nearby { return .nearby }
        let a = a?.unlessEarlierDay(at: now)
        let old = a?.isPast(at: now) ?? false
        if onPlan, paired, error != nil, !loading, a == nil || old, let pick = OfflineDay.next(day, now: now) {
            return .offline(OfflineDay.lines(pick))
        }
        guard let a else { return loading || error == nil ? .checking : .waiting(L("No answer yet")) }
        if a.mode == "rest" || a.isFree || a.arrived { return old ? .plain(a, old: true) : .dayDone(a) }
        if let j = a.card?.journey, !old { return .journey(a, j) }
        if a.isClassPlan && !old { return .classPlan(a) }
        return .plain(a, old: old)
    }

    var isChecking: Bool {
        if case .checking = self { true } else { false }
    }

    var startsFrom: NextAnswer.Origin? {
        switch self {
        case .dayDone(let a), .journey(let a, _), .classPlan(let a), .plain(let a, old: false): a.origin
        default: nil
        }
    }

    var awaitsAnswer: Bool {
        if case .plain(_, old: true) = self { true } else { isChecking }
    }

    var room: CGFloat {
        switch self {
        case .nearby: 26
        case .dayDone: 72
        default: 34
        }
    }

    func road(now: Date) -> Road {
        if case .journey(let a, let j) = self { return Road.of(j, now: now, live: a.saysLive(at: now)) }
        return Road()
    }
    var road: Road { road(now: ServerClock.now) }
}

extension NextAnswer {
    var doneSub: String? {
        let upcoming = card?.upcoming
        return upcoming?.off ?? (upcoming == nil && !detail.isEmpty ? detail : nil)
    }
}
