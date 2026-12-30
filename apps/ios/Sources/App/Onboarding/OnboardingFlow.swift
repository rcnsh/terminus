import SwiftUI

struct OnboardingFlow: View {
    var arriving = false
    @State private var model = AppModel.shared.starting ?? OnboardingModel(at: AppModel.shared.savedStep)
    @State private var welcome = WelcomeModel.shared

    var body: some View {
        VStack(spacing: 0) {
            HStack(alignment: .top, spacing: 4) {
                SetupStepLine(step: model.step)
                ZStack {
                    skipLabel(busy: false).hidden()
                    if model.offersSkip {
                        let busy = model.slowToLeave == .skip
                        Button {
                            model.finish(by: .skip)
                        } label: {
                            skipLabel(busy: busy)
                        }
                        .accessibilityLabel(busy ? L("Starting…") : L("Skip setup"))
                        .disabled(model.slowToLeave != nil)
                        .accessibilityIdentifier("setup.skipAll")
                        .transition(.opacity)
                    }
                }
                .animation(Motion.out(170), value: model.offersSkip)
                .font(.subheadline.weight(.semibold))
                .frame(minHeight: 44)
                .padding(.top, -8)
                .arrives(lasts: 220, starts: 320)
            }
            .padding(.leading, 8)
            .padding(.trailing, 16)
            .frame(maxWidth: columnWidth)
            .frame(maxWidth: .infinity)
            .padding(.top, 12)
            .padding(.bottom, 4)
            if model.stillMakingAccount {
                SetupStatus(text: L("Still starting…")).accessibilityIdentifier("setup.stillMaking")
            }
            if welcome.joining {
                SetupStatus(text: L("Pairing…")).accessibilityIdentifier("setup.pairing")
            } else if let why = welcome.pairError {
                SetupStatus(text: why, color: .bad).accessibilityIdentifier("setup.pairError")
            }
            if model.profile == nil {
                loading
                if model.canGoBack {
                    HStack {
                        SetupBack(model: model)
                        Spacer()
                    }
                    .column(gutter: 20)
                    .padding(.top, 10)
                    .padding(.bottom, 8)
                }
            } else {
                ZStack {
                    page
                        .timed(model.step == 0 ? .setupQuestion : .setupStep(model.step))
                        .pieces(
                            from: CGSize(width: model.moved ? (model.forward ? 72 : -72) : 56, height: 0), lasts: model.moved ? 400 : 420,
                            starts: model.moved ? 50 : 270, gap: 45
                        )
                        .stages(arriving: model.moved, within: true)
                        .id(model.step)
                        .transition(SetupStepLeaves(model: model))
                }
                .animation(Motion.out(170), value: model.step)
                SetupBar(model: model)
                    .opacity(model.slowToLeave == .skip ? 0.4 : 1)
                    .disabled(model.slowToLeave == .skip)
                    .allowsHitTesting(!model.finishing)
                    .column(gutter: 20)
                    .padding(.top, 10)
                    .padding(.bottom, 8)
                    .background(Color.page)
                    .arrives(from: CGSize(width: 0, height: 24), lasts: 380, starts: 320)
            }
        }
        .background { Color.page.ignoresSafeArea().arrives(lasts: 1, starts: Motion.rootHoldMs, curve: .linear) }
        .stages(arriving: arriving)
        .environment(\.pressShrinks, true)
        .onAppear { AppModel.shared.trackSetup(model) }
        .task { if model.profile == nil { await model.load() } }
    }

    private func skipLabel(busy: Bool) -> some View {
        ZStack(alignment: .trailing) {
            Text(L("Skip setup")).opacity(busy ? 0 : 1)
            Text(L("Starting…")).opacity(busy ? 1 : 0)
        }
    }

    @ViewBuilder private var loading: some View {
        if let m = model.message {
            VStack(spacing: 16) {
                Text(m)
                    .foregroundStyle(Color.bad)
                    .multilineTextAlignment(.center)
                    .announced(m)
                Button(L("Try again")) { Task { await model.load() } }
                    .buttonStyle(ChipButtonStyle(filled: true))
            }
            .padding(32)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            VStack(alignment: .leading, spacing: 0) {
                VStack(alignment: .leading, spacing: 0) {
                    SkeletonLine(font: .largeTitle.bold(), fraction: 0.75)
                    SkeletonLine(font: .body, fraction: 0.9).padding(.top, 6)
                    SkeletonLine(font: .body, fraction: 0.6).padding(.bottom, 20)
                }
                if model.step == 0 { SetupTilesSkeleton() }
            }
            .shimmering()
            .skeletonSpoken()
            .column(gutter: 20)
            .padding(.top, 14)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .arrives(from: CGSize(width: 56, height: 0), lasts: 420, starts: 270)
        }
    }

    @ViewBuilder private var page: some View {
        switch model.step {
        case 0: SetupHomeStep(model: model)
        case 1: SetupClassesStep(model: model)
        default: SetupAlertsStep(model: model)
        }
    }
}

private struct SetupStatus: View {
    let text: String
    var color = Color.muted

    var body: some View {
        Text(text)
            .font(.footnote)
            .foregroundStyle(color)
            .fixedSize(horizontal: false, vertical: true)
            .column(gutter: 20)
            .padding(.vertical, 6)
            .announced(text)
    }
}

private struct SetupStepLeaves: Transition {
    let model: OnboardingModel

    func body(content: Content, phase: TransitionPhase) -> some View {
        content
            .modifier(Away(on: phase == .didDisappear, by: CGSize(width: model.forward ? -48 : 48, height: 0)))
            .allowsHitTesting(phase != .didDisappear)
    }
}

private struct SetupStepLine: View {
    let step: Int
    private var names: [String] { [L("Home"), L("Classes"), L("Alerts")] }
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        let n = OnboardingModel.steps
        VStack(spacing: 6) {
            GeometryReader { geo in
                let cell = geo.size.width / CGFloat(n)
                let y = geo.size.height / 2
                SetupStepTrack(run: cell * CGFloat(n - 1) + 4, done: CGFloat(step) / CGFloat(n - 1))
                    .position(x: geo.size.width / 2, y: y)
                ForEach(0..<n, id: \.self) { i in
                    SetupStepStop(order: i, passed: i < step)
                        .position(x: cell * (CGFloat(i) + 0.5), y: y)
                }
                Circle()
                    .fill(Color.page)
                    .overlay(Circle().strokeBorder(Color.brand, lineWidth: 5))
                    .frame(width: 18, height: 18)
                    .arrives(growing: 0.6, lasts: 260, starts: 180)
                    .position(x: cell * (CGFloat(step) + 0.5), y: y)
                    .animation(still ? nil : Motion.inOut(380), value: step)
            }
            .frame(height: 20)
            HStack(spacing: 0) {
                ForEach(Array(names.enumerated()), id: \.offset) { i, name in
                    Text(name)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(i == step ? Color.ink : Color.muted)
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                        .frame(maxWidth: .infinity)
                        .animation(Motion.ease(200), value: step)
                        .arrives(lasts: 220, starts: 220 + 80 * Double(i))
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(L("Step %@ of %@", "\(step + 1)", "\(OnboardingModel.steps)") + ", " + names[min(step, names.count - 1)])
        .accessibilityIdentifier("setup.progress")
    }
}

private struct SetupStepTrack: View {
    let run: CGFloat
    let done: CGFloat
    @Environment(\.arrival) private var arrival
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        ZStack {
            Capsule()
                .fill(Color.line)
                .scaleEffect(x: arrival.waits && !still ? 0 : 1, anchor: .leading)
                .opacity(arrival.waits && still ? 0 : 1)
                .animation(still ? Motion.calm : Motion.out(460, after: 180), value: arrival.waits)
            Capsule()
                .fill(Color.brand)
                .scaleEffect(x: done, anchor: .leading)
                .animation(still ? nil : Motion.inOut(380), value: done)
        }
        .frame(width: run, height: 4)
    }
}

private struct SetupStepStop: View {
    let order: Int
    let passed: Bool
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        let first = order == 0
        Circle()
            .fill(passed ? Color.brand : Color.page)
            .overlay(Circle().strokeBorder(passed ? Color.brand : Color.lineStrong, lineWidth: 3))
            .frame(width: 12, height: 12)
            .animation(still ? nil : Motion.ease(160, after: passed ? 140 : 0), value: passed)
            .arrives(growing: first ? 1 : 0.6, lasts: first ? 100 : 260, starts: first ? 400 : 300 + 80 * Double(order - 1))
    }
}

struct SetupPage<Content: View>: View {
    let title: String
    var sub: String?
    let model: OnboardingModel
    @ViewBuilder var content: Content
    @AccessibilityFocusState private var titleFocused: Bool

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    Text(title)
                        .font(.largeTitle.bold())
                        .foregroundStyle(Color.ink)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                        .accessibilityFocused($titleFocused)
                        .padding(.bottom, sub == nil ? 20 : 6)
                        .arrives(0)
                    if let sub {
                        Text(sub)
                            .font(.body)
                            .foregroundStyle(Color.muted)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.bottom, 20)
                            .arrives(1)
                    }
                    content
                    if let message = model.message { SetupMessage(text: message).accessibilityIdentifier("setup.message") }
                    if let failure = model.accountFailure { SetupAccountFailed(model: model, failure: failure) }
                }
                .column(gutter: 20)
                .padding(.top, 14)
                .padding(.bottom, 24)
            }
            .environment(\.setupScroll, proxy)
        }
        .opacity(model.slowToLeave != nil ? 0.4 : 1)
        .disabled(model.slowToLeave != nil)
        .allowsHitTesting(!model.finishing)
        .scrollDismissesKeyboard(.interactively)
        .onAppear { titleFocused = true }
    }
}

struct SetupMessage: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.subheadline)
            .foregroundStyle(Color.bad)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, 14)
            .announced(text)
    }
}

private struct SetupAccountFailed: View {
    let model: OnboardingModel
    let failure: OnboardingModel.AccountFailure

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(failure.text)
                .font(.subheadline)
                .foregroundStyle(Color.bad)
                .fixedSize(horizontal: false, vertical: true)
                .announced(failure.text)
                .accessibilityIdentifier("setup.accountFailed")
            if failure.outdated {
                Button(L("Update")) { openInSafari(Api.updateLink(bundle: Bundle.main.bundleIdentifier)) }
                    .buttonStyle(ChipButtonStyle(filled: true))
                    .accessibilityIdentifier("setup.update")
            } else {
                Button(L("Try again")) { Task { await model.haveAccount() } }
                    .buttonStyle(ChipButtonStyle(filled: true))
                    .accessibilityIdentifier("setup.tryAgain")
            }
        }
        .padding(.top, 14)
    }
}

private struct SetupBack: View {
    let model: OnboardingModel

    var body: some View {
        Button(L("Back")) { if model.taps.taken() { model.back() } }
            .font(.body.weight(.semibold))
            .padding(.horizontal, 12)
            .frame(minHeight: 52)
            .disabled(model.importing)
            .accessibilityIdentifier("setup.back")
    }
}

private struct SetupBar: View {
    let model: OnboardingModel
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        let step = model.step
        let pending = model.linkPending
        let last = step == OnboardingModel.steps - 1
        let later = step == 0 ? model.homeStops.isEmpty : step == 1 && model.classes.isEmpty && !pending
        let leaving = model.slowToLeave == .last
        let label =
            later ? L("I'll do this later") : !last ? L("Continue") : leaving ? L("Starting…") : L("Start using terminus")
        HStack(spacing: 8) {
            if model.canGoBack {
                SetupBack(model: model)
                    .disabled(leaving)
                    .transition(Drift(x: -12))
            }
            Button {
                guard model.taps.taken() else { return }
                if last {
                    model.finish()
                } else if step == 1, pending {
                    Task { await model.importAndContinue() }
                } else {
                    model.next()
                }
            } label: {
                HStack(spacing: 8) {
                    if leaving || (step == 1 && pending && model.importing) { ProgressView().tint(Color.onBrand) }
                    Text(label).contentTransition(.opacity)
                }
                .animation(Motion.ease(200), value: label)
            }
            .buttonStyle(SetupNextStyle(quiet: later))
            .disabled(!later && step == 1 && model.importing)
            .accessibilityIdentifier(later ? "setup.later" : "setup.next")
        }
        .frame(minHeight: 52)
        .animation(still ? nil : Motion.out(260), value: model.canGoBack)
    }
}

private struct SetupNextStyle: ButtonStyle {
    let quiet: Bool
    @Environment(\.isEnabled) private var enabled
    @Environment(\.accessibilityReduceMotion) private var still

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(quiet ? .medium : .semibold))
            .multilineTextAlignment(.center)
            .foregroundStyle(!enabled ? Color.faint : quiet ? Color.ink : Color.onBrand)
            .frame(maxWidth: .infinity, minHeight: quiet ? 48 : 52)
            .padding(.horizontal, quiet ? 18 : 16)
            .background(quiet ? Color.surface : enabled ? Color.brand : Color.surface2, in: Capsule())
            .overlay(Capsule().strokeBorder(!quiet ? Color.clear : enabled ? Color.lineStrong : Color.line, lineWidth: 1))
            .opacity(configuration.isPressed ? 0.8 : 1)
            .scaleEffect(configuration.isPressed && !still ? 0.97 : 1)
            .contentShape(Capsule())
            .animation(Motion.ease(200), value: quiet)
            .animation(Motion.out(140), value: configuration.isPressed)
    }
}

struct SetupChoiceTile<Content: View>: View {
    let selected: Bool
    var id: String?
    let action: () -> Void
    @ViewBuilder var content: Content
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
        let turns = still ? Motion.calm : Motion.ease(180)
        Button(action: action) {
            VStack(alignment: .leading, spacing: 3) { content }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .padding(.trailing, selected ? 22 : 0)
                .padding(.horizontal, 13)
                .padding(.vertical, 11)
                .frame(minHeight: 64)
                .background { shape.fill(selected ? Color.brandSoft : Color.surface).animation(turns, value: selected) }
                .overlay {
                    shape.strokeBorder(selected ? Color.brand : Color.line, lineWidth: selected ? 2 : 1).animation(turns, value: selected)
                }
                .overlay(alignment: .topTrailing) {
                    ZStack {
                        if selected {
                            Image(systemName: "checkmark.circle.fill")
                                .font(.system(size: 20))
                                .foregroundStyle(.white, Color.brand)
                                .padding(10)
                                .transition(Drift(grows: 0.7))
                        }
                    }
                    .animation(still ? Motion.calm : Motion.out(220), value: selected)
                }
                .contentShape(shape)
        }
        .buttonStyle(PressShrinks())
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier(id ?? "")
    }
}

struct SetupTilesSkeleton: View {
    var body: some View {
        SetupTwoColumns(items: Array(0..<6)) { i in
            VStack(alignment: .leading, spacing: 3) {
                SkeletonLine(font: .subheadline.weight(.semibold), fraction: SkeletonWidths.name(i))
                SkeletonLine(font: .footnote, fraction: SkeletonWidths.sub(i))
            }
            .frame(maxWidth: .infinity, alignment: .topLeading)
            .padding(.horizontal, 13)
            .padding(.vertical, 11)
            .frame(minHeight: 64)
            .background(Color.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Color.line))
        }
        .skeletonSpoken()
    }
}

struct SetupTwoColumns<Item: Hashable, Cell: View>: View {
    let items: [Item]
    var gap: CGFloat = 8
    @ViewBuilder let cell: (Item) -> Cell

    var body: some View {
        Grid(horizontalSpacing: gap, verticalSpacing: gap) {
            ForEach(Array(stride(from: 0, to: items.count, by: 2)), id: \.self) { i in
                GridRow {
                    cell(items[i]).frame(maxHeight: .infinity)
                    if i + 1 < items.count {
                        cell(items[i + 1]).frame(maxHeight: .infinity)
                    } else {
                        Color.clear.gridCellUnsizedAxes([.horizontal, .vertical])
                    }
                }
            }
        }
    }
}

private struct SetupScrollKey: EnvironmentKey { static var defaultValue: ScrollViewProxy? { nil } }

extension EnvironmentValues {
    var setupScroll: ScrollViewProxy? {
        get { self[SetupScrollKey.self] }
        set { self[SetupScrollKey.self] = newValue }
    }
}
