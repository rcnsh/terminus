import SwiftUI
import WidgetKit

struct BusEntry: TimelineEntry {
    var date: Date
    var paired: Bool
    var plan: NextAnswer?
    var error: String?
    var slot: WidgetStore.Slot?
    var slotID: String?
    var day: DayPlan?
    var dayAt: Date?
    var daySkew: TimeInterval = 0
    var added: [(code: String, label: String)] = []
    var nearby: [NearbyStop]?
    var nearbyOrigin = NearbyShared.Origin.here
    var nearbyAt: Date?
    var nearbyPlaced = false
    var nearbyError: String?
    var sample = false

    var serverNow: Date { date.addingTimeInterval(ServerClock.skew) }
}

struct BusProvider: TimelineProvider {
    let kind: String

    func placeholder(in context: Context) -> BusEntry { Self.sampleEntry(kind: kind, family: context.family) }

    func getSnapshot(in context: Context, completion: @escaping @Sendable (BusEntry) -> Void) {
        let e = Self.entry(kind: kind, family: context.family, at: Date())
        completion(e.plan == nil && context.isPreview ? Self.sampleEntry(kind: kind, family: context.family) : e)
    }

    func getTimeline(in context: Context, completion: @escaping @Sendable (Timeline<BusEntry>) -> Void) {
        let kind = kind
        let family = context.family
        let asked = Date()
        Task {
            let (widget, slot) = ("\(kind).\(family)", Self.slotID(kind: kind, family: family))
            let turn = WidgetReload.turnToKeep(widget, slot: slot)
            if turn == nil { await WidgetReload.refreshIfDue(widget: widget, slot: slot) }
            let timeline = Self.timeline(kind: kind, family: family, keeping: turn)
            WidgetTiming.log(asked: asked, kind: kind, family: family)
            completion(timeline)
        }
    }

    static func slotID(kind: String, family: WidgetFamily) -> String? {
        switch (kind, family) {
        case ("next", .systemLarge): "next.large"
        case ("places", .systemMedium): "places.medium"
        case ("places", .systemLarge): "places.large"
        default: nil
        }
    }

    static func entry(kind: String, family: WidgetFamily, at date: Date) -> BusEntry {
        let id = slotID(kind: kind, family: family)
        let paired = TokenStore.read() != nil
        let kept = paired ? NearbyShared.board() : nil
        return BusEntry(
            date: date,
            paired: paired,
            plan: paired ? WidgetStore.plan()?.0 : nil,
            error: WidgetStore.error,
            slot: id.map(WidgetStore.slot),
            slotID: id,
            day: paired ? WidgetStore.day() : nil,
            dayAt: paired ? Shared.lastDayAt : nil,
            daySkew: Shared.lastDaySkew,
            added: WidgetStore.added,
            nearby: kept?.stops,
            nearbyOrigin: kept?.origin ?? .here,
            nearbyAt: paired ? NearbyShared.fetchedAt : nil,
            nearbyPlaced: paired && NearbyShared.placed,
            nearbyError: paired ? NearbyShared.error : nil
        )
    }

    static func unpairedPolicy(now: Date) -> TimelineReloadPolicy {
        WidgetTiming.signedOutReload(locked: TokenStore.lookup() == .locked, now: now).map { .after($0) } ?? .never
    }

    static func timeline(kind: String, family: WidgetFamily, keeping turn: Date? = nil) -> Timeline<BusEntry> {
        let now = Date()
        let first = entry(kind: kind, family: family, at: now)
        guard first.paired else { return Timeline(entries: [first], policy: unpairedPolicy(now: now)) }
        let skew = ServerClock.skew
        let horizon = now.addingTimeInterval(6 * 3600)
        var moments: [Date] = []
        if let plan = first.plan {
            moments += WidgetTiming.redraws(plan, now: now.addingTimeInterval(skew), until: horizon.addingTimeInterval(skew)).map {
                $0.addingTimeInterval(-skew)
            }
        }
        if first.error != nil, let change = OfflineDay.nextChange(first.day, now: now.addingTimeInterval(skew)) {
            moments.append(change.addingTimeInterval(-skew))
        }
        if family == .systemLarge, let end = WidgetTiming.dayEnd(first.day, now: now, skew: skew) { moments.append(end) }
        if let old = WidgetTiming.listTurnsOld(listAt: first.dayAt, listSkew: first.daySkew, large: family == .systemLarge, now: now) {
            moments.append(old)
        }
        if let stops = first.nearby, let f = first.nearbyAt,
            first.slot?.chosen == .nearby || family == .systemLarge
        {
            moments.append(f.addingTimeInterval(WidgetMode.nearbyOld + 1))
            moments += NearbyModel(
                paired: true, all: stops, swap: first.slot?.swap, fetchedAt: f, error: nil, now: now, skew: skew, slot: nil, refresh: false
            )
            .redraws(both: false, until: horizon)
        }
        if let s = first.slot, s.chosen != .timetable, let at = s.at {
            moments.append(at.addingTimeInterval(WidgetMode.keep + 1))
            if let a = s.answer {
                moments += WidgetTiming.redraws(a, now: now.addingTimeInterval(skew), until: horizon.addingTimeInterval(skew)).map {
                    $0.addingTimeInterval(-skew)
                }
            }
        }
        moments += skyChanges(after: now, until: horizon)
        let planTapEnds = first.error == WidgetFace.updating ? WidgetStore.tapEnds : nil
        let tapEnds = family == .systemLarge && first.nearbyError == WidgetFace.updating ? NearbyShared.tapEnds : nil
        let slotTapEnds = first.slot.flatMap {
            $0.error == WidgetFace.updating ? $0.at.map(NearbyShared.tapEnds(after:)) : nil
        }
        let (planSaid, said, slotSaid) = (WidgetStore.said, NearbyShared.said, first.slot?.saidAfterTap)
        moments += [planTapEnds, tapEnds, slotTapEnds].compactMap { $0 }
        let times = Array(Set(moments.filter { $0 > now && $0 < horizon }.map { $0.timeIntervalSince1970.rounded() })).sorted().prefix(60)
        let entries =
            [first]
            + times.map { t in
                var e = first
                e.date = Date(timeIntervalSince1970: t)
                if let planTapEnds, e.date >= planTapEnds { e.error = planSaid }
                if let tapEnds, e.date >= tapEnds { e.nearbyError = said }
                if let slotTapEnds, e.date >= slotTapEnds { e.slot?.error = slotSaid }
                return e
            }
        let reloadAt = WidgetReload.planTurn(keeping: turn, plan: first.plan, error: first.error, now: now)
        let warns = entries.contains { e in
            e.slot?.chosen == .nearby && WidgetFace.isFailure(e.slot?.error)
                || family == .systemLarge && WidgetFace.isFailure(e.nearbyError)
        }
        WidgetReload.drew(
            "\(kind).\(family)", slot: first.slotID,
            warnsOfNearby: first.nearby != nil && warns,
            turn: reloadAt)
        return Timeline(entries: entries, policy: .after(reloadAt))
    }

    static func skyChanges(after now: Date, until: Date) -> [Date] {
        let cal = Calendar.current
        var out: [Date] = []
        for dayOffset in 0...1 {
            guard let day = cal.date(byAdding: .day, value: dayOffset, to: cal.startOfDay(for: now)) else { continue }
            for m in [390, 510, 990, 1125, 1180] {
                let d = day.addingTimeInterval(TimeInterval(m * 60))
                if d > now && d < until { out.append(d) }
            }
        }
        return out
    }

    static func sampleEntry(kind: String, family: WidgetFamily) -> BusEntry {
        let now = Date()
        let iso = ISO8601DateFormatter()
        func t(_ min: Double) -> String { iso.string(from: now.addingTimeInterval(min * 60)) }
        let leave = campusTime(now.addingTimeInterval(9 * 60))
        let board = campusTime(now.addingTimeInterval(14 * 60))
        let arrive = campusTime(now.addingTimeInterval(24 * 60))
        let json: [String: Any] = [
            "label": "D2 · \(board)", "detail": "", "quality": "live", "mode": "trip",
            "places": [["key": "mrt", "label": "KR MRT"], ["key": "utown", "label": "UTown"]],
            "dest": ["label": "GEA1000 @ UTown"], "leave": ["at": t(9)], "timing": ["classAt": t(40)],
            "card": [
                "kind": "class", "phase": "idle", "staleAt": t(30), "leaveBy": L("Leave by %@", leave), "title": "D2 · \(board)",
                "journey": [
                    "leave": leave, "walk": "5 min", "bus": ["svc": "D2", "color": "#8e44c9", "stop": "PGP", "board": board],
                    "boardAt": t(14),
                    "ride": "10 min", "to": "GEA1000 @ UTown", "toStop": "UTown", "arrive": arrive, "arriveStop": arrive, "live": true,
                    "title": L("To %@", "GEA1000 @ UTown"), "place": "GEA1000", "arriveWhere": L("at %@", "UTown"),
                    "walkText": L("%@ walk", "5 min"), "rideText": L("%@ ride", "10 min"), "arriveText": L("Arrive %@", arrive),
                ],
            ],
        ]
        let plan = (try? JSONSerialization.data(withJSONObject: json)).flatMap { try? NextAnswer.decode($0) }
        return BusEntry(
            date: now, paired: true, plan: plan, error: nil, slot: nil, slotID: slotID(kind: kind, family: family), day: nil, sample: true)
    }
}

extension WidgetTiming {
    static func log(asked: Date, kind: String, family: WidgetFamily) {
        PerfLog.write(
            "widget_timeline", ms: Date().timeIntervalSince(asked) * 1000, start: .warm, [("kind", kind), ("family", "\(family)")])
    }
}
