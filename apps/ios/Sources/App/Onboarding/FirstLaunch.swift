import SwiftUI
import UIKit

struct Beat: Equatable {
    let starts: Double
    let lasts: Double
    var curve = Motion.outCurve

    var ends: Double { starts + lasts }

    func at(_ ms: Double) -> CGFloat {
        let t = (ms - starts) / lasts
        return t <= 0 ? 0 : t >= 1 ? 1 : CGFloat(curve.value(at: t))
    }
}

@MainActor @Observable
final class FirstLaunch {
    enum Beats {
        static let tile = Beat(starts: 0, lasts: 220)
        static let pole = Beat(starts: 140, lasts: 320)
        static let flag = Beat(starts: 360, lasts: 320)
        static let dot = Beat(starts: 600, lasts: 220)
        static let climb = Beat(starts: 800, lasts: 520, curve: Motion.inOutCurve)
        static let livery = Beat(starts: 900, lasts: 560, curve: Motion.inOutCurve)
        static let wordmark = Beat(starts: 1_240, lasts: 400)
        static let tagline = Beat(starts: 1_300, lasts: 400)
        static let badges = Beat(starts: 1_360, lasts: 400)
        static let start = Beat(starts: 1_410, lasts: 400)
        static let language = Beat(starts: 1_410, lasts: 300)
        static let signIn = Beat(starts: 1_450, lasts: 400)
        static let links = Beat(starts: 1_490, lasts: 400)
    }

    static let markGrows: CGFloat = 1.25
    static let markFrom: CGFloat = 0.95
    static let rise: CGFloat = 12
    static let buttonsWorkMs = 1_500.0
    static let wholeMs = 1_890.0
    static let overMs = wholeMs + 1
    static let calmMs = 180.0

    private static let key = "firstLaunch.over"

    static func plays(in defaults: UserDefaults, onWelcome: Bool) -> Bool { onWelcome && !defaults.bool(forKey: key) }

    static func markOver(in defaults: UserDefaults) { defaults.set(true, forKey: key) }

    let calm: Bool
    private(set) var ms: Double
    private var begun: Bool

    convenience init(opening app: AppModel) {
        self.init(
            plays: Self.plays(in: Shared.defaults, onWelcome: !app.paired && app.signedOutReason == nil && !Outdated.required),
            calm: UIAccessibility.isReduceMotionEnabled || UIAccessibility.isVoiceOverRunning)
    }

    init(plays: Bool, calm: Bool) {
        self.calm = calm
        ms = plays ? 0 : Self.overMs
        begun = !plays
    }

    var lastsMs: Double { calm ? Self.calmMs : Self.wholeMs }

    func begin() {
        guard !begun else { return }
        begun = true
        withAnimation(Motion.linear(lastsMs)) { ms = lastsMs }
    }

    func skip() {
        guard ms != Self.overMs else { return }
        begun = true
        var cut = Transaction()
        cut.disablesAnimations = true
        withTransaction(cut) { ms = Self.overMs }
    }

    func leftScreen() {
        if begun { skip() }
    }

    var piecesMs: Double { calm ? Self.overMs : ms }
    var pageMs: Double { calm ? ms : Self.overMs }
}

private struct Rises: ViewModifier, Animatable {
    var ms: Double
    let beat: Beat
    let by: CGFloat

    nonisolated var animatableData: Double {
        get { ms }
        set { ms = newValue }
    }

    func body(content: Content) -> some View {
        let here = beat.at(ms)
        content.opacity(here).offset(y: by * (1 - here))
    }
}

private struct Opens: ViewModifier {
    let beat: Beat
    let by: CGFloat
    @Environment(FirstLaunch.self) private var launch

    func body(content: Content) -> some View { content.modifier(Rises(ms: launch.piecesMs, beat: beat, by: by)) }
}

private struct PageOpens: ViewModifier, Animatable {
    var piecesMs: Double
    var pageMs: Double
    let skip: () -> Void

    nonisolated var animatableData: AnimatablePair<Double, Double> {
        get { AnimatablePair(piecesMs, pageMs) }
        set { (piecesMs, pageMs) = (newValue.first, newValue.second) }
    }

    func body(content: Content) -> some View {
        content
            .opacity(min(1, pageMs / FirstLaunch.calmMs))
            .overlay {
                if piecesMs < FirstLaunch.buttonsWorkMs {
                    Color.clear
                        .contentShape(Rectangle())
                        .ignoresSafeArea()
                        .onTapGesture(perform: skip)
                        .accessibilityHidden(true)
                }
            }
    }
}

struct WelcomeMark: View, Animatable {
    nonisolated static let space = "welcome"
    nonisolated static let side: CGFloat = 92
    nonisolated static let halo: CGFloat = 6
    nonisolated static let half = side / 2 + halo

    var ms: Double

    nonisolated var animatableData: Double {
        get { ms }
        set { ms = newValue }
    }

    var body: some View {
        let tile = FirstLaunch.Beats.tile.at(ms)
        let climbed = FirstLaunch.Beats.climb.at(ms)
        let settled = FirstLaunch.markFrom + (1 - FirstLaunch.markFrom) * tile
        let scale = settled + (1 - settled) * climbed
        let grown = FirstLaunch.markGrows + (1 - FirstLaunch.markGrows) * climbed
        TerminusMark(
            pole: FirstLaunch.Beats.pole.at(ms), flag: FirstLaunch.Beats.flag.at(ms), dot: FirstLaunch.Beats.dot.at(ms)
        )
        .frame(width: Self.side, height: Self.side)
        .shadow(color: .black.opacity(0.25), radius: 12, y: 6)
        .padding(Self.halo)
        .background(Color.page.opacity(climbed), in: RoundedRectangle(cornerRadius: 30, style: .continuous))
        .opacity(tile)
        .visualEffect { mark, place in
            let middle = place.bounds(of: .named(Self.space))?.midY ?? place.size.height / 2
            return mark.scaleEffect(scale * grown).offset(y: (middle - place.size.height / 2) * (1 - climbed))
        }
    }
}

extension View {
    func opens(_ beat: Beat, by rise: CGFloat = FirstLaunch.rise) -> some View { modifier(Opens(beat: beat, by: rise)) }

    func playsFirstLaunch(interrupted: Bool) -> some View { modifier(PlaysFirstLaunch(interrupted: interrupted)) }
}

private struct PlaysFirstLaunch: ViewModifier {
    let interrupted: Bool
    @Environment(FirstLaunch.self) private var launch
    @State private var size: CGSize?
    @Environment(\.scenePhase) private var phase

    func body(content: Content) -> some View {
        content
            .modifier(PageOpens(piecesMs: launch.piecesMs, pageMs: launch.pageMs, skip: launch.skip))
            .onChange(of: phase, initial: true) { _, now in
                if now == .active { launch.begin() } else { launch.leftScreen() }
            }
            .onChange(of: interrupted, initial: true) { _, now in
                if now { launch.skip() }
            }
            .onGeometryChange(for: CGSize.self) {
                $0.size
            } action: { now in
                if let size, size != now { launch.leftScreen() }
                size = now
            }
            .onDisappear { launch.skip() }
    }
}
