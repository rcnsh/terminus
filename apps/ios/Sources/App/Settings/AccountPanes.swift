import CoreImage.CIFilterBuiltins
import SwiftUI
import UniformTypeIdentifiers

struct SettingsDevicesPane: View {
    let model: SettingsModel
    @Environment(AppModel.self) private var app
    @State private var removing: Device?

    var body: some View {
        devices
        SettingsWatchGroup()
            .onChange(of: WatchLink.shared.watch) { _, _ in Task { await model.loadDevices() } }
    }

    @ViewBuilder private var devices: some View {
        list
            .alert(
                removing.map { L("Remove %@?", $0.name ?? settingsPlatformName($0) ?? L("this device")) } ?? "",
                isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), presenting: removing
            ) { d in
                Button(L("Remove"), role: .destructive) { model.removeDevice(d) }
                Button(L("Cancel"), role: .cancel) {}
            } message: { d in
                Text(
                    model.devices?.contains { $0.phone == d.id } == true
                        ? L("It and its Apple Watch will stop showing your timetable.") : L("It will stop showing your timetable."))
            }
        VStack(spacing: 10) {
            Button(L("Add a device")) { model.newPairCode() }
                .buttonStyle(SettingsInkButtonStyle(full: true))
                .disabled(model.busy)
                .accessibilityIdentifier("settings.addDevice")
                .sheet(isPresented: Binding(get: { model.pairCode != nil }, set: { if !$0 { model.closePairCode() } })) {
                    if let code = model.pairCode { SettingsPairCodeSheet(code: code) { model.closePairCode() }.centredSheet() }
                }
            Button(L("Pair with a code")) { model.path.append(.pair) }
                .buttonStyle(SecondaryButtonStyle(full: true))
                .accessibilityIdentifier("settings.pair")
        }
    }

    @ViewBuilder private var list: some View {
        if let devices = model.devices.map(settingsInOrder) {
            if !devices.isEmpty {
                SettingsGroup(title: L("Your devices")) {
                    ForEach(Array(devices.enumerated()), id: \.element.id) { i, d in
                        if i > 0 { GroupDivider() }
                        row(d)
                    }
                }
            }
        } else {
            SettingsGroup(title: L("Your devices")) {
                ForEach(0..<2, id: \.self) { i in
                    if i > 0 { GroupDivider() }
                    HStack(spacing: 12) {
                        SkeletonBar(width: 24, height: 20).frame(width: 28)
                        VStack(alignment: .leading, spacing: 2) {
                            SkeletonLine(font: .body.weight(.medium), fraction: SkeletonWidths.name(i) * 0.7)
                            SkeletonLine(font: .footnote, fraction: SkeletonWidths.sub(i))
                        }
                    }
                    .padding(.leading, 16)
                    .padding(.trailing, 8)
                    .padding(.vertical, 8)
                    .frame(minHeight: 52)
                }
            }
            .shimmering()
            .skeletonSpoken()
        }
    }

    private func row(_ d: Device) -> some View {
        let name = d.name ?? settingsPlatformName(d) ?? L("A device")
        return HStack(spacing: 12) {
            Image(systemName: icon(d))
                .font(.title3)
                .foregroundStyle(Color.muted)
                .frame(width: 28)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                SettingsDeviceName(name: name, tag: d.current == true ? (onIPad ? L("This iPad") : L("This phone")) : nil)
                SettingsHint([settingsPlatformName(d), used(d)].compactMap { $0 }.joined(separator: " · "))
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if d.current != true { QuietRemove(says: L("Remove %@", name)) { removing = d } }
        }
        .padding(.leading, d.watch == true ? 44 : 16)
        .padding(.trailing, 8)
        .padding(.vertical, 8)
        .accessibilityElement(children: .contain)
    }

    private func used(_ d: Device) -> String? {
        guard let ms = d.lastSeen else { return nil }
        let at = Date(timeIntervalSince1970: ms / 1000)
        if -at.timeIntervalSinceNow < 60 { return L("used %@", L("just now")) }
        return L("used %@", at.formatted(.relative(presentation: .named).locale(Lang.locale)))
    }

    private func icon(_ d: Device) -> String {
        if d.watch == true { return "applewatch" }
        return switch d.platform {
        case "mac": "laptopcomputer"
        case "web": "globe"
        default: isIPad(d) ? "ipad" : "iphone"
        }
    }
}

struct SettingsDeviceName: View {
    let name: String
    let tag: String?

    var body: some View {
        let title = Text(name).fontWeight(.medium).foregroundStyle(Color.ink)
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 6) {
                title.lineLimit(1)
                badge
            }
            VStack(alignment: .leading, spacing: 2) {
                title.fixedSize(horizontal: false, vertical: true)
                badge
            }
        }
    }

    @ViewBuilder private var badge: some View {
        if let tag {
            Text(tag)
                .font(.caption2.weight(.semibold))
                .foregroundStyle(Color.muted)
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(Color.surface2, in: RoundedRectangle(cornerRadius: 6))
        }
    }
}

struct SettingsWatchGroup: View {
    @Environment(AppModel.self) private var app
    private var link: WatchLink { WatchLink.shared }

    var body: some View {
        if link.paired {
            SettingsGroup(
                title: L("Apple Watch"),
                hint: !link.installed
                    ? L("Install terminus on your watch first, from the Watch app on this phone.")
                    : link.result ?? L("Shows your timetable on your Apple Watch, even without your phone nearby.")
            ) {
                Button {
                    if let t = app.token { link.setUp(token: t) }
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "applewatch")
                            .font(.title3)
                            .foregroundStyle(Color.muted)
                            .frame(width: 28)
                            .accessibilityHidden(true)
                        Text(L("Set up your watch")).fontWeight(.medium).foregroundStyle(link.installed ? Color.ink : Color.faint)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if link.sending { ProgressView() }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                    .frame(minHeight: 52)
                    .contentShape(Rectangle())
                }
                .buttonStyle(SettingsRowPressStyle())
                .disabled(link.sending || !link.installed || app.token == nil)
                .accessibilityIdentifier("settings.setUpWatch")
            }
            .onDisappear { link.closed() }
        }
    }
}

struct SettingsPairCodeSheet: View {
    let code: String
    let onDone: () -> Void

    private var link: String { "\(Api.linkBase)/pair?code=\(code)" }
    private var spaced: String { "\(code.prefix(3)) \(code.dropFirst(3))" }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    Text(L("On the new device, open terminus and enter:")).foregroundStyle(Color.ink).multilineTextAlignment(.center)
                    Text(verbatim: spaced)
                        .font(.system(size: 38, weight: .bold, design: .monospaced))
                        .tracking(4)
                        .foregroundStyle(Color.ink)
                        .textSelection(.enabled)
                        .accessibilityLabel(code.map(String.init).joined(separator: " "))
                        .accessibilityIdentifier("settings.pairCode")
                    Text(L("Or scan this with another phone's camera:")).foregroundStyle(Color.ink).multilineTextAlignment(.center).padding(
                        .top, 6)
                    if let qr = pairingQR(link) {
                        Image(uiImage: qr)
                            .interpolation(.none)
                            .resizable()
                            .frame(width: 210, height: 210)
                            .padding(12)
                            .background(Color.white, in: RoundedRectangle(cornerRadius: 16))
                            .accessibilityLabel(L("QR code for pairing code %@", code))
                    }
                    SettingsHint(L("Works once, for 10 minutes."))
                    ShareLink(item: URL(string: link)!, message: Text(L("Pair terminus with this link, or enter code %@: %@", code, link)))
                    {
                        Label(L("Send the pairing code"), systemImage: "square.and.arrow.up")
                    }
                    .buttonStyle(SecondaryButtonStyle(full: false))
                    .padding(.top, 4)
                }
                .padding(24)
                .frame(maxWidth: .infinity)
            }
            .background(Color.page)
            .navigationTitle(L("Add a device"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(L("Done"), action: onDone).accessibilityIdentifier("settings.pairDone")
                }
            }
        }
        .presentationDetents([.large])
    }
}

func pairingQR(_ text: String) -> UIImage? {
    let f = CIFilter.qrCodeGenerator()
    f.message = Data(text.utf8)
    f.correctionLevel = "M"
    guard let out = f.outputImage else { return nil }
    let padded = out.transformed(by: CGAffineTransform(translationX: 3, y: 3))
        .composited(over: CIImage(color: .white).cropped(to: out.extent.insetBy(dx: -3, dy: -3).offsetBy(dx: 3, dy: 3)))
    let ctx = CIContext()
    guard
        let cg = ctx.createCGImage(
            padded.transformed(by: CGAffineTransform(scaleX: 8, y: 8)), from: padded.extent.applying(CGAffineTransform(scaleX: 8, y: 8)))
    else { return nil }
    return UIImage(cgImage: cg)
}

struct SettingsAccountPane: View {
    let model: SettingsModel
    @Environment(AppModel.self) private var app
    @State private var exporting = false
    @State private var export: SettingsExportDocument?
    @AppStorage(CrashReporter.key) private var sendCrashReports = true

    var body: some View {
        SettingsGroup {
            SettingLink(title: exporting ? L("Preparing your data…") : L("Download my data"), id: "settings.export") {
                guard !exporting else { return }
                exporting = true
                Task {
                    if let data = await model.export() { export = SettingsExportDocument(data: data) }
                    exporting = false
                }
            }
            GroupDivider()
            SettingSwitch(
                label: L("Send crash and performance reports"), sub: L("Excludes your identity and location."), isOn: $sendCrashReports,
                id: "settings.crashReports")
        }
        SettingsGroup {
            if app.sharesTimetable {
                SettingLink(title: onIPad ? L("Unpair this iPad") : L("Unpair this phone"), color: .bad, id: "settings.unpair") {
                    model.askToLeave(deleting: false)
                }
                GroupDivider()
            }
            SettingLink(title: L("Delete my data"), color: .bad, id: "settings.delete") { model.askToLeave(deleting: true) }
        }
        .disabled(model.busy)
        .alert(
            model.leaving.map(Self.title) ?? "",
            isPresented: Binding(get: { model.leaving != nil }, set: { if !$0 { model.leaving = nil } }), presenting: model.leaving
        ) { way in
            if way == .unpair {
                Button(L("Unpair"), role: .destructive) { model.unpair() }
            } else {
                Button(L("Delete"), role: .destructive) { model.deleteAccount() }
            }
            Button(L("Cancel"), role: .cancel) {}
        } message: { way in
            Text(Self.message(way))
        }
        .fileExporter(
            isPresented: Binding(get: { export != nil }, set: { if !$0 { export = nil } }), document: export, contentType: .json,
            defaultFilename: "terminus-export.json"
        ) { result in
            if case .success = result { model.say(L("Your data was saved.")) }
            export = nil
        }
    }

    static func title(_ way: SettingsModel.Leaving) -> String {
        switch way {
        case .unpair: onIPad ? L("Unpair this iPad?") : L("Unpair this phone?")
        case .delete: L("Delete my data?")
        }
    }

    static func message(_ way: SettingsModel.Leaving) -> String {
        switch way {
        case .unpair: L("Your timetable stays on your other devices. Pair again with a code from one of them.")
        case .delete(others: true):
            L(
                "This deletes your timetable, favourites and settings on all your devices. Any API keys will stop working. This cannot be undone."
            )
        case .delete:
            L("This deletes your timetable, favourites and settings. Any API keys will stop working. This cannot be undone.")
        }
    }
}

struct SettingsExportDocument: FileDocument {
    static let readableContentTypes: [UTType] = [.json]
    let data: Data
    init(data: Data) { self.data = data }
    init(configuration: ReadConfiguration) throws { data = configuration.file.regularFileContents ?? Data() }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: data) }
}

struct SettingsFeedbackPane: View {
    let model: SettingsModel
    @Environment(AppModel.self) private var app
    @State private var note = ""
    @State private var contact = ""
    @State private var sending = false
    @State private var result: String?
    @State private var sent = false
    @State private var left = ""
    @FocusState private var focused: Bool
    @FocusState private var contactFocused: Bool

    static let limit = 1000
    static let near = 900
    static func length(_ s: String) -> Int { s.utf16.count }
    static func clipped(_ s: String) -> String { clippedUTF16(s, limit) }

    static func send(_ note: Binding<String>, contact: String = "", with model: SettingsModel) async -> String? {
        let sent = note.wrappedValue
        let failure = await model.sendFeedback(sent, contact: contact)
        if failure == nil { note.wrappedValue = left(note.wrappedValue, after: sent) }
        return failure
    }

    static func left(_ note: String, after sent: String) -> String {
        guard note.hasPrefix(sent) else { return note }
        return String(note.dropFirst(sent.count).drop(while: \.isWhitespace))
    }

    var body: some View {
        let n = Self.length(note)
        let canSend = !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !sending
        return VStack(alignment: .leading, spacing: 14) {
            VStack(spacing: 0) {
                ZStack(alignment: .topLeading) {
                    if note.isEmpty {
                        Text(L("Ideas or problems"))
                            .foregroundStyle(Color.faint)
                            .padding(.horizontal, 16)
                            .padding(.vertical, 12)
                            .allowsHitTesting(false)
                            .accessibilityHidden(true)
                    }
                    TextEditor(text: $note)
                        .focused($focused)
                        .scrollContentBackground(.hidden)
                        .padding(.horizontal, 11)
                        .padding(.vertical, 4)
                        .frame(minHeight: 160)
                        .onChange(of: note) { _, v in
                            if Self.length(v) > Self.limit { note = Self.clipped(v) }
                            if v != left { sent = false }
                        }
                        .accessibilityLabel(L("Ideas or problems"))
                        .accessibilityIdentifier("settings.feedbackNote")
                }
                GroupDivider(inset: 0)
                ContactField(contact: $contact, inset: EdgeInsets(top: 13, leading: 16, bottom: 13, trailing: 16), focused: $contactFocused)
                GroupDivider(inset: 0)
                HStack {
                    Text(verbatim: "\(n) / \(Self.limit)")
                        .font(.footnote.monospacedDigit())
                        .foregroundStyle(n >= Self.near ? Color.warn : Color.muted)
                        .accessibilityLabel(L("%@ of %@ characters", "\(n)", "\(Self.limit)"))
                    Spacer()
                    Button(sending ? L("Sending…") : L("Send")) {
                        sending = true
                        result = nil
                        (focused, contactFocused) = (false, false)
                        Task {
                            result = await Self.send($note, contact: contact, with: model)
                            sent = result == nil
                            if sent { left = note }
                            sending = false
                        }
                    }
                    .buttonStyle(SettingsInkButtonStyle())
                    .disabled(!canSend)
                    .accessibilityIdentifier("settings.feedbackSend")
                }
                .padding(.leading, 16)
                .padding(.trailing, 10)
                .padding(.vertical, 8)
            }
            .background(Color.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Color.line))
            if sent {
                SettingsHint(L("Thanks. Your feedback was sent.")).padding(.horizontal, 4).announced(L("Thanks. Your feedback was sent."))
            }
            if let result { SettingsHint(result, color: .bad).padding(.horizontal, 4).announced(result) }
        }
    }
}
