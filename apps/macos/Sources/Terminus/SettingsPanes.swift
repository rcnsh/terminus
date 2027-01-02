import AppKit
import SwiftUI

func clockMin(_ min: Int) -> String {
    let f = DateFormatter()
    f.locale = Lang.locale
    f.timeZone = TimeZone(identifier: "UTC")!
    f.setLocalizedDateFormatFromTemplate(usesHour12 ? "hmm" : "HHmm")
    return f.string(from: Date(timeIntervalSince1970: TimeInterval(min * 60)))
}

func dayShort(_ day: Int) -> String { weekday(day, short: true) }

func dayLong(_ day: Int) -> String { weekday(day, short: false) }

private func weekday(_ day: Int, short: Bool) -> String {
    var cal = Calendar(identifier: .gregorian)
    cal.locale = Lang.locale
    return (short ? cal.shortWeekdaySymbols : cal.weekdaySymbols)[((day % 7) + 7) % 7]
}

let dayOrder = [1, 2, 3, 4, 5, 6, 0]

struct StopMenu: View {
    let campus: Campus
    let label: String
    let selection: String
    var blank: String? = nil
    let onPick: (String) -> Void

    var body: some View {
        Picker(label, selection: Binding(get: { selection }, set: { if !$0.isEmpty { onPick($0) } })) {
            if let blank { Text(blank).tag("") }
            if !selection.isEmpty, !campus.stops.contains(where: { $0.code == selection }) { Text(selection).tag(selection) }
            ForEach(campus.stops, id: \.code) { Text($0.name).tag($0.code) }
        }
        .labelsHidden()
        .fixedSize()
        .accessibilityLabel(label)
    }
}

struct UnplacedList: View {
    let setup: SetupModel

    var body: some View {
        if !setup.unplaced.isEmpty, let campus = setup.campus {
            DisclosureGroup(unplacedCount(setup.unplaced.count)) {
                ForEach(setup.unplaced, id: \.self) { u in
                    HStack {
                        Text(
                            "\(dayShort(u.day)) \(clockMin(u.arriveByMin)) · \(u.module) @ \(u.venue)\(u.offCampus ? L(" (off campus)") : "")"
                        )
                        Spacer()
                        StopMenu(campus: campus, label: L("Stop for %@", u.module), selection: "", blank: L("Choose stop")) {
                            setup.place(u, to: $0)
                        }
                        Button(L("Skip this class")) { setup.skip(u) }.buttonStyle(.link)
                    }
                }
            }.card(padding: 10)
        }
    }
}

struct TimetablePane: View {
    let app: AppModel
    let setup: SetupModel

    var body: some View {
        if setup.profile == nil { ProfileWait(setup: setup) } else { LoadedTimetable(app: app, setup: setup) }
    }
}

private struct LoadedTimetable: View {
    let app: AppModel
    let setup: SetupModel
    @State private var link = ""
    @State private var importOpen = false
    @State private var adding = false
    @Environment(\.settingsScroll) private var scroll
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if setup.me?.needsReimport == true {
                VStack(alignment: .leading, spacing: 2) {
                    Text(L("Re-import your timetable.")).fontWeight(.semibold)
                    Text(
                        L(
                            "This link is for %@, which has ended. Copy this semester's link from NUSMods and import it below.",
                            setup.me?.term ?? "")
                    )
                    .fixedSize(horizontal: false, vertical: true)
                }
                .card(padding: 10)
            }
            if let term = setup.me?.term { Text(term).font(.headline) }
            DisclosureGroup(setup.share == nil ? L("Import from NUSMods") : L("Change NUSMods link"), isExpanded: $importOpen) {
                VStack(alignment: .leading, spacing: 6) {
                    TextField(L("NUSMods share link"), text: $link, prompt: Text(verbatim: "https://nusmods.com/timetable/sem-1/share?…"))
                        .textFieldStyle(.roundedBorder)
                        .onSubmit { Task { await setup.importer.start(link) } }
                    HStack {
                        Button(setup.importing ? L("Importing…") : L("Import")) { Task { await setup.importer.start(link) } }
                            .disabled(link.trimmingCharacters(in: .whitespaces).isEmpty || setup.importing)
                        Hint(L("In NUSMods: Timetable, then Share/Sync. Copy the link and paste it here. Re-import each semester."))
                    }
                }
                .padding(.top, 6)
            }
            .onChange(of: link) { _, l in setup.importer.linkChanged(to: l) }
            .onChange(of: importOpen) { _, open in if !open { setup.importer.cancel() } }
            .importReview(setup.importer)
            if let result = setup.importer.imported {
                Hint(result.summary)
                ForEach(result.leftOut, id: \.self) { Hint($0.said) }
            }
            UnplacedList(setup: setup)
            classes
            DisclosureGroup(L("Add class"), isExpanded: $adding) {
                AddClassForm(app: app, setup: setup) { adding = false }.padding(.top, 6)
            }
            .id(Self.addID)
            .onChange(of: adding) { _, open in
                guard open else { return }
                Task {
                    try? await Task.sleep(for: .milliseconds(200))
                    withAnimation(reduceMotion ? nil : .default) { scroll?.scrollTo(Self.addID) }
                }
            }
            if !setup.skippedClasses.isEmpty {
                DisclosureGroup(L("Skipped classes")) {
                    ForEach(setup.skippedClasses) { u in
                        HStack {
                            Text("\(dayShort(u.day)) \(clockMin(u.arriveByMin)) · \(u.module) @ \(u.venue)")
                            Spacer()
                            Button(L("Restore")) { setup.restore(u) }.buttonStyle(.link)
                        }
                    }
                }
            }
        }
        .onChange(of: setup.importing) { _, busy in
            if !busy, setup.importer.imported != nil { importOpen = setup.me?.needsReimport == true }
        }
        .onAppear {
            if link.isEmpty { link = setup.importer.link ?? setup.share ?? "" }
            importOpen = setup.importer.link != nil || (setup.classes.isEmpty && setup.share == nil) || setup.me?.needsReimport == true
        }
    }

    private static let addID = "add-class"

    @ViewBuilder private var classes: some View {
        let all = setup.classes
        let usual = setup.usual
        if all.isEmpty && usual.isEmpty {
            if setup.share == nil { Hint(L("No classes yet. Import from NUSMods or add them by hand.")) }
        } else if let campus = setup.campus {
            VStack(alignment: .leading, spacing: 10) {
                ForEach(dayOrder, id: \.self) { day in
                    let rows = all.filter { $0.trip.day == day }
                    let weekly = usual.filter { $0.day == day }
                    if !rows.isEmpty || !weekly.isEmpty {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(dayLong(day)).font(.headline).accessibilityAddTraits(.isHeader)
                            ForEach(rows) { c in
                                HStack(alignment: .firstTextBaseline) {
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text(c.trip.label + weeksText(c.trip.weeks))
                                        Text(
                                            c.trip.endMin.map { "\(clockMin(c.trip.arriveByMin))–\(clockMin($0))" }
                                                ?? clockMin(c.trip.arriveByMin)
                                        )
                                        .font(.caption).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    StopMenu(campus: campus, label: L("Stop for %@", c.trip.label), selection: c.trip.to) {
                                        setup.setClassStop(c, to: $0)
                                    }
                                    Menu {
                                        Button(L("Remove"), role: .destructive) { setup.removeClass(c) }
                                    } label: {
                                        Image(systemName: "ellipsis.circle")
                                    }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                                        .accessibilityLabel(c.trip.label)
                                }
                            }
                            ForEach(weekly, id: \.atMin) { u in
                                HStack {
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text(u.label)
                                        Text("\(clockMin(u.atMin)) · \(campus.stopName(u.to))").font(.caption).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    Button(L("Remove")) { setup.removeUsual(place: u.place, day: u.day, atMin: u.atMin) }
                                        .buttonStyle(.link)
                                        .accessibilityLabel(L("Remove %@", u.label))
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    private func weeksText(_ weeks: [Int]?) -> String {
        weeksLabel(weeks).map { " · " + $0 } ?? ""
    }
}

func weeksLabel(_ weeks: [Int]?) -> String? {
    let w = Array(Set(weeks ?? [])).sorted()
    guard !w.isEmpty, w.count < 13 else { return nil }
    var runs: [String] = []
    var start = w[0]
    var last = w[0]
    for n in w.dropFirst() + [Int.min] {
        if n == last + 1 {
            last = n
            continue
        }
        runs.append(start == last ? "\(start)" : "\(start)–\(last)")
        start = n
        last = n
    }
    if w.count == 1 { return L("week %@", "\(w[0])") }
    return L("weeks %@", runs.joined(separator: L(", ")))
}

func suggestedEnd(after start: Int) -> Int? {
    let last = 24 * 60 - 1
    return start >= last ? nil : min(start + 60, last)
}

struct AddClassForm: View {
    @Bindable var app: AppModel
    let setup: SetupModel
    let onDone: () -> Void
    @State private var day = 1
    @State private var start = Calendar.current.date(bySettingHour: 9, minute: 0, second: 0, of: Date()) ?? Date()
    @State private var end = Calendar.current.date(bySettingHour: 10, minute: 0, second: 0, of: Date()) ?? Date()
    @State private var hasEnd = false
    @State private var name = ""
    @State private var query = ""
    @State private var picked: Destination?

    private func minutes(_ d: Date) -> Int {
        let c = Calendar.current.dateComponents([.hour, .minute], from: d)
        return (c.hour ?? 0) * 60 + (c.minute ?? 0)
    }

    private var nextEnd: Int? { suggestedEnd(after: minutes(start)) }
    private var endsTooSoon: Bool { hasEnd && minutes(end) <= minutes(start) }
    private var ends: Binding<Bool> {
        Binding(get: { hasEnd }) { on in
            if on, let nextEnd {
                end = Calendar.current.date(bySettingHour: nextEnd / 60, minute: nextEnd % 60, second: 0, of: start) ?? start
            }
            hasEnd = on
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Picker(L("Day"), selection: $day) {
                ForEach(dayOrder, id: \.self) { Text(dayLong($0)).tag($0) }
            }
            .fixedSize()
            HStack {
                DatePicker(L("Starts"), selection: $start, displayedComponents: .hourAndMinute)
                Toggle(L("Ends"), isOn: ends).disabled(!hasEnd && nextEnd == nil)
                if hasEnd { DatePicker(L("Ends"), selection: $end, displayedComponents: .hourAndMinute).labelsHidden() }
            }
            if endsTooSoon {
                let message = L("It has to end after it starts.")
                Text(message).font(.caption).foregroundStyle(Color.bad).announced(message)
            } else if !hasEnd, nextEnd == nil {
                Hint(L("There's no later time that day."))
            }
            TextField(L("Name"), text: $name, prompt: Text(L("e.g. Gym")))
                .textFieldStyle(.roundedBorder)
                .onChange(of: name) { _, typed in name = clippedUTF16(typed, setup.limits.label) }
            WhereField(app: app, setup: setup, query: $query, picked: $picked)
            HStack {
                Spacer()
                Button(L("Add")) {
                    guard let d = picked else { return }
                    let a = minutes(start)
                    let b = minutes(end)
                    setup.addManual(
                        day: day, at: a, end: hasEnd && b > a ? b : nil, to: d.goesTo, label: name.trimmingCharacters(in: .whitespaces))
                    name = ""
                    query = ""
                    picked = nil
                    onDone()
                }
                .disabled(picked == nil || name.trimmingCharacters(in: .whitespaces).isEmpty || endsTooSoon)
                .keyboardShortcut(.defaultAction)
            }
        }
    }
}

struct WhereField: View {
    @Bindable var app: AppModel
    let setup: SetupModel
    @Binding var query: String
    @Binding var picked: Destination?

    private var suggestions: [Destination] {
        let favs = setup.places.compactMap { p in
            app.destinations.first { $0.kind == "stop" && $0.code == p.to }
                ?? app.destinations.first { $0.kind == "landmark" && $0.code == p.to }
        }
        let classStops = Array(Set(setup.classes.map(\.trip.to))).sorted().compactMap { to in
            app.destinations.first { $0.kind == "stop" && $0.code == to }
        }
        var seen = Set<String>()
        return (favs + classStops).filter { seen.insert($0.code).inserted }.prefix(8).map { $0 }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let p = picked {
                HStack {
                    Text(L("Where")).foregroundStyle(.secondary)
                    Text(p.label).fontWeight(.medium)
                    Button(L("Change")) { picked = nil }.buttonStyle(.link)
                }
            } else {
                TextField(L("Where"), text: $query, prompt: Text(L("Stop, building or room")))
                    .textFieldStyle(.roundedBorder)
                    .onAppear { app.loadDestinations() }
                let q = query.trimmingCharacters(in: .whitespaces)
                let list = q.isEmpty ? suggestions : rankDestinations(app.destinations, q)
                ForEach(list, id: \.self) { d in
                    Button {
                        picked = d
                    } label: {
                        DestinationLabel(destination: d)
                    }
                    .buttonStyle(.plain)
                    .padding(.vertical, 2)
                }
            }
        }
    }
}

struct DestinationLabel: View {
    let destination: Destination

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(destination.label)
            if destination.label != destination.code { Text(destination.code).font(.caption).foregroundStyle(.secondary) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }
}

struct AboutPane: View {
    private static let support = "support@terminus.run"
    let app: AppModel
    private let version = Api.version ?? "dev"
    @State private var developer = Servers.menuShown
    @State private var clicks = 0
    @State private var showSources = false
    @State private var showLicences = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(L("terminus tells you which NUS shuttle bus to catch, from which stop, and when to leave, from your NUSMods timetable."))
                .fixedSize(horizontal: false, vertical: true)
            Hint(
                L(
                    "terminus is an independent student project, not affiliated with NUS. Bus times come from NUS's shuttle feed, and LTA DataMall's for public buses. Walking routes and the map use data from OpenStreetMap contributors."
                ))
            Hint(L("Version %@", version))
                .onTapGesture {
                    guard !developer else { return }
                    clicks += 1
                    if clicks >= Servers.unlockClicks {
                        Servers.unlockMenu()
                        developer = true
                    }
                }
            FlowLayout(spacing: 8, alignment: .top) {
                link(L("Get the apps"), "\(Api.linkBase)/")
                link(L("Status"), "\(Api.linkBase)/status")
                link(L("Privacy"), "\(Api.linkBase)/privacy")
                link(L("Source code"), "https://github.com/rcnsh/terminus")
                link(L("Contact"), "mailto:\(Self.support)").help(Self.support)
                Button(L("Data sources")) { showSources = true }
                Button(L("Licences")) { showLicences = true }
            }
            .sheet(isPresented: $showSources) { DataSourcesSheet() }
            .sheet(isPresented: $showLicences) { LicencesSheet() }
            if developer {
                if Servers.choices.count > 1 { ServerSection() }
                DiagnosticsSection(app: app)
                RequestsSection()
            }
        }
    }

    private func link(_ title: String, _ url: String) -> some View {
        Button(title) { NSWorkspace.shared.open(URL(string: url)!) }
    }
}

private struct ServerSection: View {
    @State private var chosen = Api.base

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Divider().padding(.vertical, 4)
            Text(L("Developer")).font(.headline)
            Picker(L("Server"), selection: $chosen) {
                ForEach(Array(Servers.choices.enumerated()), id: \.element) { i, base in
                    Text(label(base, first: i == 0)).tag(base)
                }
            }
            .pickerStyle(.radioGroup)
            .onChange(of: chosen) { _, base in Servers.choose(base) { chosen = Api.base } }
            Hint(
                L(
                    "Which server this app talks to. Only terminus's own are here. terminus starts again to switch, and the dev stub keeps its own timetable."
                ))
        }
    }

    private func label(_ base: String, first: Bool) -> String {
        let host = base.replacingOccurrences(of: "https://", with: "").replacingOccurrences(of: "http://", with: "")
        if Servers.isLocal(base) { return L("%@ (dev stub on this Mac)", host) }
        return first ? L("%@ (default)", host) : host
    }
}

private struct DiagnosticsSection: View {
    let app: AppModel
    @State private var facts: Diagnostics.Facts
    @State private var copied = false

    init(app: AppModel) {
        self.app = app
        _facts = State(initialValue: Diagnostics.facts(app, notifications: nil, nextReminder: nil))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Divider().padding(.vertical, 4)
            Text(L("Diagnostics")).font(.headline)
            TimelineView(.periodic(from: .now, by: 1)) { context in
                Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 4) {
                    row(L("Server"), URL(string: facts.server)?.host ?? facts.server)
                    row(L("This Mac's clock"), clock(facts.skewS))
                    row(L("Notifications"), facts.notifications.map { $0 ? L("Allowed") : L("Not allowed") } ?? L("Not asked yet"))
                    row(L("Departure reminders"), facts.leaveAlerts ? L("On") : L("Off"))
                    row(L("Next alert"), facts.nextReminder.map { $0.formatted(date: .omitted, time: .standard) } ?? L("None"))
                    row(L("Last answer"), facts.answerAt.map { ago($0, now: context.date) } ?? L("Never"))
                }
            }
            HStack {
                Button(L("Copy diagnostics")) { copy() }
                if copied { Hint(L("Copied")) }
            }
            Hint(L("Diagnostics exclude your timetable and location."))
        }
        .task {
            while !Task.isCancelled {
                facts = await Diagnostics.facts(app)
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    private func row(_ label: String, _ value: String) -> some View {
        GridRow {
            Text(label)
            Text(value).foregroundStyle(.secondary)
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
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(Diagnostics.report(f, requests: RequestLog.entries, now: Date()), forType: .string)
            copied = true
        }
    }
}

private struct RequestsSection: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Divider().padding(.vertical, 4)
            Text(L("Recent requests")).font(.headline)
            TimelineView(.periodic(from: .now, by: 1)) { _ in
                let entries = RequestLog.entries
                if entries.isEmpty {
                    Hint(L("None since terminus started."))
                } else {
                    Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 3) {
                        ForEach(Array(entries.enumerated()), id: \.offset) { _, r in
                            GridRow {
                                Text(r.at, format: .dateTime.hour().minute().second()).foregroundStyle(.secondary)
                                Text(verbatim: "\(r.method) \(r.path)").lineLimit(1).truncationMode(.middle)
                                Text(verbatim: r.status.map(String.init) ?? L("No answer"))
                                    .foregroundStyle(r.status == nil || r.status! >= 400 ? Color.red : Color.secondary)
                                Text(verbatim: "\(r.tookMs) ms").foregroundStyle(.secondary)
                            }
                            .font(.caption.monospacedDigit())
                        }
                    }
                }
            }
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

struct ContactField: View {
    @Binding var contact: String

    static let limit = 100

    static func clipped(_ s: String) -> String {
        clippedUTF16(s.components(separatedBy: .newlines).joined(separator: " "), limit)
    }

    var body: some View {
        TextField(L("How can we reach you? (optional)"), text: $contact, prompt: Text(L("How can we reach you? (optional)")))
            .autocorrectionDisabled()
            .onChange(of: contact) { _, now in
                let kept = Self.clipped(now)
                if kept != now { contact = kept }
            }
    }
}

struct FeedbackPane: View {
    let setup: SetupModel
    @State private var note = ""
    @State private var contact = ""
    @State private var result: String?
    @State private var sent = false
    @State private var sending = false

    private static let limit = 1000
    static func length(_ s: String) -> Int { s.utf16.count }
    static func clipped(_ s: String) -> String { clippedUTF16(s, limit) }

    private var canSend: Bool { !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !sending }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            VStack(spacing: 0) {
                editor
                Divider()
                ContactField(contact: $contact)
                    .textFieldStyle(.plain)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 36)
                Divider()
                footer
            }
            .card(padding: 0)
            if sent {
                Text(L("Thanks. Your feedback was sent.")).foregroundStyle(.secondary).padding(.horizontal, 4).announced(
                    L("Thanks. Your feedback was sent."))
            }
            if let result {
                Text(result).foregroundStyle(Color.bad).fixedSize(horizontal: false, vertical: true).padding(.horizontal, 4).announced(
                    result)
            }
        }
    }

    private var editor: some View {
        TextEditor(text: $note)
            .font(.body)
            .scrollContentBackground(.hidden)
            .accessibilityLabel(L("Ideas or problems"))
            .overlay(alignment: .topLeading) {
                if note.isEmpty {
                    Text(L("Ideas or problems"))
                        .foregroundStyle(.secondary)
                        .padding(.leading, 5)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
            }
            .frame(height: 140)
            .padding(.horizontal, 7)
            .padding(.vertical, 8)
            .onChange(of: note) { _, v in if Self.length(v) > Self.limit { note = Self.clipped(v) } }
    }

    private var footer: some View {
        HStack {
            Text(verbatim: "\(Self.length(note)) / \(Self.limit)")
                .font(.caption.monospacedDigit())
                .foregroundStyle(Self.length(note) >= 900 ? Color.warn : Color.secondary)
                .accessibilityLabel(L("%@ of %@ characters", "\(Self.length(note))", "\(Self.limit)"))
            Spacer()
            Button(L("Send")) {
                sending = true
                Task {
                    result = await setup.sendFeedback(note, contact: contact)
                    sent = result == nil
                    if sent { note = "" }
                    sending = false
                }
            }
            .buttonStyle(.borderedProminent)
            .disabled(!canSend)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
    }
}

struct RemindersPane: View {
    let reminders: ReminderSwitch

    var body: some View {
        Toggle(isOn: Binding(get: { reminders.wanted }, set: { on in Task { await reminders.turn(on) } })) {
            VStack(alignment: .leading, spacing: 2) {
                Text(L("Departure reminders"))
                Hint(L("5 min before you leave"))
            }
        }
        .onDisappear { reminders.left() }
        if reminders.warns {
            let off = L("Notifications are off for terminus.")
            VStack(alignment: .leading, spacing: 6) {
                Hint(off).announced(off)
                Button(L("Open Settings")) { reminders.openSettings() }
                    .accessibilityLabel("\(L("Open Settings")), \(L("Departure reminders"))")
            }
            .padding(.top, 2)
        } else if reminders.justAllowed {
            Label(L("Notifications allowed"), systemImage: "checkmark.circle.fill")
                .foregroundStyle(Color.good)
                .announced(L("Notifications allowed"))
        }
    }
}
