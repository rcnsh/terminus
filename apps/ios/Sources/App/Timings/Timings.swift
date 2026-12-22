import QuartzCore
import SwiftUI
import UIKit

@MainActor enum Timings {
    private static var clock = PathClock()
    private static var launch: Launch?
    private static var codeAt = CACurrentMediaTime()
    private static var launchedAt = CACurrentMediaTime()
    private static var shownCard: Date?
    private static var onNow = false

    static func codeStarted() { codeAt = CACurrentMediaTime() }

    static func launched() {
        let now = CACurrentMediaTime()
        let launch = Launch(
            process: processStart() ?? codeAt, code: codeAt, finished: now,
            prewarmed: ProcessInfo.processInfo.environment["ActivePrewarm"] == "1")
        self.launch = launch
        launchedAt = now
        beginOpening(at: launch.began, start: .cold)
        let centre = NotificationCenter.default
        centre.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { cameToFront() }
        }
        centre.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { wentAway() }
        }
    }

    private static func beginOpening(at: TimeInterval, start: TimingStart) {
        clock.begin(.firstFrame, at: at, start: start)
        clock.begin(.firstCard, at: at, start: start)
        clock.begin(.freshCard, at: at, start: start, cards: .askedSince(Date()))
    }

    static func opened(cardsToCome: Bool) {
        if !cardsToCome { drop(.firstCard, .freshCard) }
        reached(.firstFrame)
    }

    private static func cameToFront() {
        let now = CACurrentMediaTime()
        if let first = launch {
            launch = nil
            if first.opened(at: now) { return }
            clock.dropAll()
        }
        beginOpening(at: now, start: .warm)
        let app = AppModel.shared
        opened(cardsToCome: app.paired && !app.needsSetup && app.tab == .now)
        cardsReached()
    }

    private static func wentAway() {
        launch = nil
        clock.dropAll()
    }

    static func begin(_ path: TimedPath, cards: PathClock.Cards = .any) {
        guard path.metric != nil || Servers.isDebug else { return }
        clock.begin(path, at: CACurrentMediaTime(), cards: cards)
    }

    static func drop(_ paths: TimedPath...) {
        for path in paths { clock.drop(path) }
    }

    static func tapped(_ tab: MainTabs.Tab, from: MainTabs.Tab) {
        guard tab != from else { return }
        drop(.firstCard, .freshCard, .setupCard, .placeCard, .tab(from), .mapFrame, .mapStreets, .mapBus)
        if tab == .map {
            begin(.mapFrame)
            begin(.mapStreets)
        } else {
            begin(.tab(tab))
        }
    }

    static func counts(_ cards: PathClock.Cards, for path: TimedPath) {
        clock.counts(cards, for: path)
        cardsReached()
    }

    static func card(_ asked: Date?, onNow now: Bool) {
        shownCard = asked
        onNow = now
        cardsReached()
    }

    private static func cardsReached() {
        guard onNow, let shownCard else { return }
        for path in [TimedPath.firstCard, .freshCard, .setupCard, .placeCard, .tab(.now)] { reached(path, asked: shownCard) }
    }

    static func reached(_ path: TimedPath, asked: Date? = nil) {
        guard let wait = clock.waiting(path, asked: asked) else { return }
        DrawnFrame.after { at in finish(path, wait.id, at) }
    }

    static func answered(_ path: TimedPath) {
        guard let wait = clock.waiting(path) else { return }
        finish(path, wait.id, CACurrentMediaTime())
    }

    private static func finish(_ path: TimedPath, _ id: Int, _ at: TimeInterval) {
        guard let timing = clock.end(path, id: id, at: at) else { return }
        PerfLog.write(path.name, ms: timing.ms, start: timing.start, until: date(of: at), launchFacts(timing, at))
        if let metric = path.metric { TimingSender.shared.add(metric, ms: timing.ms, start: timing.start) }
    }

    private static func launchFacts(_ timing: PathClock.Timing, _ at: TimeInterval) -> [(String, String)] {
        guard timing.start == .cold, [.firstFrame, .firstCard, .freshCard].contains(timing.path) else { return [] }
        return [("since_launched", String(Int(((at - launchedAt) * 1000).rounded())))]
    }

    static func date(of at: TimeInterval) -> Date { Date().addingTimeInterval(at - CACurrentMediaTime()) }

    private static func processStart() -> TimeInterval? {
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var name: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
        guard sysctl(&name, u_int(name.count), &info, &size, nil, 0) == 0 else { return nil }
        let t = info.kp_proc.p_starttime
        let ago = Date().timeIntervalSince1970 - (Double(t.tv_sec) + Double(t.tv_usec) / 1_000_000)
        return CACurrentMediaTime() - ago
    }
}

@MainActor private final class DrawnFrame: NSObject {
    private static let ticks = 2
    private let then: (TimeInterval) -> Void
    private var seen = 0

    static func after(_ then: @escaping (TimeInterval) -> Void) {
        let link = CADisplayLink(target: DrawnFrame(then), selector: #selector(tick(_:)))
        link.add(to: .main, forMode: .common)
    }

    private init(_ then: @escaping (TimeInterval) -> Void) { self.then = then }

    @objc private func tick(_ link: CADisplayLink) {
        seen += 1
        guard seen == Self.ticks else { return }
        link.invalidate()
        then(CACurrentMediaTime())
    }
}

private struct TimedView: ViewModifier {
    let path: TimedPath
    let ready: () -> Bool

    func body(content: Content) -> some View {
        let ready = ready()
        content
            .onAppear { if ready { Timings.reached(path) } }
            .onChange(of: ready) { _, now in if now { Timings.reached(path) } }
    }
}

private struct TimedCard: ViewModifier {
    let asked: () -> Date?

    func body(content: Content) -> some View {
        let asked = asked()
        content
            .onAppear { Timings.card(asked, onNow: true) }
            .onChange(of: asked) { _, now in Timings.card(now, onNow: true) }
            .onDisappear { Timings.card(nil, onNow: false) }
    }
}

extension View {
    func timed(_ path: TimedPath, ready: @escaping () -> Bool = { true }) -> some View { modifier(TimedView(path: path, ready: ready)) }

    func timedCard(_ asked: @escaping () -> Date?) -> some View { modifier(TimedCard(asked: asked)) }
}
