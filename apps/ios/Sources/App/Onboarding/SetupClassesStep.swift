import SwiftUI

struct SetupClassesStep: View {
    @Bindable var model: OnboardingModel

    @State private var seen = false

    var body: some View {
        let classes = model.classes
        SetupPage(
            title: L("Your timetable"), sub: L("Paste your NUSMods share link."),
            model: model
        ) {
            SetupTimetableImport(model: model).arrives(2)
            if let error = model.importer.error {
                SetupMessage(text: error).accessibilityIdentifier("classes.error")
                if model.linkPending {
                    Button(L("I'll do this later")) { model.next() }.buttonStyle(ChipButtonStyle())
                }
            }
            SetupWeek(classes: classes, campus: model.campus, rising: seen).arrives(3)
        }
        .onAppear { seen = true }
        .importReview(model.importer)
    }
}

private struct SetupTimetableImport: View {
    @Bindable var model: OnboardingModel
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(L("NUSMods share link")).font(.caption.weight(.medium)).foregroundStyle(focused ? Color.brand : Color.muted)
                    TextField(
                        L("NUSMods share link"), text: $model.link, prompt: Text(verbatim: "https://nusmods.com/timetable/sem-1/share?…")
                    )
                    .font(.body)
                    .keyboardType(.URL)
                    .textContentType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.go)
                    .focused($focused)
                    .onSubmit {
                        focused = false
                        if model.linkPending { Task { await model.importTimetable() } }
                    }
                    .onChange(of: model.importer.isImporting) { _, busy in if busy { focused = false } }
                    .disabled(model.importer.isSaving)
                    .accessibilityIdentifier("classes.link")
                }
                if model.link.isEmpty {
                    PasteButton(payloadType: String.self) { strings in
                        if let s = strings.first { model.link = settingsNusmodsLink(in: s) ?? s }
                    }
                    .labelStyle(.titleOnly)
                    .buttonBorderShape(.capsule)
                    .tint(.brand)
                    .accessibilityIdentifier("classes.paste")
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(Color.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(
                    focused ? Color.brand : Color.line, lineWidth: focused ? 2 : 1))
            SettingsHint(L("In NUSMods: Timetable, then Share/Sync. Copy the link and paste it here."))
            Link(destination: URL(string: "https://nusmods.com/timetable")!) {
                HStack(spacing: 6) {
                    Text(L("Open NUSMods"))
                    Image(systemName: "arrow.up.right").imageScale(.small).accessibilityHidden(true)
                }
            }
            .buttonStyle(ChipButtonStyle())
            .accessibilityIdentifier("classes.nusmods")
            .padding(.top, 2)

            if model.importedClasses > 0 {
                SettingsHint(model.importedClasses == 1 ? L("1 class imported.") : L("%@ classes imported.", "\(model.importedClasses)"))
                    .padding(.top, 6)
            }
            ForEach(model.importer.imported?.leftOut ?? [], id: \.self) { SettingsHint($0.said) }
        }
        .animation(Motion.out(260), value: model.importer.imported == nil)
    }
}

private struct SetupWeek: View {
    let classes: [ClassEntry]
    let campus: Campus?
    let rising: Bool

    var body: some View {
        if !classes.isEmpty {
            let days = classes.reduce(into: [(Int, [ClassEntry])]()) { out, c in
                if out.last?.0 == c.trip.day { out[out.count - 1].1.append(c) } else { out.append((c.trip.day, [c])) }
            }
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(days.enumerated()), id: \.element.0) { row, entry in
                    let (day, list) = entry
                    Divider().arrives(row)
                    HStack(alignment: .top, spacing: 0) {
                        Text(setupDay(day))
                            .font(.subheadline.weight(.bold))
                            .foregroundStyle(Color.muted)
                            .fixedSize()
                            .frame(minWidth: 52, alignment: .leading)
                        VStack(alignment: .leading, spacing: 10) {
                            ForEach(list) { entry in
                                let c = entry.trip
                                SetupClassName(
                                    time: setupClock(c.arriveByMin), label: c.label,
                                    venue: c.label.contains(c.venue) ? "" : c.venue,
                                    stop: campus?.stopName(c.to) ?? c.to
                                )
                                .accessibilityElement(children: .combine)
                            }
                        }
                    }
                    .padding(.vertical, 10)
                    .arrives(row)
                }
            }
            .pieces(from: CGSize(width: 0, height: 10), lasts: 260, starts: 0, gap: 45)
            .stages(arriving: rising)
            .padding(.top, 18)
            .accessibilityIdentifier("classes.week")
        }
    }
}

struct SetupClassName: View {
    let time: String
    let label: String
    let venue: String
    let stop: String

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
                clock
                words.lineLimit(1)
                Spacer(minLength: 4)
                SetupStopChip(name: stop)
            }
            HStack(spacing: 8) {
                clock
                VStack(alignment: .leading, spacing: 4) {
                    words.lineLimit(1)
                    SetupStopChip(name: stop)
                }
                Spacer(minLength: 0)
            }
            VStack(alignment: .leading, spacing: 4) {
                clock
                words.fixedSize(horizontal: false, vertical: true)
                SetupStopChip(name: stop)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var clock: some View {
        Text(time)
            .font(.footnote)
            .monospacedDigit()
            .foregroundStyle(Color.muted)
            .fixedSize()
            .frame(minWidth: 64, alignment: .leading)
    }

    private var words: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(label).font(.subheadline.weight(.semibold)).foregroundStyle(Color.ink)
            if !venue.isEmpty { Text(venue).font(.footnote).foregroundStyle(Color.muted) }
        }
    }
}

private struct SetupStopChip: View {
    let name: String
    var body: some View {
        Text(name)
            .font(.caption.weight(.bold))
            .foregroundStyle(Color.page)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(Color.ink, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
    }
}
