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
            if let error = model.importError { SetupMessage(text: error).accessibilityIdentifier("classes.error") }
            SetupWeek(classes: classes, campus: model.campus, rising: seen).arrives(3)
        }
        .onAppear { seen = true }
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
                    .onSubmit { Task { await model.importTimetable() } }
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
            FlowLayout(spacing: 8) {
                Button(model.importing ? L("Importing…") : L("Import")) {
                    focused = false
                    Task { await model.importTimetable() }
                }
                .buttonStyle(ChipButtonStyle(filled: true))
                .disabled(model.link.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || model.importing)
                .accessibilityIdentifier("classes.import")
                Link(destination: URL(string: "https://nusmods.com/timetable")!) {
                    HStack(spacing: 6) {
                        Text(L("Open NUSMods"))
                        Image(systemName: "arrow.up.right").imageScale(.small).accessibilityHidden(true)
                    }
                }
                .buttonStyle(ChipButtonStyle())
                .accessibilityIdentifier("classes.nusmods")
            }
            .padding(.top, 2)

            if let r = model.imported {
                Text(r.summary)
                    .font(.body)
                    .foregroundStyle(Color.ink)
                    .padding(.top, 6)
                    .announced(r.summary)
                    .accessibilityIdentifier("classes.summary")
                    .transition(Drift(y: 10))
                SetupUnplaced(model: model)
                if let m = r.missingText { SettingsHint(m) }
            } else if model.importedClasses > 0 {
                SettingsHint(model.importedClasses == 1 ? L("1 class imported.") : L("%@ classes imported.", "\(model.importedClasses)"))
                    .padding(.top, 6)
            }
        }
        .animation(Motion.out(260), value: model.imported == nil)
    }
}

private struct SetupUnplaced: View {
    let model: OnboardingModel

    var body: some View {
        let list = model.unplaced
        if !list.isEmpty {
            VStack(alignment: .leading, spacing: 12) {
                Text(
                    list.count == 1
                        ? L("1 class had a venue we couldn't place. Pick the nearest stop, or skip it:")
                        : L("%@ classes had a venue we couldn't place. Pick the nearest stop, or skip it:", "\(list.count)")
                )
                .font(.subheadline)
                .foregroundStyle(Color.bad)
                .fixedSize(horizontal: false, vertical: true)
                ForEach(list, id: \.self) { u in
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(alignment: .firstTextBaseline) {
                            Text(
                                verbatim: "\(setupDay(u.day)) \(setupClock(u.arriveByMin)) · \(u.module) @ \(u.venue)"
                                    + (u.offCampus ? L(" (off campus)") : "")
                            )
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(Color.ink)
                            .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 8)
                            Button(L("Skip")) { withAnimation { model.skip(u) } }
                                .font(.subheadline.weight(.semibold))
                                .accessibilityIdentifier("classes.skip.\(u.module).\(u.day)")
                        }
                        SetupWherePicker(id: "where.\(u.module).\(u.day).\(u.arriveByMin)", destinations: model.campus?.destinations ?? [])
                        { d in
                            withAnimation { model.place(u, to: d.goesTo) }
                        }
                    }
                    .cardStyle(padding: 12, radius: 14)
                }
            }
            .padding(.top, 4)
        }
    }
}

private struct SetupWherePicker: View {
    let id: String
    let destinations: [Destination]
    let pick: (Destination) -> Void
    @State private var query = ""
    @Environment(\.setupScroll) private var scroll

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(Color.muted)
                TextField(L("Choose a stop"), text: $query, prompt: Text(L("Stop, building or room")))
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .accessibilityLabel(L("Choose a stop"))
            }
            .padding(10)
            .background(Color.surface2, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .id(id)
            .onChange(of: query.isEmpty) { _, empty in
                if !empty { withAnimation { scroll?.scrollTo(id, anchor: .top) } }
            }
            let found = rankDestinations(destinations, query, max: 6)
            if !query.trimmingCharacters(in: .whitespaces).isEmpty {
                if found.isEmpty && !destinations.isEmpty {
                    SettingsHint(L("No stop, building or room by that name")).padding(.vertical, 8)
                }
                ForEach(found, id: \.kindCode) { d in
                    Button {
                        query = ""
                        pick(d)
                    } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(d.label).font(.body).foregroundStyle(Color.ink)
                            Text(WhereItem(d).kindText).font(.footnote).foregroundStyle(Color.muted)
                        }
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    Divider()
                }
            }
        }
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
                            .frame(width: 52, alignment: .leading)
                        VStack(alignment: .leading, spacing: 10) {
                            ForEach(list) { entry in
                                let c = entry.trip
                                HStack(spacing: 8) {
                                    Text(setupClock(c.arriveByMin))
                                        .font(.footnote)
                                        .monospacedDigit()
                                        .foregroundStyle(Color.muted)
                                        .frame(width: 64, alignment: .leading)
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text(c.label).font(.subheadline.weight(.semibold)).foregroundStyle(Color.ink).lineLimit(1)
                                        if !c.venue.isEmpty && !c.label.contains(c.venue) {
                                            Text(c.venue).font(.footnote).foregroundStyle(Color.muted).lineLimit(1)
                                        }
                                    }
                                    Spacer(minLength: 4)
                                    SetupStopChip(name: campus?.stopName(c.to) ?? c.to)
                                }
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

private struct SetupStopChip: View {
    let name: String
    var body: some View {
        Text(name)
            .font(.caption.weight(.bold))
            .foregroundStyle(Color.page)
            .lineLimit(1)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(Color.ink, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
    }
}
