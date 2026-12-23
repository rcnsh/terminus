import AppKit
import Foundation
import os

enum Wait: String, CaseIterable, Sendable {
    case launchFirstFrame = "launch_first_frame"
    case launchFirstCard = "launch_first_card"
    case launchFreshCard = "launch_fresh_card"
    case startTapNextScreen = "start_tap_next_screen"
    case onboardingFirstCard = "onboarding_first_card"
    case tabSwitch = "tab_switch"
    case mapFirstFrame = "map_first_frame"
    case mapFirstBus = "map_first_bus"
    case profileSave = "profile_save"
    case requestTotal = "request_total"
    case popoverSignIn = "popover_sign_in"
    case popoverCard = "popover_card"
    case popoverFreshCard = "popover_fresh_card"
    case popoverDay = "popover_day"
    case mapStreets = "map_streets"
    case settingsRows = "settings_rows"
    case cardSettled = "card_settled"
    case launchOldCard = "launch_old_card"
    case startAccountReady = "start_account_ready"
    case mapAhead = "map_ahead"

    var sent: Bool {
        switch self {
        case .popoverSignIn, .popoverCard, .popoverFreshCard, .popoverDay, .mapStreets, .settingsRows, .cardSettled, .launchOldCard,
            .startAccountReady, .mapAhead:
            false
        default: true
        }
    }
}

struct Stopwatch {
    struct Lap: Equatable {
        let wait: Wait
        let ms: Double
        let cold: Bool
    }

    private var running: [Wait: TimeInterval] = [:]
    private var taken: Set<Wait> = []
    private var pausedAt = -TimeInterval.infinity

    func startOf(_ wait: Wait) -> TimeInterval? { running[wait] }

    mutating func begin(_ wait: Wait, at: TimeInterval) { running[wait] = at }

    mutating func giveUp(_ wait: Wait) { running[wait] = nil }

    mutating func pause(at: TimeInterval) {
        running = [:]
        pausedAt = at
    }

    mutating func pass(_ wait: Wait) {
        running[wait] = nil
        taken.insert(wait)
    }

    mutating func end(_ wait: Wait, begun: TimeInterval, at: TimeInterval) -> Lap? {
        guard running[wait] == begun else { return nil }
        running[wait] = nil
        return lap(wait, begun: begun, at: at)
    }

    mutating func lap(_ wait: Wait, begun: TimeInterval, at: TimeInterval) -> Lap? {
        guard begun > pausedAt else { return nil }
        return Lap(wait: wait, ms: max((at - begun) * 1000, 0), cold: taken.insert(wait).inserted)
    }
}

@MainActor
enum Marks {
    private static var watch: Stopwatch = {
        var w = Stopwatch()
        let start = processStart()
        for wait in [Wait.launchFirstFrame, .launchFirstCard, .launchFreshCard, .cardSettled, .launchOldCard] { w.begin(wait, at: start) }
        return w
    }()

    nonisolated static var now: TimeInterval { ProcessInfo.processInfo.systemUptime }

    private static func processStart() -> TimeInterval {
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
        guard sysctl(&mib, 4, &info, &size, nil, 0) == 0 else { return now }
        let began = info.kp_proc.p_starttime
        let age = Date().timeIntervalSince1970 - Double(began.tv_sec) - Double(began.tv_usec) / 1_000_000
        return now - max(age, 0)
    }

    private static func listens(_ wait: Wait) -> Bool {
        #if DEBUG
            return true
        #else
            return wait.sent && Timings.wanted
        #endif
    }

    static func began(_ waits: Wait...) {
        for wait in waits { if listens(wait) { watch.begin(wait, at: now) } else { watch.pass(wait) } }
    }

    static func gaveUp(_ waits: Wait...) {
        for wait in waits { watch.giveUp(wait) }
    }

    static func waiting(_ wait: Wait) -> Bool { watch.startOf(wait) != nil }

    static func ended(_ wait: Wait) {
        guard let begun = watch.startOf(wait) else { return }
        end(wait, begun: begun, at: now)
    }

    static func shown(_ wait: Wait) {
        guard let begun = watch.startOf(wait) else { return }
        guard listens(wait) else { return watch.pass(wait) }
        NextFrame.after { drawn in
            if drawn {
                end(wait, begun: begun, at: now)
            } else if watch.startOf(wait) == begun {
                watch.giveUp(wait)
            }
        }
    }

    static func took(_ wait: Wait, begun: TimeInterval, at: TimeInterval = now) {
        if let lap = watch.lap(wait, begun: begun, at: at) { note(lap) }
    }

    static func tookOnceDrawn(_ wait: Wait, begun: TimeInterval) {
        NextFrame.after { drawn in if drawn { took(wait, begun: begun) } }
    }

    static func passed(_ wait: Wait) { watch.pass(wait) }

    static func paused() { watch.pause(at: now) }

    private static func end(_ wait: Wait, begun: TimeInterval, at: TimeInterval) {
        if let lap = watch.end(wait, begun: begun, at: at) { note(lap) }
    }

    private static func note(_ lap: Stopwatch.Lap) {
        #if DEBUG
            log.info("\(line(lap, at: Date()), privacy: .public)")
        #endif
        if lap.wait.sent { Timings.add(lap) }
    }

    #if DEBUG
        private static let log = Logger(subsystem: "sh.rcn.terminus.perf", category: "marks")

        nonisolated static func line(_ lap: Stopwatch.Lap, at: Date) -> String {
            String(
                format: "perf %@ %.1f %@ at=%.1f", locale: Locale(identifier: "en_US_POSIX"), lap.wait.rawValue, lap.ms,
                lap.cold ? "cold" : "warm", at.timeIntervalSince1970 * 1000)
        }
    #endif
}

@MainActor
final class NextFrame: NSObject {
    private static let shared = NextFrame()
    private static let lateS: TimeInterval = 1
    private var waiting: [@MainActor (Bool) -> Void] = []
    private var link: CADisplayLink?
    private var committedAt: TimeInterval = 0

    static func after(_ done: @escaping @MainActor (Bool) -> Void) { shared.add(done) }

    private func add(_ done: @escaping @MainActor (Bool) -> Void) {
        waiting.append(done)
        guard waiting.count == 1 else { return }
        let afterCommit = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeWaiting.rawValue, false, CFIndex.max) { _, _ in
            MainActor.assumeIsolated { NextFrame.shared.committed() }
        }
        CFRunLoopAddObserver(CFRunLoopGetMain(), afterCommit, .commonModes)
    }

    private func committed() {
        committedAt = ProcessInfo.processInfo.systemUptime
        guard let screen = NSScreen.main else { return finish(false) }
        let l = screen.displayLink(target: self, selector: #selector(tick))
        l.add(to: .main, forMode: .common)
        link = l
    }

    @objc private func tick() { finish(ProcessInfo.processInfo.systemUptime - committedAt < Self.lateS) }

    private func finish(_ drawn: Bool) {
        link?.invalidate()
        link = nil
        let done = waiting
        waiting = []
        for d in done { d(drawn) }
    }
}

extension Marks {
    static func starting(popoverOpen: Bool, paired: Bool) {
        if popoverOpen, !paired { began(.startTapNextScreen, .onboardingFirstCard) }
    }

    static func startFailed() { gaveUp(.startTapNextScreen, .onboardingFirstCard) }

    static func leftOff() {
        for wait in Wait.allCases where wait != .launchFirstFrame { gaveUp(wait) }
    }

    private static var mapShows = false
    private static var mapDrew: Set<Wait> = []

    static func opening(window id: String) {
        if id == "map", !mapShows { began(.mapFirstFrame, .mapStreets) }
        if id == "settings" { began(.settingsRows) }
    }

    static func mapMade() {
        mapShows = true
        mapDrew = []
        if !waiting(.mapFirstFrame) { began(.mapFirstFrame, .mapStreets) }
    }

    static func mapDraws(_ wait: Wait) {
        mapDrew.insert(wait)
        ended(wait)
    }

    static func mapMoved() { gaveUp(.mapFirstBus) }

    static func map(visible: Bool) {
        guard visible != mapShows else { return }
        mapShows = visible
        if visible {
            for wait in mapDrew { shown(wait) }
        } else {
            gaveUp(.mapFirstFrame, .mapStreets, .mapFirstBus)
        }
    }

    static func popover(open: Bool) {
        if open {
            began(.popoverSignIn, .popoverCard, .popoverFreshCard, .popoverDay)
            if !waiting(.cardSettled) { began(.cardSettled) }
        } else {
            gaveUp(.popoverSignIn, .popoverCard, .popoverFreshCard, .popoverDay, .startTapNextScreen, .onboardingFirstCard, .tabSwitch)
        }
    }
}
