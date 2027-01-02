import Foundation

struct NearbyModel {
    let paired: Bool
    let all: [NearbyStop]?
    let swap: WidgetSwap.Swap?
    let fetchedAt: Date?
    let error: String?
    var now: Date
    let skew: TimeInterval
    let slot: String?
    let refresh: Bool
    var standIn = false
    var hasButton = true
    var beside: NearbyStop?
    var origin = NearbyShared.Origin.here

    var stops: [NearbyStop]? { all.map { WidgetSwap.order($0, swap, now: now) } }
    var first: NearbyStop? { stops?.first }

    func busesAt(_ stop: NearbyStop) -> [StopBus] {
        let current = !aged && (error == nil || error == WidgetFace.updating)
        return NearbyBoard.buses(stop, fetchedAt: fetchedAt ?? .distantPast, now: now, skew: skew).map {
            var b = $0
            b.current = current
            return b
        }
    }

    var buses: [StopBus] { first.map(busesAt) ?? [] }

    func with(beside: NearbyStop?) -> NearbyModel {
        var m = self
        m.beside = beside
        return m
    }

    var shown: [StopBus] { buses + (beside.map(busesAt) ?? []) }

    private var aged: Bool { fetchedAt.map { now.timeIntervalSince($0) > WidgetMode.nearbyOld } ?? true }

    var old: Bool {
        let shown = shown
        return first != nil && aged && (shown.isEmpty || shown.contains { !$0.first })
    }

    var missing: [String] {
        guard let first, shown.contains(where: \.first) else { return [] }
        let none = L("No live data")
        return first.available ? first.starts?.note.map { [$0, none] } ?? [] : [none]
    }

    var warning: String? {
        if let error, error != WidgetFace.updating, first != nil, !shown.isEmpty || !old { return error }
        if old { return fetchedAt.map { L("Times may be old · %@", clock($0)) } }
        return missing.first
    }

    var notes: [String] {
        if error == WidgetFace.updating { return [L("Updating…")] }
        guard let warning else { return [] }
        if warning == missing.first { return missing }
        return old && warning != error ? [warning, L("Times may be old")] : [warning]
    }

    var nowText: String? { aged ? nil : clock(now) }

    private var minuteStarts: [Date] {
        guard let fetchedAt else { return [] }
        let end = fetchedAt.addingTimeInterval(WidgetMode.nearbyOld)
        let first = ((now.timeIntervalSince1970 + skew) / 60).rounded(.down) * 60 + 60 - skew
        return stride(from: first.rounded(.up), through: end.timeIntervalSince1970, by: 60).map(Date.init(timeIntervalSince1970:))
    }

    func moments(both: Bool, until: Date) -> [Date] {
        guard let fetchedAt, first != nil else { return [] }
        return [fetchedAt.addingTimeInterval(WidgetMode.nearbyOld + 1)] + minuteStarts + redraws(both: both, until: until)
    }

    func drawn(both: Bool, at t: Date) -> [NearbyStop] {
        var then = self
        then.now = t
        guard let stops = then.stops, let first = stops.first else { return [] }
        return [first] + [both ? NearbyBoard.beside(stops, buses: then.busesAt) : nil].compactMap { $0 }
    }

    func running(both: Bool) -> Bool {
        guard let stops, let first = stops.first else { return false }
        let beside = NearbyBoard.beside(stops) { NearbyBoard.asRead($0, fetchedAt: fetchedAt ?? .distantPast, now: now, skew: skew) }
        return (both ? [first, beside].compactMap { $0 } : [first]).contains { s in s.board.contains { $0.etaS != nil } }
    }

    func redraws(both: Bool, until: Date) -> [Date] {
        guard let fetchedAt else { return [] }
        return NearbyBoard.redraws(
            { drawn(both: both, at: $0) }, of: all ?? [], fetchedAt: fetchedAt, now: now, until: until,
            minutesUntil: fetchedAt.addingTimeInterval(WidgetMode.nearbyOld), skew: skew)
    }

    func minutes(_ b: StopBus) -> Int? { old || b.first ? nil : NearbyBoard.minutesLeft(b.at, now: now) }

    func clock(_ d: Date) -> String { shortCampusTime(d.addingTimeInterval(skew)) }

    func timeText(_ b: StopBus) -> String { (b.live || b.first ? "" : "~") + clock(b.at) }

    func firstLabels(_ b: StopBus) -> [String] {
        NearbyBoard.firstLabels(b.at.addingTimeInterval(skew), now: now.addingTimeInterval(skew))
    }

    func nextLine(_ b: StopBus, _ shown: [StopBus]) -> String {
        guard let next = b.next else { return b.endsHere ? L("Ends here") : "" }
        if let end = NearbyBoard.endIfNeeded(b, shown: shown) { return L("Next %@, to %@", next, end) }
        return L("Next %@", next)
    }

    func laterLine(_ b: StopBus) -> String {
        b.later.isEmpty ? "" : L("then %@", b.later.prefix(2).map(clock).joined(separator: L(", ")))
    }

    var title: String {
        guard paired else { return "terminus" }
        return first.map { $0.stop.longName ?? $0.stop.name } ?? L("Nearby")
    }

    var shortTitle: String { paired ? first?.stop.name ?? title : title }

    var originTitle: String? { origin.label.flatMap { from in first.map { "\(from) · \($0.stop.name)" } } }

    var nextBuses: [String] {
        guard let stop = first?.stop else { return [] }
        return originTitle.map { [$0] } ?? [stop.longName ?? stop.name, stop.name].map { L("Next buses · %@", $0) } + [stop.name]
    }

    typealias Noted = (head: String?, note: String)

    func noted(_ heads: [String], orJust from: String?) -> [Noted] { noted(heads, notes) + notes.map { (from, $0) } }

    var notedBuses: [Noted] {
        let short = L("Couldn't load")
        let isLong = error.map { $0 == warning && $0.count > short.count } ?? false
        return noted(nextBuses, notes + (isLong ? [short] : [])) + notes.map { (origin.label, $0) }
    }

    private func noted(_ heads: [String], _ notes: [String]) -> [Noted] { notes.flatMap { note in heads.map { ($0, note) } } }

    func walk(_ stop: NearbyStop) -> String? {
        guard origin == .here, let s = stop.walkS else { return nil }
        return s < 60 ? L("here") : L("%@ min walk", "\((s + 30) / 60)")
    }

    func empty(_ stop: NearbyStop) -> String {
        if aged { return hasButton ? L("Tap ↻ to refresh") : L("Open terminus to refresh") }
        return stop.available ? L("No buses due") : L("No live data")
    }

    var problem: String? {
        let shown = shown
        if !paired { return error ?? L("Open terminus to start") }
        if error == WidgetFace.updating && (first == nil || shown.isEmpty) { return L("Checking…") }
        guard let stops else {
            return error ?? (hasButton ? L("Tap ↻ to see the buses near you") : L("Open terminus to see the buses near you"))
        }
        guard let first = stops.first else { return error ?? L("No stops near you") }
        guard shown.isEmpty else { return nil }
        return (old ? error : nil) ?? empty(first)
    }

    var spoken: String {
        if standIn { return L("Checking…") }
        let buses = buses
        let stale = old ? L("These times are old") : warning
        guard let first, problem == nil else { return Spoken.sentences(origin.near, stale, problem) }
        let parts = buses.first?.first == true ? spokenStarts(buses) : spokenDue(Array(buses.prefix(3)))
        return Spoken.sentences(
            [origin.near, first.stop.longName ?? first.stop.name] + (parts.isEmpty ? [empty(first)] : parts) + [warning])
    }

    private func spokenDue(_ buses: [StopBus]) -> [String] {
        let each = buses.map { b in
            let due = [b.svc, timeText(b), minutes(b).map { NearbyBoard.minutesText($0, live: b.live) }].compactMap { $0 }
            let ends = b.endsHere ? L("Ends here") : ""
            return [due.joined(separator: " "), ends, laterLine(b)].filter { !$0.isEmpty }.joined(separator: " · ")
        }
        return buses.allSatisfy { $0.later.isEmpty && !$0.endsHere } && !each.isEmpty ? [each.joined(separator: " · ")] : each
    }

    private func spokenStarts(_ buses: [StopBus]) -> [String] {
        var days: [(label: String, buses: [String])] = []
        for b in buses {
            let label = firstLabels(b)[0]
            if days.last?.label != label { days.append((label, [])) }
            days[days.count - 1].buses.append("\(b.svc) \(timeText(b))")
        }
        return days.map { ([$0.label] + $0.buses).joined(separator: " · ") }
    }
}
