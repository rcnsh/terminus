import Foundation

struct TodayState {
    enum UnansweredUndo { case givesWayToNewerLists, stands }

    struct Removed: Identifiable {
        let item: DayPlan.Item
        let before: String?
        let until: Date?
        var id: String { item.key }
    }

    struct Removal {
        let item: DayPlan.Item
        let date: String?
        let press: Int
        fileprivate let before: String?
        fileprivate let whole: [DayPlan.Item]
        fileprivate let asked: Int
        fileprivate let under: Int
        fileprivate let restsOnUndo: Int?
    }

    struct Undo {
        let key: String
        let date: String?
        let press: Int
    }

    enum KeptMark: Equatable {
        case out(untilList: Int)
        case back(untilList: Int, outlivesSkip: Bool)
    }

    struct FailedRemoval {
        let isShown: Bool
        let wasPutBack: Bool
        let wasSkippedSince: Bool
    }

    private struct Press {
        enum Kind { case out, back }

        let kind: Kind
        let number: Int
        let date: String?
        var item: DayPlan.Item?
        var whole: [DayPlan.Item] = []
        var untilList = Int.max
        var isTaken = false
        var until: Date?
    }

    private struct Skipped {
        let date: String?
        let press: Int
        let untilList: Int
    }

    var day: DayPlan?
    var listsAsked = 0
    private(set) var undoing: Set<String> = []

    private let unansweredUndo: UnansweredUndo
    private var listed: [DayPlan.Item]?
    private var listShown = 0
    private var newestList = 0
    private var leaving: [(item: DayPlan.Item, whole: [DayPlan.Item])] = []
    private var pressed: [String: [Press]] = [:]
    private var failedRemovals: [String: [Removal]] = [:]
    private var failedUndos: Set<Int> = []
    private var newestRemoval: [String: Removal] = [:]
    private var newestUndo: [String: Int] = [:]
    private var skipped: Skipped?

    private var presses = 0

    init(unansweredUndo: UnansweredUndo) { self.unansweredUndo = unansweredUndo }

    mutating func forgetAccount() {
        var next = TodayState(unansweredUndo: unansweredUndo)
        next.listsAsked = listsAsked
        next.newestList = newestList
        next.presses = presses
        self = next
    }
}

extension TodayState {
    mutating func press() -> Int {
        presses += 1
        return presses
    }
}

extension TodayState {
    mutating func takesList(asked: Int) -> Bool {
        guard asked > newestList else { return false }
        newestList = asked
        return true
    }

    mutating func start(with kept: DayPlan) { (day, listed) = (kept, kept.items) }

    mutating func show(_ list: DayPlan, asked: Int) {
        (day, listed, listShown) = (list, list.items, asked)
        failedRemovals = [:]
        refresh()
    }

    func isOut(_ key: String, removable: Bool) -> Bool {
        let last = last(key, on: day?.date)
        if removable, let skipped, skipped.untilList > listShown, isSkipped(last, on: day?.date) { return true }
        return last.map { $0.kind == .out && $0.untilList > listShown } ?? false
    }

    private func last(_ key: String, on date: String?) -> Press? { pressed[key]?.last { $0.date == date } }

    private func isSkipped(_ last: Press?, on date: String?) -> Bool {
        guard let skipped, skipped.date == date else { return false }
        return last.map { $0.kind == .out || $0.number < skipped.press } ?? true
    }

    private func missing(_ key: String) -> (item: DayPlan.Item, whole: [DayPlan.Item])? {
        let last = last(key, on: day?.date)
        let isSkipped = isSkipped(last, on: day?.date)
        if let last, last.kind == .back, last.untilList > listShown, let item = last.item, !(isSkipped && item.removable == true) {
            return (item, last.whole)
        }
        let removals = pressed[key]?.filter { $0.date == day?.date && $0.kind == .out } ?? []
        let failed = failedRemovals[key]?.last { removal in
            guard removal.date == day?.date,
                !removals.contains(where: { $0.number > removal.press || $0.untilList > removal.under })
            else { return false }
            if let undo = removal.restsOnUndo, failedUndos.contains(undo) { return false }
            return !(isSkipped && removal.item.removable == true && (skipped?.untilList ?? 0) > removal.asked)
        }
        return failed.map { ($0.item, $0.whole) }
    }

    private mutating func refresh() {
        guard day != nil, let listed else { return }
        var rows = listed
        let keys = Set(pressed.keys).union(failedRemovals.keys).filter { key in !listed.contains { $0.key == key } }
        let back = keys.compactMap(missing).sorted { ($0.item.startsAt, $0.item.key) < ($1.item.startsAt, $1.item.key) }
        for row in back { rows.putBack(row.item, asIn: row.whole) }
        rows.removeAll { isOut($0.key, removable: $0.removable == true) }
        day?.items = rows
    }
}

extension TodayState {
    mutating func remove(_ item: DayPlan.Item) -> Removal? {
        guard let day else { return nil }
        if listed == nil { listed = day.items }
        let key = item.key
        let at = day.items.firstIndex { $0.key == key } ?? 0
        let before = day.items.indices.contains(at + 1) ? day.items[at + 1].key : nil
        var whole = day.items
        leaving.removeAll { $0.item.key == key }
        for row in leaving { whole.putBack(row.item, asIn: row.whole) }
        leaving.append((item, whole))
        let undo = last(key, on: day.date).flatMap { $0.kind == .back && !($0.isTaken && $0.untilList <= listShown) ? $0.number : nil }
        let removal = Removal(
            item: item, date: day.date, press: press(), before: before, whole: whole, asked: listsAsked, under: listShown, restsOnUndo: undo
        )
        pressed[key, default: []].append(Press(kind: .out, number: removal.press, date: day.date))
        newestRemoval[key] = removal
        refresh()
        return removal
    }

    var removed: [Removed] {
        guard let day else { return [] }
        let shown = Set(day.items.map(\.key))
        let pressed = pressed.keys.compactMap { key -> Removed? in
            guard let last = last(key, on: day.date), last.kind == .out, last.untilList > listShown, !shown.contains(key),
                let removal = newestRemoval[key], removal.date == day.date
            else { return nil }
            return Removed(item: removal.item, before: removal.before, until: last.until)
        }
        let listed = day.removed.filter { row in
            let last = last(row.item.key, on: day.date)
            let isPutBack = last?.kind == .back && last.map { $0.untilList > listShown } == true
            return !shown.contains(row.item.key) && !isPutBack && !pressed.contains { $0.id == row.item.key }
        }
        return (pressed + listed.map { Removed(item: $0.item, before: nil, until: $0.until) })
            .sorted { ($0.item.startsAt, $0.id) < ($1.item.startsAt, $1.id) }
    }

    func stands(_ removal: Removal) -> Bool { last(removal.item.key, on: removal.date)?.number == removal.press }

    private mutating func taken(_ key: String, press: Int) {
        guard let its = pressed[key]?.first(where: { $0.number == press }) else { return }
        let until = listsAsked + 1
        pressed[key]?.removeAll { $0.date == its.date && $0.number < press }
        guard let at = pressed[key]?.firstIndex(where: { $0.number == press }) else { return }
        pressed[key]?[at].isTaken = true
        pressed[key]?[at].untilList = until
        refresh()
    }

    private mutating func failed(_ key: String, press: Int) -> Bool {
        guard pressed[key]?.contains(where: { $0.number == press }) == true else { return false }
        pressed[key]?.removeAll { $0.number == press }
        return true
    }

    private mutating func hasLeft(_ removal: Removal) {
        if newestRemoval[removal.item.key]?.press == removal.press { leaving.removeAll { $0.item.key == removal.item.key } }
    }

    mutating func removalTaken(_ removal: Removal, until: Date? = nil) {
        let key = removal.item.key
        hasLeft(removal)
        taken(key, press: removal.press)
        if let at = pressed[key]?.firstIndex(where: { $0.number == removal.press }) { pressed[key]?[at].until = until }
    }

    mutating func removalFailed(_ removal: Removal) -> FailedRemoval? {
        let key = removal.item.key
        hasLeft(removal)
        if failed(key, press: removal.press) {
            failedRemovals[key, default: []].append(removal)
            failedRemovals[key]?.sort { $0.press < $1.press }
        }
        refresh()
        guard newestRemoval[key]?.press == removal.press else { return nil }
        let isShown = day?.date == removal.date && day?.items.contains { $0.key == key } == true
        let putBack = max(newestUndo[key, default: 0], pressed[key]?.last { $0.date == removal.date && $0.kind == .back }?.number ?? 0)
        let wasSkippedSince = isSkipped(last(key, on: removal.date), on: removal.date) && (skipped?.untilList ?? 0) > removal.asked
        return FailedRemoval(isShown: isShown, wasPutBack: putBack > removal.press, wasSkippedSince: wasSkippedSince)
    }

    mutating func leaveOut(_ key: String, on date: String, press: Int) {
        takeLate(Press(kind: .out, number: press, date: date), for: key)
    }

    mutating func putBack(_ key: String, on date: String, press: Int) {
        var back = Press(kind: .back, number: press, date: date)
        let rows = day?.date == date ? listed : nil
        if let rows, let row = rows.first(where: { $0.key == key }) {
            (back.item, back.whole) = (row, rows)
        } else if let removal = newestRemoval[key], removal.date == date {
            (back.item, back.whole) = (removal.item, removal.whole)
        } else if let rows {
            back.whole = rows
        }
        takeLate(back, for: key)
    }

    mutating func takeRow(of key: String, from kept: DayPlan?) {
        guard let kept, let row = kept.items.first(where: { $0.key == key }),
            let at = pressed[key]?.lastIndex(where: { $0.date == kept.date && $0.kind == .back }), pressed[key]?[at].item == nil
        else { return }
        pressed[key]?[at].item = row
        pressed[key]?[at].whole = kept.items
        refresh()
    }

    private mutating func takeLate(_ press: Press, for key: String) {
        guard pressed[key]?.contains(where: { $0.date == press.date && $0.isTaken && $0.number > press.number }) != true else { return }
        pressed[key, default: []].append(press)
        pressed[key]?.sort { $0.number < $1.number }
        taken(key, press: press.number)
    }
}

extension TodayState {
    mutating func undoRemoval(_ key: String) -> Undo? {
        guard let day, let note = removed.first(where: { $0.id == key }) else { return nil }
        var whole = listed ?? day.items
        if let removal = newestRemoval[key], removal.date == day.date {
            whole = removal.whole
        } else if !whole.contains(where: { $0.key == key }) {
            whole.insert(note.item, at: whole.firstIndex { $0.startsAt > note.item.startsAt } ?? whole.endIndex)
        }
        let undo = Undo(key: key, date: day.date, press: press())
        undoing.insert(key)
        newestUndo[key] = undo.press
        pressed[key, default: []].append(
            Press(
                kind: .back, number: undo.press, date: day.date, item: note.item, whole: whole,
                untilList: unansweredUndo == .stands ? .max : listsAsked + 1))
        refresh()
        return undo
    }

    mutating func undoTaken(_ undo: Undo) {
        answered(undo)
        taken(undo.key, press: undo.press)
    }

    mutating func undoFailed(_ undo: Undo) -> Bool {
        answered(undo)
        failedUndos.insert(undo.press)
        _ = failed(undo.key, press: undo.press)
        refresh()
        return newestRemoval[undo.key].map { $0.press < undo.press } ?? true
    }

    private mutating func answered(_ undo: Undo) {
        if newestUndo[undo.key] == undo.press { undoing.remove(undo.key) }
    }
}

extension TodayState {
    mutating func skipDay(on date: String?, press: Int) {
        skipped = Skipped(date: date, press: press, untilList: listsAsked + 1)
        refresh()
    }

    mutating func unskipDay(kept: DayPlan? = nil) {
        skipped = nil
        if listShown == 0, let kept, kept.date == day?.date { listed = kept.items }
        refresh()
    }

    func keptMark(_ key: String, on date: String?) -> KeptMark? {
        guard let last = pressed[key]?.last(where: { $0.date == date && ($0.kind == .back || $0.isTaken) }) else { return nil }
        switch last.kind {
        case .out: return .out(untilList: last.untilList)
        case .back: return .back(untilList: last.untilList, outlivesSkip: !isSkipped(last, on: date))
        }
    }

    func keysPressed(on date: String?) -> [String] { pressed.filter { $0.value.contains { $0.date == date } }.keys.sorted() }

    func keysOutlivingSkip(on date: String) -> Set<String> {
        Set(
            pressed.keys.filter { key in
                if case .back(_, outlivesSkip: true) = keptMark(key, on: date) { true } else { false }
            })
    }
}
