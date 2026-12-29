import SwiftUI

struct Welcome: View {
    let model: AppModel

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 12) {
                IconTile(system: "bus.fill")
                Wordmark()
            }
            .card()

            if let r = model.signedOutReason {
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.orange).accessibilityHidden(true)
                    Text(r).font(.callout).fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .card(padding: 10)
                .announced(r)
            }

            if model.pairPage { PairCard(model: model) } else { start }
        }
    }

    private var start: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button {
                model.startSetup()
            } label: {
                Text(L("Start")).frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            Button {
                model.openPairing()
            } label: {
                Text(L("Pair with a code")).frame(maxWidth: .infinity)
            }
            if let e = model.startError { Failure(e) }
        }
        .controlSize(.large)
        .card()
    }
}

private struct Failure: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(text).font(.callout).foregroundStyle(Color.bad).fixedSize(horizontal: false, vertical: true).announced(text)
    }
}

func pairWarning(from name: String) -> String {
    L(
        "This code is from %@. Only continue if you made it yourself. With someone else's code, they would get your trips and location.",
        name)
}

struct PairCard: View {
    let model: AppModel
    @State private var code: String

    init(model: AppModel, code: String = "") {
        self.model = model
        _code = State(initialValue: code)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if model.alreadyPaired {
                Text(L("Already paired")).font(.headline).announced(L("Already paired"))
                HStack {
                    Spacer()
                    Button(L("OK")) { model.closePairing() }.keyboardShortcut(.defaultAction)
                }
            } else if let q = model.pairQuestion {
                question(q)
            } else {
                entry
            }
        }
        .card()
    }

    @ViewBuilder private func question(_ q: AppModel.PairQuestion) -> some View {
        let warning = pairWarning(from: q.name)
        let replaces = model.paired ? L("Pairing replaces the timetable on this Mac.") : nil
        Text(L("Pair this Mac?")).font(.headline).accessibilityAddTraits(.isHeader)
        Text(warning).fixedSize(horizontal: false, vertical: true)
            .announced([L("Pair this Mac?"), warning, replaces].compactMap { $0 }.joined(separator: " "))
        if let replaces { Text(replaces).fontWeight(.semibold).fixedSize(horizontal: false, vertical: true) }
        HStack {
            Spacer()
            Button(L("Cancel")) { model.pairQuestion = nil }.keyboardShortcut(.cancelAction)
            Button(model.paired ? L("Replace and pair") : L("Pair"), role: model.paired ? .destructive : nil) { model.pair(q.code) }
        }
        .padding(.top, 2)
    }

    @ViewBuilder private var entry: some View {
        SectionLabel(text: L("Pair this Mac"))
        Text(L("Type the code from a device that already has your timetable."))
            .font(.callout)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
        CodeField(code: $code, label: L("Pairing code"), onEdit: { model.codeEdited() }) { model.checkCode($0) }
            .padding(.vertical, 4)
            .disabled(model.pairing)
        Button {
            model.checkCode(code)
        } label: {
            Text(model.pairing ? L("Pairing…") : L("Pair")).frame(maxWidth: .infinity)
        }
        .buttonStyle(.borderedProminent)
        .controlSize(.large)
        .disabled(code.count != CodeField.length || model.pairBusy)
        if let e = model.pairError { Failure(e) }
        VStack(alignment: .leading, spacing: 6) {
            place(L("On a phone"), L("Settings, Devices, then Add a device"))
            place(L("On the web"), L("%@/account, then Add a device", Api.siteHost))
        }
        .padding(.vertical, 2)
        Button(L("Back")) { model.closePairing() }
            .buttonStyle(.link)
            .font(.callout)
            .disabled(model.pairing)
    }

    private func place(_ title: String, _ how: String) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(title).font(.caption.weight(.semibold))
            Hint(how)
        }
        .accessibilityElement(children: .combine)
    }
}

func codeEdit(old: String, new: String) -> String {
    let up = new.uppercased()
    let isCode = { (c: Character) in ("0"..."9").contains(c) || ("A"..."Z").contains(c) }
    let chars = String(up.filter(isCode))
    if chars.count - old.count <= 1 { return String(chars.prefix(CodeField.length)) }
    let words = up.split(whereSeparator: { !isCode($0) })
    if let w = words.last(where: { $0.count == CodeField.length && $0.allSatisfy(CodeField.alphabet.contains) }) { return String(w) }
    return String(chars.suffix(CodeField.length))
}

struct CodeField: View {
    nonisolated static let length = 6
    nonisolated static let alphabet = Set("23456789ABCDEFGHJKMNPQRSTVWXYZ")

    @Binding var code: String
    let label: String
    var onEdit: () -> Void = {}
    let onComplete: (String) -> Void
    @FocusState private var focused: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var sent: String?

    var body: some View {
        ZStack {
            TextField("", text: $code)
                .textFieldStyle(.plain)
                .focused($focused)
                .focusEffectDisabled()
                .opacity(0.02)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .accessibilityLabel(label)
                .onChange(of: code) { old, v in
                    let clean = codeEdit(old: old, new: v)
                    if clean != v {
                        code = clean
                        return
                    }
                    onEdit()
                    if clean.count < Self.length {
                        sent = nil
                    } else if sent != clean {
                        sent = clean
                        onComplete(clean)
                    }
                }
                .onSubmit {
                    if code.count == Self.length {
                        sent = code
                        onComplete(code)
                    }
                }
            HStack(spacing: 6) {
                ForEach(0..<Self.length, id: \.self) { i in
                    box(i)
                    if i == Self.length / 2 - 1 { Spacer().frame(width: 6) }
                }
            }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
        .fixedSize()
        .contentShape(Rectangle())
        .simultaneousGesture(TapGesture().onEnded { focused = true })
        .onAppear { focused = true }
    }

    private func box(_ i: Int) -> some View {
        let chars = Array(code)
        let current = focused && i == min(chars.count, Self.length - 1)
        return Text(i < chars.count ? String(chars[i]) : " ")
            .font(.system(size: 22, weight: .semibold, design: .monospaced))
            .frame(width: 34, height: 42)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(.primary.opacity(0.06)))
            .overlay(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .strokeBorder(current ? Color.brand : .primary.opacity(0.12), lineWidth: current ? 2 : 1)
            )
            .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: current)
    }
}
