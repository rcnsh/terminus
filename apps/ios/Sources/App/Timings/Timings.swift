import QuartzCore
import SwiftUI
import UIKit

@MainActor enum Timings {
    private static var clock = PathClock()
    private static var launch: Launch?
    private static var codeAt = CACurrentMediaTime()
    private static var launchedAt = CACurrentMediaTime()
    private static var shownCard = CardShown.none
    private static var onNow = false

    static func codeStarted() { codeAt = CACurrentMediaTime() }

    static func launched() {
        let now = CACurrentMediaTime()
        let launch = Launch(
            process: processStart() ?? codeAt, finished: now,
            prewarmed: ProcessInfo.processInfo.environment["ActivePrewarm"] == "1")
        self.launch = launch
        launchedAt = now
        TimingSender.shared.inFront(since: nil)
        if let began = launch.began { beginOpening(at: began, start: .cold) }
        let centre = NotificationCenter.default
        centre.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { cameToFront() }
        }
        centre.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { wentAway() }
        }
        centre.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { dropAll() }
        }
    }

    private static func beginOpening(at: TimeInterval, start: TimingStart) {
        clock.begin(.firstFrame, at: at, start: start)
        if Servers.isDebug {
            clock.begin(.oldCard, at: at, start: start)
            clock.begin(.settledCard, at: at, start: start)
        }
        clock.begin(.firstCard, at: at, start: start)
        clock.begin(.freshCard, at: at, start: start, cards: .askedSince(Date()))
        TimingSender.shared.hold(until: Date().addingTimeInterval(PathClock.longestMs / 1000))
    }

    static func opened(cardsToCome: Bool) {
        if !cardsToCome { drop(.oldCard, .firstCard, .freshCard, .settledCard) }
        reached(.firstFrame)
    }

    private static func cameToFront() {
        let now = CACurrentMediaTime()
        if let first = launch {
            launch = nil
            let opened = first.opened(at: now)
            TimingSender.shared.inFront(since: opened ? .distantPast : Date())
            if opened { return }
            clock.dropAll()
        } else {
            TimingSender.shared.inFront(since: Date())
        }
        beginOpening(at: now, start: .warm)
        let app = AppModel.shared
        shownCard = CardShown.of(app.answer, now: ServerClock.now)
        opened(cardsToCome: app.paired && !app.needsSetup && app.tab == .now)
        cardsReached()
    }

    private static func wentAway() {
        launch = nil
        dropAll()
        if let batch = TimingSender.shared.wentAway() { finishBeforeSleeping(batch) }
    }

    private static func finishBeforeSleeping(_ batch: Task<Void, Never>) {
        var id = UIBackgroundTaskIdentifier.invalid
        func done() {
            guard id != .invalid else { return }
            UIApplication.shared.endBackgroundTask(id)
            id = .invalid
        }
        id = UIApplication.shared.beginBackgroundTask(withName: "timings") { done() }
        Task {
            await batch.value
            done()
        }
    }

    static func dropAll() {
        clock.dropAll()
        sendOnceOpened()
    }

    private static func sendOnceOpened() {
        if !clock.opening { TimingSender.shared.hold(until: nil) }
    }

    static func begin(_ path: TimedPath, cards: PathClock.Cards = .any) {
        guard path.metric != nil || Servers.isDebug else { return }
        clock.begin(path, at: CACurrentMediaTime(), cards: cards)
    }

    static func drop(_ paths: TimedPath...) { drop(paths) }

    static func drop(_ paths: [TimedPath]) {
        for path in paths { clock.drop(path) }
        sendOnceOpened()
    }

    static func waiting(_ path: TimedPath) -> Bool { clock.waiting(path) != nil }

    static func tapped(_ tab: MainTabs.Tab, from: MainTabs.Tab) {
        guard tab != from else { return }
        if tab == .map {
            begin(.mapFrame)
            begin(.mapStreets)
        } else {
            begin(.tab(tab))
        }
    }

    static func left(_ tab: MainTabs.Tab) { drop(TimedPath.on(tab)) }

    static func counts(_ cards: PathClock.Cards, for path: TimedPath) {
        clock.counts(cards, for: path)
        cardsReached()
    }

    static func card(_ shown: CardShown, onNow now: Bool) {
        shownCard = shown
        onNow = now
        cardsReached()
    }

    private static func cardsReached() {
        guard onNow else { return }
        switch shownCard {
        case .none: break
        case .old: reached(.oldCard)
        case .asked(let at):
            clock.drop(.oldCard)
            for path in TimedPath.cards { reached(path, asked: at) }
        }
    }

    static func reached(_ path: TimedPath, asked: Date? = nil) {
        guard let wait = clock.waiting(path, asked: asked) else { return }
        DrawnFrame.after { at in finish(path, wait.id, at) }
    }

    static func shown(_ path: TimedPath) {
        clock.seen(path)
        reached(path)
    }

    static func answered(_ path: TimedPath) {
        guard let wait = clock.waiting(path) else { return }
        finish(path, wait.id, CACurrentMediaTime())
    }

    private static func finish(_ path: TimedPath, _ id: Int, _ at: TimeInterval) {
        guard let timing = clock.end(path, id: id, at: at) else { return }
        PerfLog.write(path.name, ms: timing.ms, start: timing.start, until: date(of: at), launchFacts(timing, at))
        if let metric = path.metric { TimingSender.shared.add(metric, ms: timing.ms, start: timing.start) }
        sendOnceOpened()
    }

    private static func launchFacts(_ timing: PathClock.Timing, _ at: TimeInterval) -> [(String, String)] {
        guard timing.start == .cold, [.firstFrame, .oldCard, .firstCard, .freshCard, .settledCard].contains(timing.path) else { return [] }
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
    @State private var onScreen = false

    func body(content: Content) -> some View {
        let ready = ready()
        content
            .onAppear {
                onScreen = true
                if ready { Timings.shown(path) }
            }
            .onDisappear { onScreen = false }
            .onChange(of: ready) { _, now in if now, onScreen { Timings.shown(path) } }
    }
}

private struct TimedCard: ViewModifier {
    let shown: () -> CardShown

    func body(content: Content) -> some View {
        let shown = shown()
        content
            .onAppear { Timings.card(shown, onNow: true) }
            .onChange(of: shown) { _, now in Timings.card(now, onNow: true) }
            .onDisappear { Timings.card(.none, onNow: false) }
    }
}

extension View {
    func timed(_ path: TimedPath, ready: @escaping () -> Bool = { true }) -> some View { modifier(TimedView(path: path, ready: ready)) }

    func timedCard(_ shown: @escaping () -> CardShown) -> some View { modifier(TimedCard(shown: shown)) }
}
