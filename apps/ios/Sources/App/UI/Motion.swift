import SwiftUI

enum Motion {
    static let outCurve = UnitCurve.bezier(startControlPoint: UnitPoint(x: 0.23, y: 1), endControlPoint: UnitPoint(x: 0.32, y: 1))
    static let inOutCurve = UnitCurve.bezier(startControlPoint: UnitPoint(x: 0.77, y: 0), endControlPoint: UnitPoint(x: 0.175, y: 1))
    static let drawerCurve = UnitCurve.bezier(startControlPoint: UnitPoint(x: 0.32, y: 0.72), endControlPoint: UnitPoint(x: 0, y: 1))

    #if DEBUG
        static let slow = Double(ProcessInfo.processInfo.environment["TERMINUS_SLOW"] ?? "") ?? 1
    #else
        static let slow = 1.0
    #endif
    static let calm = ease(180)

    static func out(_ ms: Double, after: Double = 0) -> Animation { timed(outCurve, ms, after) }
    static func inOut(_ ms: Double, after: Double = 0) -> Animation { timed(inOutCurve, ms, after) }
    static func drawer(_ ms: Double, after: Double = 0) -> Animation { timed(drawerCurve, ms, after) }
    static func ease(_ ms: Double, after: Double = 0) -> Animation { timed(.easeInOut, ms, after) }
    static func linear(_ ms: Double) -> Animation { timed(.linear, ms, 0) }

    static func timed(_ curve: UnitCurve, _ ms: Double, _ after: Double) -> Animation {
        .timingCurve(curve, duration: ms * slow / 1000).delay(after * slow / 1000)
    }

    static let liveryStripes = 8
    static let liveryStripeMs = 360.0
    static let liveryGapMs = 12.0
    static var liveryMs: Double { liveryStripeMs + liveryGapMs * Double(liveryStripes - 1) }

    static func liveryLeft(_ stripe: Int, of gone: CGFloat) -> CGFloat {
        let t = (Double(gone) * liveryMs - liveryGapMs * Double(stripe)) / liveryStripeMs
        return CGFloat(inOutCurve.value(at: min(1, max(0, t))))
    }

    static let rootHoldMs = liveryMs
    static let busWheelTurns: CGFloat = 2
}

struct Arrival: Equatable {
    var waits = false
    var began: Date?
    var from = CGSize.zero
    var lasts = 0.0
    var starts = 0.0
    var gap = 0.0

    static let none = Arrival()
    static let wholeMs = 1_300.0

    func isRecent(at now: Date = Date()) -> Bool {
        began.map { now.timeIntervalSince($0) * 1000 < Self.wholeMs * Motion.slow } ?? false
    }

    func start(of order: Int) -> Double { starts + gap * Double(order) }

    func left(of start: Double, at now: Date = Date()) -> Double? {
        guard let began else { return nil }
        let passed = now.timeIntervalSince(began) * 1000 / Motion.slow
        return passed < start + lasts ? max(0, start - passed) : nil
    }
}

extension EnvironmentValues {
    @Entry var arrival = Arrival.none
    @Entry var departing = false
    @Entry var headSettled: CGFloat = 1
    @Entry var pressShrinks = false
}

struct Away: ViewModifier {
    let on: Bool
    var by = CGSize.zero
    var grows: CGFloat = 1
    @Environment(\.accessibilityReduceMotion) private var still

    func body(content: Content) -> some View {
        let moved = on && !still
        content
            .scaleEffect(moved ? grows : 1)
            .offset(moved ? by : .zero)
            .opacity(on ? 0 : 1)
    }
}

private struct Stage: ViewModifier {
    @State private var own: Bool
    @State private var waits: Bool
    @State private var began: Date?
    @Environment(\.arrival) private var around

    init(arriving: Bool, within: Bool) {
        _own = State(initialValue: arriving || !within)
        _waits = State(initialValue: arriving)
    }

    func body(content: Content) -> some View {
        content
            .environment(\.arrival, own ? Arrival(waits: waits, began: began) : around)
            .onAppear {
                guard waits else { return }
                began = Date()
                waits = false
            }
    }
}

private struct Pieces: ViewModifier {
    let from: CGSize
    let lasts: Double
    let starts: Double
    let gap: Double
    @Environment(\.arrival) private var arrival

    func body(content: Content) -> some View {
        content.environment(
            \.arrival, Arrival(waits: arrival.waits, began: arrival.began, from: from, lasts: lasts, starts: starts, gap: gap))
    }
}

private struct Arrives: ViewModifier {
    var order: Int?
    var from = CGSize.zero
    var grows: CGFloat = 1
    var lasts = 0.0
    var starts = 0.0
    var curve = Motion.outCurve
    @State private var here = false
    @State private var late: Double?
    @Environment(\.arrival) private var arrival
    @Environment(\.accessibilityReduceMotion) private var still

    func body(content: Content) -> some View {
        let start = order.map { arrival.start(of: $0) } ?? starts
        let length = order == nil ? lasts : arrival.lasts
        let lateBy = here ? nil : arrival.waits ? nil : Arrival(began: arrival.began, lasts: length).left(of: start)
        let away = arrival.waits || lateBy != nil
        content
            .modifier(Away(on: away, by: order == nil ? from : arrival.from, grows: grows))
            .animation(still ? Motion.calm : Motion.timed(curve, length, late ?? start), value: away)
            .onAppear {
                late = lateBy
                here = true
            }
    }
}

private struct Departs: ViewModifier {
    let to: CGSize
    var shrinks: CGFloat = 1
    let ms: Double
    @Environment(\.departing) private var departing
    @Environment(\.accessibilityReduceMotion) private var still

    func body(content: Content) -> some View {
        content
            .modifier(Away(on: departing, by: to, grows: shrinks))
            .animation(still ? Motion.calm : Motion.out(ms), value: departing)
    }
}

private struct TabBarArrives: ViewModifier {
    @State private var shown = false
    @Environment(\.arrival) private var arrival
    @Environment(\.accessibilityReduceMotion) private var still
    @Environment(\.horizontalSizeClass) private var width

    func body(content: Content) -> some View {
        let arriving = arrival.waits || arrival.began != nil
        content
            .toolbar(arriving && !shown && !still && width == .compact ? .hidden : .automatic, for: .tabBar)
            .task(id: arrival.began) {
                guard arrival.began != nil else { return }
                try? await Task.sleep(for: .milliseconds(320 * Motion.slow))
                withAnimation(Motion.drawer(420)) { shown = true }
            }
    }
}

extension View {
    func stages(arriving: Bool, within: Bool = false) -> some View { modifier(Stage(arriving: arriving, within: within)) }

    func tabBarArrives() -> some View { modifier(TabBarArrives()) }

    func pieces(from: CGSize, lasts: Double, starts: Double, gap: Double) -> some View {
        modifier(Pieces(from: from, lasts: lasts, starts: starts, gap: gap))
    }

    func arrives(_ order: Int) -> some View { modifier(Arrives(order: order)) }

    func arrives(
        from: CGSize = .zero, growing: CGFloat = 1, lasts: Double, starts: Double = 0, curve: UnitCurve = Motion.outCurve
    ) -> some View {
        modifier(Arrives(from: from, grows: growing, lasts: lasts, starts: starts, curve: curve))
    }

    func departs(to: CGSize = .zero, shrinking: CGFloat = 1, ms: Double) -> some View {
        modifier(Departs(to: to, shrinks: shrinking, ms: ms))
    }
}

private struct Held: ViewModifier, Animatable {
    var gone: Double

    nonisolated var animatableData: Double {
        get { gone }
        set { gone = newValue }
    }

    func body(content: Content) -> some View { content }
}

struct FadesIn: ViewModifier {
    @State private var away: Bool

    init(on: Bool) { _away = State(initialValue: on) }

    func body(content: Content) -> some View {
        content
            .animation(Motion.out(210, after: 90)) { $0.opacity(away ? 0 : 1) }
            .onAppear { away = false }
    }
}

struct Drift: Transition {
    var x: CGFloat = 0
    var y: CGFloat = 0
    var grows: CGFloat = 1

    func body(content: Content, phase: TransitionPhase) -> some View {
        content.modifier(Away(on: !phase.isIdentity, by: CGSize(width: x, height: y), grows: grows))
    }
}

struct Leaves: Transition {
    enum Screen { case welcome, setup, tabs, restoring }

    let screen: Screen
    var deep = false
    var inPieces: @MainActor () -> Bool = { false }

    @ViewBuilder
    func body(content: Content, phase: TransitionPhase) -> some View {
        let gone = phase == .didDisappear
        switch screen {
        case .welcome:
            let pieces = gone && !deep && inPieces()
            content
                .environment(\.departing, pieces)
                .modifier(Away(on: gone && !pieces, by: CGSize(width: deep ? -48 : 0, height: 0)))
                .opacity(phase == .willAppear ? 0 : 1)
                .modifier(Held(gone: gone ? 1 : 0))
                .animation(pieces ? Motion.linear(Motion.rootHoldMs) : gone ? Motion.out(200) : Motion.calm, value: phase)
                .allowsHitTesting(!gone)
        case .setup:
            content
                .modifier(Away(on: gone, by: CGSize(width: 0, height: 16)))
                .animation(Motion.out(200), value: phase)
                .allowsHitTesting(!gone)
        case .tabs, .restoring:
            content
                .opacity(gone ? 0 : 1)
                .animation(Motion.calm, value: phase)
                .allowsHitTesting(!gone)
        }
    }
}

struct StepTaps {
    static let hold: TimeInterval = 0.3
    private var changed: Date?

    mutating func stepChanged(at now: Date = Date()) { changed = now }

    func taken(at now: Date = Date()) -> Bool { changed.map { now.timeIntervalSince($0) >= Self.hold } ?? true }
}

@MainActor
final class ScreenTrail {
    enum Screen { case welcome, setup, tabs, restoring }

    static let fresh: TimeInterval = 2
    private var on: Screen?
    private var changed = Date.distantPast

    func came(to screen: Screen, at now: Date = Date()) -> Bool {
        if let on, on != screen { changed = now }
        on = screen
        return now.timeIntervalSince(changed) < Self.fresh
    }
}

struct PressShrinks: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var still

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed && !still ? 0.97 : 1)
            .animation(Motion.out(140), value: configuration.isPressed)
    }
}
