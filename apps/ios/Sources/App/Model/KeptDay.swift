import Foundation
import WidgetKit

@MainActor enum KeptDay {
    struct Asked {
        var last = 0
        var newestKept = 0
        var knownFrom: [String: Int] = [:]
        var undoKnownFrom: [String: Int] = [:]
        var taken: [String: Data] = [:]
    }

    static var asked = Asked()
    static var redrawWidgets = {
        WidgetCenter.shared.reloadTimelines(ofKind: "next")
        WidgetCenter.shared.reloadTimelines(ofKind: "places")
    }

    static func ask() -> Int {
        asked.last += 1
        return asked.last
    }

    static func keep(_ data: Data, asked number: Int, at: Date) {
        guard number > asked.newestKept else { return }
        asked.newestKept = number
        change {
            (Shared.lastDay, Shared.lastDayAt) = (data, at)
            Shared.outOfLastDay = Shared.outOfLastDay.filter { asked.knownFrom[$0, default: 0] > number }
            Shared.backInLastDay = Shared.backInLastDay.filter { asked.undoKnownFrom[$0.key, default: 0] > number }
        }
    }

    static func removing(_ key: String, on date: String?) {
        let row = DayPlan.datedKey(key, on: date)
        asked.taken[row] = Shared.lastDay.flatMap { DayPlan.row(key, on: date, in: $0) } ?? Shared.backInLastDay[row]
    }

    static func leaveOut(_ key: String, on date: String?) {
        let row = DayPlan.datedKey(key, on: date)
        asked.knownFrom[row] = asked.last + 1
        change {
            Shared.outOfLastDay.insert(row)
            Shared.backInLastDay[row] = nil
        }
    }

    static func undone(_ key: String, on date: String?) {
        let row = DayPlan.datedKey(key, on: date)
        guard let taken = asked.taken[row] else { return }
        asked.undoKnownFrom[row] = asked.last + 1
        change { Shared.backInLastDay[row] = taken }
    }

    static func putBack(_ key: String, on date: String?) {
        let skip = DayPlan.datedKey(DayPlan.everyTrip, on: date)
        let since = DayPlan.datedKey(DayPlan.sinceSkipped(key), on: date)
        asked.knownFrom[since] = asked.knownFrom[skip]
        change {
            var out = Shared.outOfLastDay
            out.remove(DayPlan.datedKey(key, on: date))
            if out.contains(skip) { out.insert(since) }
            Shared.outOfLastDay = out
        }
    }

    static func undoFailed(_ key: String, on date: String?, fromListsBefore taken: Int?) {
        let row = DayPlan.datedKey(key, on: date)
        change {
            var out = Shared.outOfLastDay
            out.remove(DayPlan.datedKey(DayPlan.sinceSkipped(key), on: date))
            if let taken, taken > asked.newestKept {
                asked.knownFrom[row] = taken
                out.insert(row)
            }
            Shared.outOfLastDay = out
            Shared.backInLastDay[row] = nil
        }
    }

    static func skipDay(on date: String, except putBack: Set<String>) {
        let rows = ([DayPlan.everyTrip] + putBack.map(DayPlan.sinceSkipped)).map { DayPlan.datedKey($0, on: date) }
        for row in rows { asked.knownFrom[row] = asked.last + 1 }
        change { Shared.outOfLastDay = withoutSkip.union(rows) }
    }

    static func unskipDay() {
        change { Shared.outOfLastDay = withoutSkip }
    }

    private static var withoutSkip: Set<String> {
        Shared.outOfLastDay.filter {
            let key = $0.split(separator: " ", maxSplits: 1, omittingEmptySubsequences: false).last ?? ""
            return key != DayPlan.everyTrip && !key.hasPrefix(DayPlan.sinceSkipped(""))
        }
    }

    private static func change(_ apply: () -> Void) {
        let before = rows
        apply()
        if rows != before { redrawWidgets() }
    }

    private static var rows: [String]? { WidgetStore.day()?.items.map(\.key) }
}
