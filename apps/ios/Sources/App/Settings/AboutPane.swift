import SwiftUI

struct SettingsAboutPane: View {
    let model: SettingsModel
    @State private var developer = Servers.menuShown
    @State private var taps = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 12) {
                TerminusMark().frame(width: 44, height: 44)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: Api.isBeta ? "terminus beta" : "terminus").font(.headline.weight(.bold)).foregroundStyle(Color.ink)
                    Text(L("Version %@", Api.version))
                        .font(.footnote)
                        .foregroundStyle(Color.muted)
                        .contentShape(Rectangle())
                        .onTapGesture(perform: tapVersion)
                        .accessibilityAddTraits(.isStaticText)
                        .accessibilityIdentifier("settings.version")
                }
            }
            Text(L("terminus tells you which NUS shuttle bus to catch, from which stop, and when to leave, from your NUSMods timetable."))
                .foregroundStyle(Color.ink)
                .fixedSize(horizontal: false, vertical: true)
            SettingsHint(
                L(
                    "terminus is an independent student project, not affiliated with NUS. Bus times come from NUS's shuttle feed, and LTA DataMall's for public buses. Walking routes and the map use data from OpenStreetMap contributors."
                ))
        }
        .padding(.horizontal, 4)
        SettingsGroup(title: L("More")) {
            ForEach(Array(links.enumerated()), id: \.offset) { i, link in
                if i > 0 { GroupDivider() }
                SettingLink(title: link.0, away: true) { openInSafari(link.1) }
            }
            GroupDivider()
            SettingLink(title: L("Contact"), sub: Api.support, away: true, opens: L("Opens your email app"), id: "settings.contact") {
                writeToSupport()
            }
            GroupDivider()
            SettingLink(title: L("Data sources"), id: "settings.sources") {
                model.path.append(.sources)
            }
            GroupDivider()
            SettingLink(title: L("Licences"), id: "settings.licences") {
                model.path.append(.licences)
            }
        }
        if developer {
            if Servers.choices.count > 1 { ServerGroup() }
            DiagnosticsGroup(model: model)
            RequestsGroup()
        }
    }

    private var links: [(String, String)] {
        let base = Api.linkBase
        return [
            (L("Get the apps"), base),
            (L("Status"), "\(base)/status"),
            (L("Privacy"), "\(base)/privacy"),
            (L("Source code"), "https://github.com/rcnsh/terminus"),
        ]
    }

    private func writeToSupport() {
        guard let url = URL(string: "mailto:\(Api.support)") else { return }
        UIApplication.shared.open(url) { opened in
            guard !opened else { return }
            UIPasteboard.general.string = Api.support
            model.say(L("Email address copied"))
        }
    }

    private func tapVersion() {
        guard !developer else { return }
        taps += 1
        if taps >= Servers.unlockTaps {
            Servers.unlockMenu()
            withAnimation { developer = true }
            model.say(L("Developer settings are on, at the bottom of About."))
        }
    }
}

private struct ServerGroup: View {
    @State private var chosen = Servers.current
    @Environment(AppModel.self) private var app

    var body: some View {
        SettingsGroup(
            title: L("Developer"),
            hint: L(
                "Which server this app talks to. Only terminus's own are here. Switching to or from the dev stub keeps each one's sign-in apart."
            )
        ) {
            ForEach(Array(Servers.choices.enumerated()), id: \.element) { i, base in
                if i > 0 { GroupDivider() }
                Button {
                    guard base != chosen else { return }
                    Servers.choose(base)
                    chosen = base
                    restart()
                } label: {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(
                                verbatim: base.replacingOccurrences(of: "https://", with: "").replacingOccurrences(of: "http://", with: "")
                            ).foregroundStyle(Color.ink)
                            if let sub = sub(base, first: i == 0) { SettingsHint(sub) }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        if base == chosen { Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(Color.brand) }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .frame(minHeight: 52)
                    .contentShape(Rectangle())
                }
                .buttonStyle(SettingsRowPressStyle())
                .accessibilityAddTraits(base == chosen ? .isSelected : [])
            }
        }
    }

    private func sub(_ base: String, first: Bool) -> String? {
        if Servers.isLocal(base) { return L("Dev stub on this Mac, from the simulator") }
        return first ? L("Default") : nil
    }

    private func restart() {
        SettingsModel.shared.reset()
        if let token = TokenStore.read() {
            app.takeUp(token, anonymous: Shared.defaults.bool(forKey: "anonymous"), email: nil)
        } else {
            app.clearLocal()
        }
    }
}

private struct DiagnosticsGroup: View {
    let model: SettingsModel
    @Environment(AppModel.self) private var app
    @State private var facts: Diagnostics.Facts?

    var body: some View {
        SettingsGroup(title: L("Diagnostics"), hint: L("Diagnostics exclude your account and location.")) {
            if let f = facts {
                TimelineView(.periodic(from: .now, by: 1)) { tick in
                    VStack(alignment: .leading, spacing: 0) {
                        DiagnosticRow(label: L("Server"), value: URL(string: f.server)?.host ?? f.server)
                        GroupDivider()
                        DiagnosticRow(label: (onIPad ? L("iPad's clock") : L("Phone's clock")), value: clock(f.skewS))
                        GroupDivider()
                        DiagnosticRow(
                            label: L("Notifications"),
                            value: f.notifications.map { $0 ? L("Allowed") : L("Not allowed") } ?? L("Not asked yet"),
                            warn: f.notifications == false)
                        GroupDivider()
                        DiagnosticRow(
                            label: L("Background App Refresh"), value: f.backgroundRefresh ? L("Allowed") : L("Not allowed"),
                            warn: !f.backgroundRefresh)
                        GroupDivider()
                        DiagnosticRow(
                            label: L("Push"), value: f.pushToken ? L("Working") : L("Not working"),
                            sub: f.pushHeardAt.map { L("Last push %@", ago($0, now: tick.date)) } ?? L("No push yet"), warn: !f.pushToken)
                        GroupDivider()
                        DiagnosticRow(label: L("Last answer"), value: f.answerAt.map { ago($0, now: tick.date) } ?? L("Never"))
                        GroupDivider()
                        DiagnosticRow(
                            label: L("Next background refresh"),
                            value: f.nextRefresh.map { $0.formatted(date: .omitted, time: .standard) } ?? L("None"))
                    }
                }
                GroupDivider()
            }
            Button(action: copy) {
                Text(L("Copy diagnostics")).foregroundStyle(Color.brand)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                    .frame(minHeight: 52)
                    .contentShape(Rectangle())
            }
            .buttonStyle(SettingsRowPressStyle())
            .accessibilityIdentifier("settings.diagnostics.copy")
        }
        .task {
            facts = Diagnostics.facts(app, notifications: nil, nextRefresh: nil, nextReminder: nil)
            while !Task.isCancelled {
                facts = await Diagnostics.facts(app)
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    private func clock(_ skew: TimeInterval) -> String {
        let n = Int(skew.rounded(.towardZero))
        if n == 0 { return L("Right") }
        return n > 0 ? L("%@ s behind", String(n)) : L("%@ s ahead", String(-n))
    }

    private func copy() {
        Task {
            let f = await Diagnostics.facts(app)
            facts = f
            UIPasteboard.general.string = Diagnostics.report(f, requests: RequestLog.entries, now: Date())
            model.say(L("Diagnostics copied"))
        }
    }
}

private struct RequestsGroup: View {
    var body: some View {
        SettingsGroup(title: L("Recent requests")) {
            TimelineView(.periodic(from: .now, by: 1)) { _ in
                let entries = RequestLog.entries
                VStack(alignment: .leading, spacing: 0) {
                    if entries.isEmpty { DiagnosticRow(label: L("None since the app started."), value: "") }
                    ForEach(Array(entries.enumerated()), id: \.offset) { i, r in
                        if i > 0 { GroupDivider() }
                        DiagnosticRow(
                            label: "\(r.method) \(r.path)",
                            value: r.status.map(String.init) ?? ([L("No answer")] + [r.failure].compactMap { $0 }).joined(separator: " · "),
                            sub: "\(r.at.formatted(date: .omitted, time: .standard)) · \(r.tookMs) ms · \(r.host)",
                            warn: r.status.map { $0 >= 400 } ?? true)
                    }
                }
            }
        }
    }
}

private struct DiagnosticRow: View {
    let label: String
    let value: String
    var sub: String?
    var warn = false

    var body: some View {
        SettingRow(label: label, sub: sub) {
            Text(verbatim: value).font(.subheadline.monospacedDigit()).foregroundStyle(warn ? Color.bad : Color.muted)
        }
    }
}

private func ago(_ at: Date, now: Date) -> String {
    let s = max(0, Int(now.timeIntervalSince(at)))
    if s < 60 { return L("%@ s ago", String(s)) }
    if s < 3600 { return L("%@ min ago", String(s / 60)) }
    if s < 48 * 3600 { return L("%@ h ago", String(s / 3600)) }
    return L("%@ d ago", String(s / 86_400))
}

struct SettingsSourcesPane: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            SettingsGroup {
                ForEach(Array(DataSource.all.enumerated()), id: \.element.name) { i, source in
                    if i > 0 { GroupDivider() }
                    if let url = source.url {
                        SettingLink(title: source.name, sub: source.what, away: true) { openInSafari(url) }
                    } else {
                        SettingRow(label: source.name, sub: source.what) { EmptyView() }
                    }
                }
            }
            Text(DataSource.usePolicy).font(.footnote).foregroundStyle(Color.muted).tint(Color.muted)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 4)
        }
    }
}

struct SettingsLicencesPane: View {
    let model: SettingsModel
    @State private var licences = Licence.all()

    var body: some View {
        SettingsGroup {
            ForEach(Array(licences.enumerated()), id: \.element) { i, entry in
                if i > 0 { GroupDivider() }
                SettingLink(title: entry.name, sub: entry.licence) { model.path.append(.licence(entry)) }
            }
        }
    }
}

struct SettingsLicencePane: View {
    let entry: Licence
    @State private var paragraphs: [String] = []

    var body: some View {
        SettingsGroup {
            SettingLink(title: L("Website"), sub: entry.url.replacingOccurrences(of: "https://", with: ""), away: true) {
                openInSafari(entry.url)
            }
        }
        LazyVStack(alignment: .leading, spacing: 10) {
            ForEach(Array(paragraphs.enumerated()), id: \.offset) { _, paragraph in
                Text(verbatim: paragraph).font(.footnote).foregroundStyle(Color.muted).textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.horizontal, 4)
        .onAppear { paragraphs = entry.paragraphs() }
    }
}
