import SwiftUI

struct WelcomeFlow: View {
    @State private var path: [Page] = []
    @State private var model = WelcomeModel.shared

    enum Page: Hashable { case signIn, pair }

    var body: some View {
        NavigationStack(path: $path) {
            WelcomeView(model: model, open: { path.append($0) })
                .toolbar(.hidden, for: .navigationBar)
                .navigationDestination(for: Page.self) { page in
                    switch page {
                    case .signIn: SignInView(model: SignInModel()) {}
                    case .pair: PairView(model: model)
                    }
                }
        }
        .asksToPair()
    }
}

private struct PairQuestion: ViewModifier {
    @State private var welcome = WelcomeModel.shared

    func body(content: Content) -> some View {
        content
            .alert(
                (onIPad ? L("Pair this iPad?") : L("Pair this phone?")),
                isPresented: Binding(get: { welcome.pendingPair != nil }, set: { if !$0 { welcome.pendingPair = nil } }),
                presenting: welcome.pendingPair
            ) { p in
                Button(L("Pair")) { welcome.pair(p.code) }
                Button(L("Cancel"), role: .cancel) { welcome.pendingPair = nil }
            } message: { p in
                Text(
                    onIPad
                        ? L(
                            "This link pairs this iPad with %@. Only continue if you created this code on your own account page. A code from someone else would send your trips and location to their account.",
                            p.account)
                        : L(
                            "This link pairs this phone with %@. Only continue if you created this code on your own account page. A code from someone else would send your trips and location to their account.",
                            p.account))
            }
    }
}

extension View {
    func asksToPair() -> some View { modifier(PairQuestion()) }
}

struct WelcomeView: View {
    let model: WelcomeModel
    let open: (WelcomeFlow.Page) -> Void
    @Environment(AppModel.self) private var app

    var body: some View {
        ViewThatFits(in: .vertical) {
            page(livery: 130...360)
            ScrollView { page(livery: 160...160) }
        }
        .background(Color.page.ignoresSafeArea())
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
            ZStack(alignment: .bottom) {
                WelcomeLivery()
                TerminusMark()
                    .frame(width: 92, height: 92)
                    .shadow(color: .black.opacity(0.25), radius: 12, y: 6)
                    .padding(6)
                    .background(Color.page, in: RoundedRectangle(cornerRadius: 30, style: .continuous))
            }
            .frame(minHeight: livery.lowerBound, maxHeight: livery.upperBound)
            Wordmark(size: 46)
                .tracking(-1)
                .padding(.top, 16)
            Text(L("When to leave for class, and which bus to catch."))
                .font(.title3)
                .foregroundStyle(Color.muted)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 40)
                .padding(.top, 8)
            HStack(spacing: 6) {
                ForEach(WelcomeLivery.services, id: \.svc) { BusBadge(svc: $0.svc, color: $0.color, size: 13) }
            }
            .padding(.top, 14)
            .accessibilityHidden(true)
            Spacer(minLength: 24)
            actions
        }
    }

    private var busy: Bool { model.pairing }

    @ViewBuilder private var actions: some View {
        VStack(spacing: 0) {
            if Outdated.required {
                Banner(text: L("Update terminus to keep using it.")) {}
                    .padding(.bottom, 12)
            }
            if let m = (model.pendingPair == nil ? model.pairError : nil) ?? app.signedOutReason {
                Text(m)
                    .font(.subheadline)
                    .foregroundStyle(Color.bad)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.bottom, 12)
                    .announced(m)
            }
            Button(L("Get started")) { model.start() }
                .buttonStyle(.primary)
                .disabled(busy)
                .accessibilityIdentifier("welcome.start")
            Text(L("About a minute to set up. No email or sign-in needed."))
                .font(.footnote)
                .foregroundStyle(Color.muted)
                .multilineTextAlignment(.center)
                .padding(.vertical, 10)
            Button(L("I already have an account")) { open(.signIn) }
                .buttonStyle(.secondary)
                .disabled(busy)
                .accessibilityIdentifier("welcome.signIn")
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

    var body: some View {
        Canvas { g, size in
            let rise = min(size.width * 0.25, 110)
            let unit = size.height / 300
            let left = size.height - 60 * unit + rise / 2
            let right = left - rise
            func strip(_ from: CGFloat, _ to: CGFloat, _ color: Color) {
                var p = Path()
                p.move(to: CGPoint(x: 0, y: left - from))
                p.addLine(to: CGPoint(x: size.width, y: right - from))
                p.addLine(to: CGPoint(x: size.width, y: right - to - 1))
                p.addLine(to: CGPoint(x: 0, y: left - to - 1))
                p.closeSubpath()
                g.fill(p, with: .color(color))
            }
            strip(0, 6 * unit, .brand)
            let stripe = 20 * unit
            var at = 16 * unit
            for s in Self.services.filter({ $0.svc != "P" }).reversed() {
                strip(at, at + stripe, Color(hex: s.color) ?? .gray)
                at += stripe
            }
        }
        .accessibilityHidden(true)
    }
}

struct TerminusMark: View {
    var body: some View {
        Canvas { g, size in
            let u = min(size.width, size.height) / 64
            let orange = Color(rgb: 0xFB923C)
            func rr(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, _ r: CGFloat) -> Path {
                Path(roundedRect: CGRect(x: x * u, y: y * u, width: w * u, height: h * u), cornerRadius: r * u, style: .continuous)
            }
            g.fill(rr(0, 0, 64, 64, 15), with: .color(Color(rgb: 0x1C1917)))
            g.fill(rr(14, 14, 36, 9, 4.5), with: .color(orange))
            g.fill(rr(27.5, 14, 9, 36, 4.5), with: .color(orange))
            g.fill(Path(ellipseIn: CGRect(x: 39.5 * u, y: 32.5 * u, width: 9 * u, height: 9 * u)), with: .color(Color(rgb: 0xFAFAF9)))
        }
        .accessibilityHidden(true)
    }
}
