import SwiftUI

struct SignInView: View {
    @State var model: SignInModel
    var done: @MainActor () -> Void
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        let moves = SignInStepMoves(model: model, still: still)
        let (busy, message) = (model.busy, model.message)
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                SkyBand {
                    Text(model.title)
                        .contentTransition(.opacity)
                        .animation(Motion.ease(200), value: model.title)
                        .font(.largeTitle.bold())
                        .accessibilityAddTraits(.isHeader)
                        .column(gutter: 20)
                        .padding(.top, 8)
                }
                ZStack(alignment: .top) {
                    switch model.step {
                    case .email:
                        VStack(alignment: .leading, spacing: 22) { EmailStep(model: model, busy: busy, message: message, done: done) }
                            .transition(moves)
                    case .waiting(let email, let match):
                        VStack(alignment: .leading, spacing: 22) {
                            WaitingStep(model: model, email: email, match: match, busy: busy, message: message, done: done)
                        }
                        .transition(moves)
                    case .choose(let email):
                        VStack(alignment: .leading, spacing: 22) {
                            ChooseStep(model: model, email: email, busy: busy, message: message, done: done)
                        }
                        .transition(moves)
                    }
                }
                .column()
                .padding(.top, 20)
                .padding(.bottom, 32)
                .animation(Motion.out(170), value: model.step)
                .animation(still ? nil : Motion.out(200), value: model.message)
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Color.page.ignoresSafeArea())
        .navigationBarTitleDisplayMode(.inline)
        .skyStatusBar()
        .onDisappear { model.cancel() }
        .onChange(of: scenePhase) { _, phase in if phase == .active { model.resume(signedIn: done) } }
    }
}

private struct SignInStepMoves: Transition {
    let model: SignInModel
    let still: Bool

    func body(content: Content, phase: TransitionPhase) -> some View {
        let d: CGFloat = model.forward ? 1 : -1
        let gone = phase == .didDisappear
        content
            .modifier(Away(on: !phase.isIdentity, by: CGSize(width: gone ? -48 * d : 72 * d, height: 0)))
            .animation(still ? Motion.calm : gone ? Motion.out(170) : Motion.out(400, after: 50), value: phase)
            .allowsHitTesting(!gone)
    }
}

struct SignInSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var model = SignInModel(adding: true)

    var body: some View {
        NavigationStack {
            SignInView(model: model) { dismiss() }
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(L("Cancel")) { dismiss() }
                    }
                }
        }
    }
}

private struct SignInGroup<Content: View>: View {
    let title: String
    var footer: String?
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionLabel(title).padding(.horizontal, 4)
            VStack(alignment: .leading, spacing: 0) { content }
                .cardStyle(padding: 14)
            if let footer {
                Text(footer)
                    .font(.footnote)
                    .foregroundStyle(Color.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 4)
            }
        }
    }
}

private struct SignInAction: View {
    let text: String
    let enabled: Bool
    let message: String?
    let action: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button(text, action: action)
                .buttonStyle(.primary)
                .disabled(!enabled)
                .accessibilityIdentifier("signIn.action")
            if let message { SignInError(message: message) }
        }
        .announced(message)
    }
}

private struct SignInError: View {
    let message: String
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        Text(message)
            .font(.subheadline)
            .foregroundStyle(Color.bad)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 4)
            .accessibilityIdentifier("signIn.message")
            .transition(Drift(y: -4).animation(still ? Motion.calm : Motion.out(200)))
    }
}

private struct EmailStep: View {
    let model: SignInModel
    let busy: Bool
    let message: String?
    let done: @MainActor () -> Void
    @State private var email = ""
    @FocusState private var focused: Bool

    var body: some View {
        let ok = SignInCode.looksLikeEmail(email)
        SignInGroup(
            title: L("Your email"),
            footer: model.adding
                ? L("Back up your settings and use other devices.")
                : L("Use the email you set up terminus with. We'll email you a code to type here.")
        ) {
            TextField(L("Email"), text: $email, prompt: Text(L("you@u.nus.edu")))
                .font(.body)
                .keyboardType(.emailAddress)
                .textContentType(.emailAddress)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.send)
                .focused($focused)
                .frame(minHeight: 30)
                .onSubmit { if ok { model.send(email, signedIn: done) } }
                .onChange(of: email) { if model.message != nil { model.message = nil } }
                .accessibilityIdentifier("signIn.email")
        }
        SignInAction(text: busy ? L("Sending…") : L("Email me a code"), enabled: ok && !busy, message: message) {
            model.send(email, signedIn: done)
        }
        .onAppear { focused = true }
    }
}

private struct WaitingStep: View {
    let model: SignInModel
    let email: String
    let match: Int
    let busy: Bool
    let message: String?
    let done: @MainActor () -> Void
    @State private var code = ""

    var body: some View {
        SignInGroup(
            title: L("Code from the email"),
            footer: L("Sent to %@. Not there after a minute? Check your spam folder. The code works for 15 minutes.", email)
        ) {
            SignInCodeBoxes(code: $code, label: L("Code from the email")) {
                if code.count == SignInCode.length { model.enter(code, signedIn: done) }
            }
            .onChange(of: code) { old, new in
                if model.message != nil { model.message = nil }
                if new.count == SignInCode.length && old.count < SignInCode.length { model.enter(new, signedIn: done) }
            }
        }
        SignInAction(
            text: busy ? L("Checking…") : L("Sign in"), enabled: code.count == SignInCode.length && !busy,
            message: message
        ) {
            model.enter(code, signedIn: done)
        }
        SignInGroup(title: L("Reading it on another device?")) {
            HStack(spacing: 14) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(L("Open the link in the email, then choose"))
                        .font(.body)
                        .foregroundStyle(Color.ink)
                    Text((onIPad ? L("This iPad signs in by itself once you do.") : L("This phone signs in by itself once you do.")))
                        .font(.footnote)
                        .foregroundStyle(Color.muted)
                }
                .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                Text(verbatim: "\(match)")
                    .font(.system(size: 30, weight: .bold, design: .rounded))
                    .monospacedDigit()
                    .foregroundStyle(Color.brand)
                    .frame(minWidth: 64, minHeight: 56)
                    .padding(.horizontal, 8)
                    .background(Color.surface2, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .accessibilityLabel(L("The number to choose: %@", "\(match)"))
                    .accessibilityIdentifier("signIn.match")
            }
            .accessibilityElement(children: .combine)
        }
        Button(L("Use a different email")) { model.differentEmail() }
            .font(.subheadline.weight(.medium))
            .foregroundStyle(Color.muted)
            .frame(maxWidth: .infinity, minHeight: 44)
    }
}

private struct ChooseStep: View {
    let model: SignInModel
    let email: String
    let busy: Bool
    let message: String?
    let done: @MainActor () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(L("Which timetable and settings do you want to keep?"))
                .font(.title2.weight(.semibold))
                .foregroundStyle(Color.ink)
            SettingsHint(L("You're signing in as %@.", email))
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, 4)
        VStack(alignment: .leading, spacing: 10) {
            SetupChoice(
                title: L("Keep my account's"),
                hint: onIPad ? L("Replaces what's on this iPad") : L("Replaces what's on this phone"),
                filled: true, id: "signIn.keepAccount"
            ) {
                model.choose(keepPhone: false, signedIn: done)
            }
            SetupChoice(
                title: onIPad ? L("Keep this iPad's") : L("Keep this phone's"),
                hint: L("Replaces your account's on all your devices"),
                filled: false, id: "signIn.keepPhone"
            ) {
                model.choose(keepPhone: true, signedIn: done)
            }
            if let message { SignInError(message: message) }
        }
        .announced(message)
        .disabled(busy)
        .opacity(busy ? 0.5 : 1)
    }
}

private struct SetupChoice: View {
    let title: String
    let hint: String
    let filled: Bool
    let id: String
    let action: () -> Void

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 18, style: .continuous)
        Button(action: action) {
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.headline)
                Text(hint).font(.footnote).opacity(0.8)
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
            .foregroundStyle(filled ? Color.onBrand : Color.ink)
            .background(filled ? Color.brand : Color.surface, in: shape)
            .overlay(shape.strokeBorder(filled ? Color.clear : Color.lineStrong))
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(id)
    }
}

struct SignInCodeBoxes: View {
    @Binding var code: String
    let label: String
    var submit: () -> Void = {}
    @FocusState private var focused: Bool

    var body: some View {
        ZStack {
            TextField("", text: Binding(get: { code }, set: { code = SignInCode.edit(old: code, new: $0, alphabet: SignInCode.digits) }))
                .keyboardType(.numberPad)
                .textContentType(.oneTimeCode)
                .autocorrectionDisabled()
                .submitLabel(.go)
                .onSubmit(submit)
                .focused($focused)
                .foregroundStyle(.clear)
                .tint(.clear)
                .accessibilityLabel(label)
                .accessibilityValue(code.map(String.init).joined(separator: " "))
                .accessibilityIdentifier("signIn.code")
            HStack(spacing: 8) {
                ForEach(0..<SignInCode.length, id: \.self) { i in
                    let chars = Array(code)
                    let next = focused && i == min(chars.count, SignInCode.length - 1)
                    Text(i < chars.count ? String(chars[i]) : "")
                        .font(.system(size: 24, weight: .semibold, design: .monospaced))
                        .foregroundStyle(Color.ink)
                        .frame(maxWidth: .infinity, minHeight: 54)
                        .background(Color.page, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(
                                next ? Color.ink : Color.line, lineWidth: next ? 2 : 1.5))
                }
            }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
        .contentShape(Rectangle())
        .onTapGesture { focused = true }
        .onAppear { focused = true }
    }
}
