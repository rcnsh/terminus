struct TodayState {
    enum UnansweredUndo { case givesWayToNewerLists, stands }

    struct Removed: Identifiable {
        let id: Int
        let item: DayPlan.Item
        let at: Int
        let before: String?
        var failed = false
    }

    struct Removal {
        let item: DayPlan.Item
        let date: String?
        let press: Int
        fileprivate let at: Int
        fileprivate let whole: [DayPlan.Item]
        fileprivate let asked: Int
    }

    struct Undo {
        let key: String
        let date: String?
        let press: Int
        fileprivate let removal: Int?
    }

    struct FailedRemoval {
        let isShown: Bool
        let wasPutBack: Bool
        let wasSkippedSince: Bool
    }

    private struct Gone {
        let date: String?
        var untilList = Int.max
    }

    private struct PutBack {
        let item: DayPlan.Item
        let whole: [DayPlan.Item]
        let date: String?
        var untilList = 0
        var isAnswered = false
        var isOnlyHere = false
    }

    private struct Skipped {
        let date: String?
        let untilList: Int
        var putBack: Set<String>
    }

    var day: DayPlan?
    var removed: Removed?
    var listsAsked = 0
    private(set) var undoing: Set<String> = []

    private let unansweredUndo: UnansweredUndo
    private var listed: [DayPlan.Item]?
    private var listShown = 0
    private var newestList = 0
    private var leaving: [(item: DayPlan.Item, whole: [DayPlan.Item])] = []
    private var gone: [String: Gone] = [:]
    private var undone: Set<String> = []
    private var putBackByHand: Set<String> = []
    private var takenOut: [String: PutBack] = [:]
    private var putBack: [String: PutBack] = [:]
    private var newestRemoval: [String: Int] = [:]
    private var newestUndo: [String: Int] = [:]
    private var skipped: Skipped?

    private var presses = 0
    private var newestCardPress = 0
    private var cardsAsked = 0
    private var newestCard: [Target: Int] = [:]
    private var notes = 0

    init(unansweredUndo: UnansweredUndo) { self.unansweredUndo = unansweredUndo }

    mutating func forgetAccount() {
        var next = TodayState(unansweredUndo: unansweredUndo)
        next.listsAsked = listsAsked
        next.newestList = newestList
        next.presses = presses
        next.newestCardPress = newestCardPress
        next.cardsAsked = cardsAsked
        next.newestCard = newestCard
        next.notes = notes
        self = next
    }
}

extension TodayState {
    mutating func press() -> Int {
        presses += 1
        return presses
    }

    mutating func takesCard(fromPress press: Int) -> Bool {
        guard press > newestCardPress else { return false }
        newestCardPress = press
        return true
    }

    mutating func askForCard() -> Int {
        cardsAsked += 1
        return cardsAsked
    }

    func isNews(card: Int, for target: Target) -> Bool { card > newestCard[target, default: 0] }

    mutating func took(card: Int, for target: Target) { newestCard[target] = card }

    mutating func replacedCard(for target: Target) { took(card: askForCard(), for: target) }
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
        putBack = putBack.filter { _, back in
            back.untilList > asked || (!back.isAnswered && unansweredUndo == .givesWayToNewerLists)
        }
        for key in putBack.keys { putBack[key]?.isOnlyHere = false }
        listPutBacks()
        day?.items = listed ?? []
        hideWhatIsOut()
    }

    var known: [DayPlan.Item] { listed ?? day?.items ?? [] }

    func isOut(_ key: String, removable: Bool) -> Bool {
        if removable, isSkipped, skipped?.putBack.contains(key) == false { return true }
        guard let gone = gone[key], !undone.contains(key) else { return false }
        return gone.untilList > listShown && gone.date == day?.date
    }

    private func isOut(_ item: DayPlan.Item) -> Bool { isOut(item.key, removable: item.removable == true) }

    private var isSkipped: Bool { skipped.map { $0.untilList > listShown && $0.date == day?.date } ?? false }

    private func isSkippedSince(_ back: PutBack) -> Bool {
        skipped.map { $0.date == back.date && back.item.removable == true && !$0.putBack.contains(back.item.key) } ?? false
    }

    private mutating func hideWhatIsOut() {
        guard let left = day?.items.filter({ !isOut($0) }) else { return }
        day?.items = left
    }

    private mutating func listPutBacks() {
        for back in putBack.values.sorted(by: { ($0.item.startsAt, $0.item.key) < ($1.item.startsAt, $1.item.key) }) {
            list(back)
        }
    }

    private mutating func list(_ back: PutBack) {
        guard var rows = listed else { return }
        let key = back.item.key
        let isMissing = back.date == day?.date && !rows.contains { $0.key == key }
        if isMissing { putBack[key]?.isOnlyHere = true }
        guard isMissing, back.untilList > listShown else { return }
        rows.putBack(back.item, asIn: back.whole)
        listed = rows
    }

    private mutating func showPutBack(_ key: String) {
        guard let back = putBack[key] else { return }
        list(back)
        guard back.date == day?.date, back.untilList > listShown, !isOut(back.item) else { return }
        day?.items.putBack(listed?.first { $0.key == key } ?? back.item, asIn: listed ?? back.whole)
    }
}

extension TodayState {
    mutating func remove(_ item: DayPlan.Item) -> Removal? {
        guard let day else { return nil }
        let at = day.items.firstIndex { $0.key == item.key } ?? 0
        let before = day.items.indices.contains(at + 1) ? day.items[at + 1].key : nil
        var whole = day.items
        leaving.removeAll { $0.item.key == item.key }
        for row in leaving { whole.putBack(row.item, asIn: row.whole) }
        leaving.append((item, whole))
        gone[item.key] = Gone(date: day.date)
        undone.remove(item.key)
        putBackByHand.remove(item.key)
        takenOut[item.key] = PutBack(item: item, whole: whole, date: day.date)
        putBack[item.key] = nil
        self.day?.items.removeAll { $0.key == item.key }
        removed = note(item, at: at, before: before)
        let mine = press()
        newestRemoval[item.key] = mine
        return Removal(item: item, date: day.date, press: mine, at: at, whole: whole, asked: listsAsked)
    }

    private mutating func note(_ item: DayPlan.Item, at: Int, before: String?, failed: Bool = false) -> Removed {
        notes += 1
        return Removed(id: notes, item: item, at: at, before: before, failed: failed)
    }

    mutating func removalTaken(_ removal: Removal) -> Bool {
        let key = removal.item.key
        guard newestRemoval[key] == removal.press else { return false }
        leaving.removeAll { $0.item.key == key }
        let until = listsAsked + 1
        gone[key]?.untilList = until
        return gone[key] != nil && !undone.contains(key)
    }

    mutating func removalFailed(_ removal: Removal) -> FailedRemoval? {
        let item = removal.item
        guard newestRemoval[item.key] == removal.press else { return nil }
        leaving.removeAll { $0.item.key == item.key }
        gone[item.key] = nil
        undone.remove(item.key)
        if removed?.item.key == item.key { removed = nil }
        let row = listed?.first { $0.key == item.key }
        let wasSkippedSince =
            skipped.map { $0.date == removal.date && $0.untilList > removal.asked && !$0.putBack.contains(item.key) } ?? false
        let isShown = day != nil && day?.date == removal.date && !(wasSkippedSince && row == nil) && !isOut(item)
        if isShown { day?.items.putBack(row ?? item, asIn: row == nil ? removal.whole : listed ?? []) }
        return FailedRemoval(isShown: isShown, wasPutBack: putBackByHand.contains(item.key), wasSkippedSince: wasSkippedSince)
    }

    mutating func sayFailed(_ removal: Removal) {
        removed = note(removal.item, at: removal.at, before: removal.item.key, failed: true)
    }

    mutating func leaveOut(_ key: String, on date: String) {
        gone[key] = Gone(date: date, untilList: listsAsked + 1)
        undone.remove(key)
        putBack[key] = nil
        if day?.date == date { day?.items.removeAll { $0.key == key } }
    }
}

extension TodayState {
    mutating func undoRemoval() -> Undo? {
        guard let note = removed, !note.failed else { return nil }
        removed = nil
        let key = note.item.key
        let mine = press()
        undoing.insert(key)
        undone.insert(key)
        putBackByHand.insert(key)
        newestUndo[key] = mine
        skipped?.putBack.insert(key)
        putBack[key] = takenOut[key]
        let until = unansweredUndo == .stands ? Int.max : listsAsked + 1
        putBack[key]?.untilList = until
        showPutBack(key)
        return Undo(key: key, date: takenOut[key]?.date, press: mine, removal: newestRemoval[key])
    }

    func isNewest(_ undo: Undo) -> Bool { newestRemoval[undo.key] == undo.removal }

    mutating func undoTaken(_ undo: Undo) -> Bool {
        answered(undo)
        guard isNewest(undo) else { return false }
        let key = undo.key
        if undone.remove(key) != nil { gone[key] = nil }
        putBack[key]?.isAnswered = true
        guard let back = putBack[key], !isSkippedSince(back) else { return false }
        let until = listsAsked + 1
        putBack[key]?.untilList = until
        showPutBack(key)
        return true
    }

    mutating func undoFailed(_ undo: Undo) -> Int? {
        answered(undo)
        guard isNewest(undo) else { return nil }
        let key = undo.key
        let wasUndone = undone.remove(key) != nil
        newestUndo[key] = nil
        skipped?.putBack.remove(key)
        if putBack.removeValue(forKey: key)?.isOnlyHere == true {
            listed?.removeAll { $0.key == key }
            day?.items.removeAll { $0.key == key }
        }
        hideWhatIsOut()
        guard wasUndone, let until = gone[key]?.untilList, until != .max else { return nil }
        return until
    }

    private mutating func answered(_ undo: Undo) {
        if newestUndo[undo.key] == undo.press { undoing.remove(undo.key) }
    }
}

extension TodayState {
    mutating func skipDay(on date: String?, press: Int) -> Set<String> {
        let wasSkipped = isSkipped
        let since = Set(newestUndo.filter { $0.value > press }.keys)
        skipped = Skipped(date: date, untilList: listsAsked + 1, putBack: since)
        if unansweredUndo == .stands {
            let until = listsAsked + 1
            for key in putBack.keys where !since.contains(key) { putBack[key]?.untilList = until }
        }
        if wasSkipped, !isSkipped, let listed { day?.items = listed }
        hideWhatIsOut()
        return since
    }

    mutating func unskipDay(kept: DayPlan? = nil) {
        let wasSkipped = isSkipped
        skipped = nil
        guard let date = day?.date else { return }
        if listed == nil, let kept, kept.date == date {
            day?.items = kept.items
        } else if wasSkipped, let listed {
            day?.items = listed
        }
        hideWhatIsOut()
        for key in putBack.keys.sorted() { showPutBack(key) }
    }
}
