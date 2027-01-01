import Foundation
import WidgetKit

enum WidgetReload {
    private static var d: UserDefaults { Shared.defaults }

    private static var redrawAt: Date? {
        get { d.object(forKey: "widget.redrawAt") as? Date }
        set { d.set(newValue, forKey: "widget.redrawAt") }
    }

    nonisolated(unsafe) static var reload: @Sendable (_ kind: String) -> Void = { WidgetCenter.shared.reloadTimelines(ofKind: $0) }

    nonisolated(unsafe) static var redrawAll: @Sendable () -> Void = { WidgetCenter.shared.reloadAllTimelines() }

    private static var failureToDraw: WidgetStore.DrawnFailed? { WidgetStore.refreshFailed ? .fully : nil }

    static func all() {
        forgetRedraw()
        WidgetStore.drawnFailed = failureToDraw
        redrawAll()
    }

    static func redrawIfFailureChanged() {
        if WidgetStore.drawnFailed != failureToDraw { redrawPlans() }
    }

    static func checkPlan() async -> NextAnswer? {
        let answer = await WidgetStore.refreshPlan(force: true)
        if answer == nil { redrawIfFailureChanged() } else { all() }
        return answer
    }

    static func redrawPlans() {
        redrawAt = Date()
        WidgetStore.drawnFailed = failureToDraw
        for kind in ["next", "places"] { reload(kind) }
    }

    private static var nearbyRedrawAt: Date? {
        get { d.object(forKey: "widget.nearbyRedrawAt") as? Date }
        set { d.set(newValue, forKey: "widget.nearbyRedrawAt") }
    }

    private static var tappedAt: Date? {
        get { d.object(forKey: "widget.tappedAt") as? Date }
        set { d.set(newValue, forKey: "widget.tappedAt") }
    }

    static func riderTapped() { tappedAt = Date() }

    static func redrawNearby() {
        nearbyRedrawAt = Date()
        for kind in ["nearby", "next", "places"] { reload(kind) }
    }

    private static func drawnAtKey(_ widget: String) -> String { "widget.drawnAt.\(widget)" }
    private static func turnKey(_ widget: String) -> String { "widget.turn.\(widget)" }
    private static func warnsKey(_ slot: String) -> String { "widget.warnsOfNearby.\(slot)" }
    private static func clearedKey(_ kind: String) -> String { "widget.nearbyClearedAt.\(kind)" }

    static func drew(_ widget: String, slot: String?, warnsOfNearby: Bool, turn: Date) {
        d.set(Date(), forKey: drawnAtKey(widget))
        d.set(turn, forKey: turnKey(widget))
        if let slot, warnsOfNearby { d.set(true, forKey: warnsKey(slot)) }
    }

    static func clearNearbyWarnings() { redrawNearbyKeepingTurns(onlyWarned: true) }

    static func redrawNearbyKeepingTurns(onlyWarned: Bool) {
        for kind in ["nearby", "next", "places"] {
            let slots = (WidgetStore.nearbySlots + WidgetStore.slots).filter { $0.hasPrefix(kind + ".") && d.bool(forKey: warnsKey($0)) }
            guard !onlyWarned || !slots.isEmpty else { continue }
            for slot in slots { d.removeObject(forKey: warnsKey(slot)) }
            d.set(Date(), forKey: clearedKey(kind))
            reload(kind)
        }
    }

    static func turnToKeep(_ widget: String, slot: String?, now: Date = Date()) -> Date? {
        if let slot { d.removeObject(forKey: warnsKey(slot)) }
        let kind = String(widget.prefix { $0 != "." })
        guard let clearedAt = d.object(forKey: clearedKey(kind)) as? Date, let turn = d.object(forKey: turnKey(widget)) as? Date,
            let drawnAt = d.object(forKey: drawnAtKey(widget)) as? Date, drawnAt <= clearedAt, now < turn,
            tappedAt.map({ $0 <= drawnAt }) ?? true
        else { return nil }
        return turn
    }

    static func planTurn(keeping turn: Date?, plan: NextAnswer?, error: String?, now: Date = Date()) -> Date {
        var next = now.addingTimeInterval(WidgetTiming.fallback)
        if let plan, let at = WidgetStore.answerAt {
            let skew = ServerClock.skew
            next = WidgetTiming.nextRefreshAt(plan, fetchedAt: at.addingTimeInterval(skew), now: now.addingTimeInterval(skew))
                .addingTimeInterval(-skew)
        }
        if WidgetFace.isFailure(error) { next = min(next, now.addingTimeInterval(5 * 60)) }
        return min(turn ?? .distantFuture, WidgetTiming.reloadAt(next, now: now))
    }

    static func nearbyTurn(keeping turn: Date?, isRunning: Bool, now: Date = Date()) -> Date {
        min(turn ?? .distantFuture, now.addingTimeInterval(isRunning ? WidgetTiming.minReload : 30 * 60))
    }

    private static func wouldRepeat(askedAt: Date?, failedAt: Date?, now: Date) -> Bool {
        guard let askedAt, let failedAt, let nearbyRedrawAt else { return false }
        if let tappedAt, tappedAt <= now, askedAt < tappedAt { return false }
        return [failedAt, nearbyRedrawAt].allSatisfy { (0..<WidgetStore.recent).contains(now.timeIntervalSince($0)) }
    }

    static func forgetRedraw() { redrawAt = nil }

    static func forget() {
        forgetRedraw()
        nearbyRedrawAt = nil
        tappedAt = nil
        let perWidget = [drawnAtKey(""), turnKey(""), warnsKey(""), clearedKey("")]
        for key in d.dictionaryRepresentation().keys where perWidget.contains(where: key.hasPrefix) { d.removeObject(forKey: key) }
    }

    static func isRedraw(of widget: String, now: Date = Date()) -> Bool {
        guard let redrawAt, (0..<WidgetTiming.minReload).contains(now.timeIntervalSince(redrawAt)) else { return false }
        let key = "widget.redrawn.\(widget)"
        if let drawn = d.object(forKey: key) as? Date, drawn >= redrawAt {
            return (0..<WidgetStore.recent).contains(now.timeIntervalSince(drawn))
        }
        d.set(now, forKey: key)
        return true
    }

    static func refreshIfDue(widget: String, slot: String?, now: Date = Date()) async {
        guard TokenStore.read() != nil, !isRedraw(of: widget, now: now), Date() >= Quiet.until(.app) else { return }
        let kept = WidgetStore.plan()
        let fetched = kept.map { $0.1.addingTimeInterval(ServerClock.skew) }
        if WidgetTiming.due(kept?.0, fetchedAt: fetched, now: ServerClock.now),
            !wouldRepeat(askedAt: WidgetStore.failedAskedAt, failedAt: WidgetStore.failedAt, now: now)
        {
            await refreshPlanOnce()
        }
        if let slot {
            let s = WidgetStore.slot(slot)
            if s.chosen != .timetable, let at = s.at, -at.timeIntervalSinceNow <= WidgetMode.keep,
                s.shownAt.map({ -$0.timeIntervalSinceNow >= WidgetMode.refetch }) ?? true
            {
                if !wouldRepeat(askedAt: s.failedAskedAt, failedAt: s.failedAt, now: now) { await WidgetStore.fetch(slot: slot) }
            } else if slot == "next.large" {
                await NearbyShared.refreshIfDue(needsPlace: true)
            }
        }
    }

    private static let fetching = Mutex<Task<Void, Never>?>(nil)

    static func refreshPlanOnce() async {
        let task = fetching.withLock { t in
            if let t { return t }
            let new = Task {
                _ = await WidgetStore.refreshPlan()
                fetching.withLock { $0 = nil }
            }
            t = new
            return new
        }
        await task.value
    }
}
