import Foundation
import WidgetKit

@MainActor enum KeptDay {
    struct Asked {
        var last = 0
        var newestKept = 0
        var knownFrom: [String: Int] = [:]
        var undoKnownFrom: [String: Int] = [:]
        var taken: [String: Data] = [:]
        var unmarked: [String: Marks] = [:]
    }

    struct Marks {
        let isOut: Bool
        let back: Data?
        var outlivesSkip: Bool
        let newestKept: Int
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

    static func holdRow(_ key: String, on date: String?) {
        let row = DayPlan.datedKey(key, on: date)
        asked.taken[row] =
            Shared.lastDay.flatMap { DayPlan.row(key, on: date, in: $0) } ?? Shared.backInLastDay[row] ?? asked.taken[row]
            ?? Shared.lastDay.flatMap { DayPlan.row(key, on: date, in: $0, under: "removed") }
    }

    static func mark(_ key: String, on date: String?, as mark: TodayState.KeptMark?) {
        let row = DayPlan.datedKey(key, on: date)
        let skip = DayPlan.datedKey(DayPlan.everyTrip, on: date)
        let since = DayPlan.datedKey(DayPlan.sinceSkipped(key), on: date)
        var out = Shared.outOfLastDay
        let unmarked =
            asked.unmarked[row]
            ?? Marks(
                isOut: out.contains(row), back: Shared.backInLastDay[row], outlivesSkip: out.contains(since), newestKept: asked.newestKept)
        asked.unmarked[row] = unmarked
        out.subtract([row, since])
        var back: Data?
        switch mark {
        case .out(let untilList):
            asked.knownFrom[row] = untilList
            if untilList > asked.newestKept { out.insert(row) }
        case .back(let untilList, let outlivesSkip):
            asked.undoKnownFrom[row] = untilList
            if untilList > asked.newestKept, outlivesSkip || out.contains(skip) { back = asked.taken[row] }
            if outlivesSkip, out.contains(skip) {
                asked.knownFrom[since] = asked.knownFrom[skip]
                out.insert(since)
            }
        case nil where unmarked.newestKept == asked.newestKept:
            if unmarked.isOut { out.insert(row) }
            if unmarked.outlivesSkip { out.insert(since) }
            back = unmarked.back
        case nil: break
        }
        change {
            Shared.outOfLastDay = out
            Shared.backInLastDay[row] = back
        }
    }

    static func skipDay(on date: String, except putBack: Set<String>) {
        let rows = ([DayPlan.everyTrip] + putBack.map(DayPlan.sinceSkipped)).map { DayPlan.datedKey($0, on: date) }
        for row in rows { asked.knownFrom[row] = asked.last + 1 }
        forgetSkip()
        change { Shared.outOfLastDay = withoutSkip.union(rows) }
    }

    static func unskipDay() {
        forgetSkip()
        change { Shared.outOfLastDay = withoutSkip }
    }

    static func forgetAccount() { (asked.taken, asked.unmarked) = ([:], [:]) }

    private static func forgetSkip() {
        for row in asked.unmarked.keys { asked.unmarked[row]?.outlivesSkip = false }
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
