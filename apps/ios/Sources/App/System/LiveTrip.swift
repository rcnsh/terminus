import ActivityKit
import Foundation
import UIKit

@MainActor enum LiveTrip {
    nonisolated static let lingerS: TimeInterval = 10 * 60
    nonisolated static let nightS: TimeInterval = 12 * 3600

    nonisolated static func onScreen(_ state: ActivityState) -> Bool { state == .active || state == .stale }

    static var allowed: Bool { ActivityAuthorizationInfo().areActivitiesEnabled }

    static var supported: Bool { UIDevice.current.userInterfaceIdiom == .phone }

    private static var d: UserDefaults { Shared.defaults }

    static func update(_ a: NextAnswer?) async {
        asked += 1
        let mine = asked
        await serially {
            guard mine == asked else { return }
            await apply(a)
        }
    }

    private static var asked = 0
    private static var tail: Task<Void, Never>?

    static func serially(_ step: @escaping @MainActor () async -> Void) async {
        let before = tail
        let task = Task { @MainActor in
            await before?.value
            await step()
        }
        tail = task
        await task.value
    }

    private static func apply(_ a: NextAnswer?) async {
        noteGone(plan: a)
        dropOrphanToken()
        await endFinished()
        let all = Activity<TripAttributes>.activities.map(\.id)
        guard TripPrefs.liveActivity, allowed, let a, TokenStore.read() != nil,
            let state = TripAttributes.ContentState.of(a), let trip = state.trip, !EndedTrips.has(trip)
        else {
            await end(all, arrived: a?.phase == "arrived" ? a : nil)
            return
        }
        let content = ActivityContent(state: state, staleDate: a.staleAt?.addingTimeInterval(-ServerClock.skew), relevanceScore: 100)
        let unpushedContent = ActivityContent(
            state: state, staleDate: (a.staleAt ?? state.overAt(linger: lingerS))?.addingTimeInterval(-ServerClock.skew),
            relevanceScore: 100)
        if let act = Activity<TripAttributes>.activities.first(where: { shownTrip($0) == trip && onScreen($0.activityState) }) {
            let same = act.id
            await Self.update(same, unpushed(act) ? unpushedContent : content)
            await end(all.filter { $0 != same }, arrived: nil)
            return
        }
        await end(all, arrived: nil)
        guard UIApplication.shared.applicationState != .background else { return }
        let attributes = TripAttributes(trip: trip)
        do {
            _ = try Activity.request(attributes: attributes, content: content, pushType: .token)
            Timings.answered(.liveTrip)
        } catch {
            guard (try? Activity.request(attributes: attributes, content: unpushedContent, pushType: nil)) != nil else { return }
            Timings.answered(.liveTrip)
        }
    }

    private nonisolated static func update(_ id: String, _ content: ActivityContent<TripAttributes.ContentState>) async {
        guard let act = Activity<TripAttributes>.activities.first(where: { $0.id == id }) else { return }
        if act.content.state != content.state || act.content.staleDate != content.staleDate { await act.update(content) }
    }

    private static func end(_ ids: [String], arrived: NextAnswer?) async {
        guard !ids.isEmpty else { return }
        ending.formUnion(ids)
        running = running.filter { !ids.contains($0.key) }
        let words = arrived.map { a in (a.card?.phaseText, a.card?.title ?? a.label, a.card?.line ?? a.label, a.card?.glance) }
        await finish(ids, arrived: words, linger: lingerS)
        if let owner = tokenFor, ids.contains(owner) { forgetToken() }
    }

    private nonisolated static func finish(_ ids: [String], arrived: (String?, String, String, String?)?, linger: TimeInterval) async {
        for act in Activity<TripAttributes>.activities where ids.contains(act.id) {
            if let (phaseText, headline, line, glance) = arrived {
                var state = act.content.state
                state.phase = "arrived"
                state.phaseText = phaseText
                state.headline = headline
                state.line = line
                state.glance = glance ?? state.glance
                state.leaveAt = nil
                state.departAt = nil
                state.arriveAt = nil
                state.staleAt = nil
                await act.end(ActivityContent(state: state, staleDate: nil), dismissalPolicy: .after(Date().addingTimeInterval(linger)))
            } else {
                await act.end(nil, dismissalPolicy: .immediate)
            }
        }
    }

    static func endAll() async {
        asked += 1
        await serially { await end(Activity<TripAttributes>.activities.map(\.id), arrived: nil) }
    }

    static func riderEnded(_ trip: String) async {
        EndedTrips.add(trip)
        await serially { await end(Activity<TripAttributes>.activities.filter { shownTrip($0) == trip }.map(\.id), arrived: nil) }
        await Push.send()
    }

    private static func shownTrip(_ act: Activity<TripAttributes>) -> String { act.content.state.trip ?? act.attributes.trip }

    private static var ending: Set<String> = []

    private static var running: [String: String] {
        get { RunningTrips.load() }
        set { RunningTrips.save(newValue) }
    }

    nonisolated static func settle(
        gone: [String: String], plan: NextAnswer?, now: Date = ServerClock.now
    ) -> (dismissed: String?, unsettled: [String: String]) {
        if let trip = plan?.card?.tripId { return (gone.values.contains(trip) ? trip : nil, [:]) }
        if let plan, plan.placed, plan.card?.choose == nil { return (nil, [:]) }
        let isNight = plan.map { $0.mode == "rest" || $0.card?.choose != nil } ?? true
        let day = OfflineDay.sgtDate(isNight ? now.addingTimeInterval(-nightS) : now)
        return (nil, gone.filter { $0.value >= day })
    }

    private static func noteGone(plan: NextAnswer? = nil) {
        let all = Activity<TripAttributes>.activities
        let left = Set(all.filter { $0.activityState != .dismissed }.map(\.id))
        let (dismissed, unsettled) = settle(gone: allowed ? running.filter { !left.contains($0.key) } : [:], plan: plan)
        let shown = all.filter { onScreen($0.activityState) && !ending.contains($0.id) }.map { ($0.id, shownTrip($0)) }
        running = unsettled.merging(shown) { $1 }
        guard let dismissed else { return }
        EndedTrips.add(dismissed)
        Push.sync()
    }

    private static func follow(_ activity: Activity<TripAttributes>) async {
        for await state in activity.activityStateUpdates {
            guard state == .dismissed || state == .ended else { continue }
            if state == .dismissed, let trip = running[activity.id], allowed {
                EndedTrips.add(trip)
                if activity.id == tokenFor { forgetToken() } else { Push.sync() }
            }
            running[activity.id] = nil
        }
    }

    private static func followTrip(_ activity: Activity<TripAttributes>) async {
        for await content in activity.contentUpdates {
            let trip = content.state.trip ?? activity.attributes.trip
            if EndedTrips.has(trip) {
                await serially { await end([activity.id], arrived: nil) }
            } else if running[activity.id] != nil {
                running[activity.id] = trip
            }
        }
    }

    private static func unpushed(_ act: Activity<TripAttributes>) -> Bool {
        act.pushToken == nil || Push.liveToken == nil || act.id != tokenFor
    }

    private static func endFinished() async {
        let now = ServerClock.now
        let over = Activity<TripAttributes>.activities.filter { unpushed($0) && isOver($0.content.state, now: now) }
        await end(over.map(\.id), arrived: nil)
    }

    nonisolated static func isOver(_ s: TripAttributes.ContentState, now: Date) -> Bool {
        s.overAt(linger: lingerS).map { now >= $0 } ?? false
    }

    private static var tokenFor: String? {
        get { d.string(forKey: "live.tokenFor") }
        set { d.set(newValue, forKey: "live.tokenFor") }
    }

    private static func forgetToken() {
        guard Push.liveToken != nil || tokenFor != nil else { return }
        Push.liveToken = nil
        tokenFor = nil
        Push.sync()
    }

    private static func dropOrphanToken() {
        guard Push.liveToken != nil else { return }
        let owner = tokenFor
        if !Activity<TripAttributes>.activities.contains(where: {
            $0.id == owner && onScreen($0.activityState)
        }) {
            forgetToken()
        }
    }

    private static func observe(_ activity: Activity<TripAttributes>) {
        noteGone()
        guard !EndedTrips.has(shownTrip(activity)) else {
            Task { await serially { await end([activity.id], arrived: nil) } }
            return
        }
        Task { await follow(activity) }
        Task { await followTrip(activity) }
        Task {
            for await token in activity.pushTokenUpdates {
                Push.liveToken = Api.apnsToken(token, prefix: "apnsla")
                tokenFor = activity.id
                Push.sync()
            }
        }
    }

    static func observeTokens() {
        for activity in Activity<TripAttributes>.activities { observe(activity) }
        Task {
            for await activity in Activity<TripAttributes>.activityUpdates { observe(activity) }
        }
        if #available(iOS 17.2, *) {
            Task {
                for await token in Activity<TripAttributes>.pushToStartTokenUpdates {
                    Push.startToken = Api.apnsToken(token, prefix: "apnsstart")
                    Push.sync()
                }
            }
        }
        Task { await serially { await endFinished() } }
    }
}

struct AppRun: Equatable {
    var build: String
    var bootedAt: Double

    static var current: AppRun {
        var boot = timeval()
        var size = MemoryLayout<timeval>.stride
        sysctlbyname("kern.boottime", &boot, &size, nil, 0)
        return AppRun(build: Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "", bootedAt: Double(boot.tv_sec))
    }

    func continues(_ earlier: AppRun) -> Bool { build == earlier.build && abs(bootedAt - earlier.bootedAt) < 60 }
}

enum RunningTrips {
    static let keys = ["live.running", "live.runningBuild", "live.runningBoot"]

    static func load(in run: AppRun = .current) -> [String: String] {
        let d = Shared.defaults
        guard let build = d.string(forKey: keys[1]), run.continues(AppRun(build: build, bootedAt: d.double(forKey: keys[2]))) else {
            return [:]
        }
        return d.dictionary(forKey: keys[0]) as? [String: String] ?? [:]
    }

    static func save(_ running: [String: String], in run: AppRun = .current) {
        for (key, value) in zip(keys, [running, run.build, run.bootedAt] as [Any]) { Shared.defaults.set(value, forKey: key) }
    }
}
