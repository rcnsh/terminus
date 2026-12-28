import SwiftUI

struct WelcomeFlow: View {
    @State private var path: [Page] = []
    @State private var model = WelcomeModel.shared
    @Binding var deep: Bool

    enum Page: Hashable { case signIn, pair }

    var body: some View {
        NavigationStack(path: $path) {
            WelcomeView(model: model, pairPageOpen: path.last == .pair, open: { path.append($0) })
                .toolbar(.hidden, for: .navigationBar)
                .navigationDestination(for: Page.self) { page in
                    switch page {
                    case .signIn: SignInView(model: SignInModel()) {}
                    case .pair: PairView(model: model)
                    }
                }
        }
        .onChange(of: path.isEmpty, initial: true) { _, empty in deep = !empty }
        .onChange(of: path) { before, now in
            if before.last == .pair, now.isEmpty { model.leavePairing() }
        }
    }
}

private struct PairQuestion: ViewModifier {
    @State private var welcome = WelcomeModel.shared

    func body(content: Content) -> some View {
        let discards = AppModel.shared.hasSetupAnswers
        content
            .alert(
                (onIPad ? L("Pair this iPad?") : L("Pair this phone?")),
                isPresented: Binding(get: { welcome.pendingPair != nil }, set: { if !$0 { welcome.pendingPair = nil } }),
                presenting: welcome.pendingPair
            ) { p in
                Button(discards ? L("Discard and pair") : L("Pair"), role: discards ? .destructive : nil) {
                    welcome.pair(p.code, confirmed: true)
                }
                Button(L("Cancel"), role: .cancel) { welcome.pendingPair = nil }
            } message: { p in
                let warning = L("Pairing will discard your setup answers and use the other account’s setup.")
                if let account = p.account {
                    Text(
                        (onIPad
                            ? L(
                                "This link pairs this iPad with %@. Only continue if you created this code on your own account page. A code from someone else would send your trips and location to their account.",
                                account)
                            : L(
                                "This link pairs this phone with %@. Only continue if you created this code on your own account page. A code from someone else would send your trips and location to their account.",
                                account)) + (discards ? "\n\n" + warning : ""))
                } else {
                    Text(warning)
                }
            }
    }
}

extension View {
    func asksToPair() -> some View { modifier(PairQuestion()) }
}

struct WelcomeView: View {
    let model: WelcomeModel
    let pairPageOpen: Bool
    let open: (WelcomeFlow.Page) -> Void
    @Environment(AppModel.self) private var app
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        ViewThatFits(in: .vertical) {
            page(livery: 130...360)
            ScrollView { page(livery: 160...160) }
        }
        .coordinateSpace(.named(WelcomeMark.space))
        .playsFirstLaunch(interrupted: message != nil || model.pendingPair != nil || Outdated.required)
        .background(Color.page.ignoresSafeArea())
        .announced(message)
        .onAppear {
            Api.openConnection()
            Task { await CampusStore.shared.readKept() }
        }
    }

    private func page(livery: ClosedRange<CGFloat>) -> some View {
        VStack(spacing: 0) {
            LanguageSwitch()
                .frame(maxWidth: .infinity, alignment: .trailing)
                .padding(.horizontal, 12)
                .opens(FirstLaunch.Beats.language, by: 0)
                .departs(ms: 140)
            ZStack(alignment: .bottom) {
                WelcomeLivery()
                WelcomeMark()
                    .departs(to: CGSize(width: -40, height: 0), shrinking: 0.95, ms: 180)
            }
            .frame(minHeight: livery.lowerBound, maxHeight: livery.upperBound)
            VStack(spacing: 0) {
                Wordmark(size: 46)
                    .tracking(-1)
                    .padding(.top, 16)
                    .opens(FirstLaunch.Beats.wordmark)
                Text(L("When to leave for class, and which bus to catch."))
                    .font(.title3)
                    .foregroundStyle(Color.muted)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 40)
                    .padding(.top, 8)
                    .opens(FirstLaunch.Beats.tagline)
                HStack(spacing: 6) {
                    ForEach(WelcomeLivery.services, id: \.svc) { BusBadge(svc: $0.svc, color: $0.color, size: 13) }
                }
                .padding(.top, 14)
                .opens(FirstLaunch.Beats.badges)
                .accessibilityHidden(true)
                Spacer(minLength: 24)
                actions
            }
            .animation(still ? nil : Motion.out(200), value: message)
            .departs(to: CGSize(width: -48, height: 0), ms: 200)
        }
    }

    private var message: String? { (model.pendingPair == nil && !pairPageOpen ? model.pairError : nil) ?? app.signedOutReason }

    @ViewBuilder private var actions: some View {
        VStack(spacing: 0) {
            if Outdated.required {
                Banner(text: L("Update terminus to keep using it.")) {
                    Button(L("Update")) { openInSafari(Api.updateLink(bundle: Bundle.main.bundleIdentifier)) }
                        .font(.subheadline.weight(.semibold))
                        .accessibilityIdentifier("welcome.update")
                }
                .padding(.bottom, 12)
            }
            if let m = message {
                Text(m)
                    .font(.subheadline)
                    .foregroundStyle(Color.bad)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.bottom, 12)
                    .transition(Drift(y: -4).animation(still ? Motion.calm : Motion.out(200)))
            }
            Button(app.resumesSetup ? L("Resume setup") : L("Get started")) { model.start() }
                .buttonStyle(.primary)
                .disabled(model.pairing)
                .accessibilityIdentifier("welcome.start")
                .opens(FirstLaunch.Beats.start)
                .padding(.bottom, 12)
            Button(L("Sign in")) { open(.signIn) }
                .buttonStyle(.secondary)
                .disabled(model.pairing)
                .accessibilityIdentifier("welcome.signIn")
                .opens(FirstLaunch.Beats.signIn)
            HStack(spacing: 4) {
                Button(L("Pair with a code instead")) { open(.pair) }
                    .accessibilityIdentifier("welcome.pair")
                    .padding(.horizontal, 10)
                    .frame(minHeight: 44)
                if let url = URL(string: Api.linkBase + "/privacy") {
                    Link(L("Privacy"), destination: url)
                        .foregroundStyle(Color.muted)
                        .padding(.horizontal, 10)
                        .frame(minHeight: 44)
                }
            }
            .font(.subheadline.weight(.medium))
            .padding(.top, 6)
            .opens(FirstLaunch.Beats.links)
        }
        .column(gutter: 24)
        .padding(.bottom, 12)
    }
}

private struct LanguageSwitch: View {
    @Environment(Prefs.self) private var prefs

    var body: some View {
        HStack(spacing: 0) {
            ForEach([("en", "English"), ("zh", "中文")], id: \.0) { lang, name in
                let on = (lang == "zh") == Lang.zh
                Button {
                    if !on { prefs.lang = lang }
                } label: {
                    Text(verbatim: name)
                        .font(.subheadline.weight(on ? .semibold : .medium))
                        .foregroundStyle(on ? Color.muted : Color.brand)
                        .padding(.horizontal, 12)
                        .frame(minHeight: 44)
                }
                .environment(\.locale, Locale(identifier: lang == "zh" ? "zh-Hans" : "en"))
                .accessibilityAddTraits(on ? .isSelected : [])
                .accessibilityIdentifier("welcome.lang.\(lang)")
            }
        }
    }
}

struct WelcomeLivery: View {
    static let services: [(svc: String, color: String)] = [
        ("A1", "#D32F2F"), ("A2", "#D9A000"), ("D1", "#EC4FA0"), ("D2", "#8E44C9"),
        ("K", "#2B9AD6"), ("R1", "#F57C1F"), ("R2", "#34A853"), ("P", "#8A939C"),
    ]

    @Environment(FirstLaunch.self) private var launch
    @Environment(\.departing) private var departing
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        LiveryStripes(ms: launch.piecesMs, gone: departing && !still ? 1 : 0)
            .animation(Motion.linear(Motion.liveryMs), value: departing)
            .opacity(departing && still ? 0 : 1)
            .animation(Motion.calm, value: departing)
            .accessibilityHidden(true)
    }
}

private struct LiveryStripes: View, Animatable {
    let ms: Double
    var gone: CGFloat

    nonisolated var animatableData: CGFloat {
        get { gone }
        set { gone = newValue }
    }

    var body: some View {
        let open = FirstLaunch.Beats.livery.at(ms)
        let climbed = FirstLaunch.Beats.climb.at(ms)
        Canvas { g, size in
            let rise = min(size.width * 0.25, 110)
            let unit = size.height / 300
            let left = size.height - 60 * unit + rise / 2
            func strip(_ order: Int, _ from: CGFloat, _ to: CGFloat, _ color: Color) {
                let end = size.width * (1 - 1.05 * Motion.liveryLeft(order, of: gone))
                guard end > 0 else { return }
                func y(_ x: CGFloat, _ up: CGFloat) -> CGFloat { left - rise * x / size.width - up }
                var p = Path()
                p.move(to: CGPoint(x: 0, y: y(0, from)))
                p.addLine(to: CGPoint(x: end, y: y(end, from)))
                p.addLine(to: CGPoint(x: end, y: y(end, to + 1)))
                p.addLine(to: CGPoint(x: 0, y: y(0, to + 1)))
                p.closeSubpath()
                g.fill(p, with: .color(color))
            }
            let shuttles = WelcomeLivery.services.filter { $0.svc != "P" }
            strip(shuttles.count, 0, 6 * unit, .brand)
            let stripe = 20 * unit
            var at = 16 * unit
            for (order, s) in shuttles.reversed().enumerated() {
                strip(order, at, at + stripe, Color(hex: s.color) ?? .gray)
                at += stripe
            }
        }
        .opacity(open > 0 ? 1 : 0)
        .visualEffect { flag, place in
            let mark = place.size.height - WelcomeMark.half
            let middle = place.bounds(of: .named(WelcomeMark.space))?.midY ?? mark
            return
                flag
                .scaleEffect(max(open, 0.001), anchor: UnitPoint(x: 0.5, y: mark / max(place.size.height, 1)))
                .offset(y: (middle - mark) * (1 - climbed))
        }
    }
}

struct TerminusMark: View {
    var pole: CGFloat = 1
    var flag: CGFloat = 1
    var dot: CGFloat = 1

    var body: some View {
        Canvas { g, size in
            let u = min(size.width, size.height) / 64
            let orange = Color(rgb: 0xFB923C)
            func rr(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, _ r: CGFloat) -> Path {
                Path(roundedRect: CGRect(x: x * u, y: y * u, width: w * u, height: h * u), cornerRadius: r * u, style: .continuous)
            }
            func part(_ path: Path, _ color: Color, x: CGFloat, y: CGFloat, across: CGFloat = 1, up: CGFloat = 1) {
                guard across > 0, up > 0 else { return }
                let grown = CGAffineTransform(translationX: x * u, y: y * u).scaledBy(x: across, y: up).translatedBy(x: -x * u, y: -y * u)
                g.fill(path.applying(grown), with: .color(color))
            }
            g.fill(rr(0, 0, 64, 64, 15), with: .color(Color(rgb: 0x1C1917)))
            part(rr(14, 14, 36, 9, 4.5), orange, x: 32, y: 18.5, across: flag)
            part(rr(27.5, 14, 9, 36, 4.5), orange, x: 32, y: 50, up: pole)
            let spot = Path(ellipseIn: CGRect(x: 39.5 * u, y: 32.5 * u, width: 9 * u, height: 9 * u))
            let size = 0.5 + 0.5 * dot
            part(spot, Color(rgb: 0xFAFAF9).opacity(dot), x: 44, y: 37, across: size, up: size)
        }
        .accessibilityHidden(true)
    }
}
