import SwiftUI

struct SettingsTimetablePane: View {
    let model: SettingsModel
    @State private var link = ""
    @FocusState private var focused: Bool
    @State private var changing: ClassEntry?
    @State private var importOpen = false
    @State private var adding = false

    var body: some View {
        if let p = model.profile {
            VStack(alignment: .leading, spacing: 22) {
                if model.me?.needsReimport == true { reimport }
                importGroup(p)
                VenueReview(list: p.unplaced, campus: model.campus, place: model.place, skip: model.skip)
                    .disabled(model.importer.isImporting)
                classesGroup(p)
                usualGroup(p)
                if !p.skippedClasses.isEmpty {
                    DisclosureGroup(L("Skipped classes")) {
                        ForEach(p.skippedClasses) { u in
                            HStack {
                                VStack(alignment: .leading) {
                                    Text("\(u.module) @ \(u.venue)").font(.subheadline.weight(.semibold))
                                    SettingsHint("\(SettingsTime.dayShort(u.day)) \(SettingsTime.clock(u.arriveByMin))")
                                }
                                Spacer()
                                Button(L("Restore")) { model.edit { $0.restore(u) } }
                                    .buttonStyle(ChipButtonStyle())
                                    .accessibilityIdentifier("venue.restore.\(u.module).\(u.day)")
                            }.padding(.top, 8)
                        }
                    }
                    .padding(.horizontal, 4)
                    .foregroundStyle(Color.muted)
                    .disabled(model.importer.isImporting)
                }
            }
            .onAppear {
                guard link.isEmpty else { return }
                link = model.sharedLink ?? model.importer.link ?? p.share ?? ""
                importOpen = model.importer.link != nil
            }
            .onChange(of: model.importer.isImporting) { _, busy in if busy { focused = false } }
            .onChange(of: model.importer.imported == nil) { _, isNone in if !isNone { importOpen = false } }
            .onChange(of: link) { _, l in model.importer.linkChanged(to: l) }
            .importReview(model.importer)
            .onChange(of: model.sharedLink) { _, l in if let l { link = l } }
            .sheet(item: $changing) { c in
                SettingsWherePicker(
                    title: L("Stop for %@", c.trip.label), destinations: model.campus?.destinations ?? [],
                    removeTitle: L("Remove %@", c.trip.label),
                    onRemove: { model.edit { $0.removeClass(c, among: p.classes) } }
                ) { d in
                    model.edit { $0.setClassStop(c, to: d.goesTo) }
                }
            }
            .sheet(isPresented: $adding) { AddClassSheet(model: model).centredSheet() }
        } else {
            SettingsProfileLoading()
        }
    }

    private var reimport: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(L("Re-import your timetable.")).font(.headline).foregroundStyle(Color.ink)
            Text(
                L("This link is for %@, which has ended. Copy this semester's link from NUSMods and import it below.", model.me?.term ?? "")
            )
            .font(.subheadline)
            .foregroundStyle(Color.ink)
            .fixedSize(horizontal: false, vertical: true)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.brandSoft, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func importGroup(_ p: ProfileDoc) -> some View {
        let saved = p.share != nil || !p.trips.isEmpty || !p.unplaced.isEmpty
        let open = !saved || importOpen || model.sharedLink != nil || model.me?.needsReimport == true
        if saved {
            HStack {
                Text(model.me?.term ?? L("From NUSMods")).font(.headline).foregroundStyle(Color.ink)
                Spacer()
                if model.me?.needsReimport != true {
                    Button {
                        if open {
                            model.importer.cancel()
                            model.importer.forgetError()
                            link = p.share ?? ""
                            model.sharedLink = nil
                        }
                        importOpen = !open
                    } label: {
                        Image(systemName: open ? "xmark.circle" : "ellipsis.circle")
                            .font(.title2).frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .foregroundStyle(Color.muted)
                    .accessibilityLabel(open ? L("Cancel") : L("Change NUSMods link"))
                    .accessibilityIdentifier("settings.changeLink")
                    .disabled(model.importer.isSaving)
                }
            }.padding(.leading, 4)
        }
        if open {
            SettingsGroup(
                title: saved ? nil : L("From NUSMods"),
                hint: L("In NUSMods: Timetable, then Share/Sync. Copy the link and paste it here. Re-import each semester.")
            ) {
                HStack(spacing: 8) {
                    TextField(L("NUSMods share link"), text: $link, prompt: Text(verbatim: "https://nusmods.com/timetable/sem-1/share?…"))
                        .textContentType(.URL)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($focused)
                        .disabled(model.importer.isSaving)
                        .submitLabel(.go)
                        .onSubmit { importLink() }
                        .onChange(of: link) { _, v in if let l = settingsNusmodsLink(in: v), l != v { link = l } }
                        .padding(.horizontal, 12)
                        .frame(minHeight: 44)
                        .background(Color.surface2, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .accessibilityLabel(L("NUSMods share link"))
                        .accessibilityIdentifier("settings.nusmodsLink")
                    Button(model.importer.isImporting ? L("Importing…") : L("Import")) { importLink() }
                        .buttonStyle(SettingsInkButtonStyle())
                        .disabled(link.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || model.importer.isImporting)
                        .accessibilityIdentifier("settings.import")
                }
                .padding(16)
                if let error = model.importer.error {
                    SettingsHint(error, color: .bad)
                        .padding([.horizontal, .bottom], 16)
                        .announced(error)
                        .accessibilityIdentifier("settings.importError")
                }
            }
        }
        if let result = model.importer.imported {
            VStack(alignment: .leading, spacing: 4) {
                SettingsHint(result.summary)
                ForEach(result.leftOut, id: \.self) { SettingsHint($0.said) }
            }
        }
    }

    private func importLink() {
        importOpen = true
        if model.sharedLink != link { model.sharedLink = nil }
        Task { await model.importer.start(link) }
    }

    private func classesGroup(_ p: ProfileDoc) -> some View {
        let all = p.classes
        return SettingsGroup {
            ForEach(all) { c in
                Button {
                    changing = c
                } label: {
                    ClassRow(
                        title: c.trip.label, day: c.trip.day, at: c.trip.arriveByMin,
                        stop: model.campus.map { settingsStopName($0, c.trip.to) } ?? c.trip.to)
                }
                .buttonStyle(.plain)
                .accessibilityHint(L("Change the stop for %@", c.trip.label))
                .accessibilityIdentifier("settings.class.\(c.trip.label)")
                GroupDivider()
            }
            SettingsAddRow(title: L("Add class"), id: "settings.addClass") {
                adding = true
                Task { await model.loadCampus() }
            }
        }
    }

    @ViewBuilder private func usualGroup(_ p: ProfileDoc) -> some View {
        let usual = p.usual.compactMap { u in p.places.first { $0.key == u.place }.map { (u, $0) } }
            .sorted { a, b in
                let da = mondayFirst.firstIndex(of: a.0.day) ?? 7
                let db = mondayFirst.firstIndex(of: b.0.day) ?? 7
                return da != db ? da < db : a.0.atMin < b.0.atMin
            }
        if !usual.isEmpty {
            SettingsGroup(title: L("Every week")) {
                ForEach(Array(usual.enumerated()), id: \.element.0) { i, pair in
                    let (u, place) = pair
                    if i > 0 { GroupDivider() }
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("\(SettingsTime.dayShort(u.day)) \(SettingsTime.clock(u.atMin)) · \(place.label)").foregroundStyle(
                                Color.ink)
                            if let campus = model.campus { SettingsHint(settingsStopHint(campus, place.to)) }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        QuietRemove(says: L("Remove %@", place.label)) { model.edit { $0.removeUsual(u) } }
                    }
                    .padding(.leading, 16)
                    .padding(.trailing, 8)
                    .padding(.vertical, 6)
                }
            }
        }
    }
}

private struct ClassRow: View {
    let title: String
    let day: Int
    let at: Int
    var stop: String?

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.body.weight(.semibold)).foregroundStyle(Color.ink)
                let time = "\(SettingsTime.dayShort(day)) \(SettingsTime.clock(at))"
                SettingsHint(stop.map { "\(time) · \($0)" } ?? time)
            }
            Spacer()
            Image(systemName: "chevron.forward").font(.footnote.weight(.semibold)).foregroundStyle(Color.faint)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .contentShape(Rectangle())
    }
}

private struct VenueReview: View {
    let list: [Unplaced]
    let campus: Campus?
    let place: (Unplaced, String) -> Void
    let skip: (Unplaced) -> Void
    @State private var placing: Unplaced?
    @State private var open = false

    var body: some View {
        if !list.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                Button {
                    open.toggle()
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: "mappin.and.ellipse").foregroundStyle(Color.brand)
                        Text(unplacedCount(list.count)).font(.subheadline.weight(.semibold)).foregroundStyle(Color.ink)
                        Spacer()
                        Image(systemName: open ? "chevron.down" : "chevron.forward").font(.footnote.weight(.semibold)).foregroundStyle(
                            Color.muted)
                    }
                    .padding(16)
                    .background(Color.brandSoft)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("venue.review")
                if open {
                    ForEach(list) { u in
                        GroupDivider()
                        Button {
                            placing = u
                        } label: {
                            ClassRow(
                                title: "\(u.module) @ \(u.venue)\(u.offCampus ? L(" (off campus)") : "")", day: u.day, at: u.arriveByMin)
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint(L("Choose a stop"))
                        .accessibilityIdentifier("venue.choose.\(u.module).\(u.day)")
                    }
                }
            }
            .background(Color.surface)
            .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            .sheet(item: $placing) { u in
                SettingsWherePicker(
                    title: L("Stop for %@", u.module), destinations: campus?.destinations ?? [],
                    removeTitle: L("Skip this class"), onRemove: { skip(u) }
                ) { d in
                    place(u, d.goesTo)
                }
            }
        }
    }
}

func settingsStopName(_ campus: Campus, _ code: String) -> String {
    campus.stops.first { $0.code == code }?.name ?? campus.destinations.first { $0.code == code && $0.kind == "landmark" }?.label ?? code
}

func settingsStopHint(_ campus: Campus, _ code: String) -> String {
    let isStop = campus.stops.contains { $0.code == code }
    let landmark = isStop ? nil : campus.destinations.first { $0.code == code && $0.kind == "landmark" }
    guard let landmark else { return L("%@ stop", settingsStopName(campus, code)) }
    if landmark.stops.isEmpty { return landmark.label }
    return L("%@ stop", landmark.stops.map { settingsStopName(campus, $0) }.joined(separator: L(" or ")))
}

func settingsNusmodsLink(in text: String) -> String? {
    guard let r = text.range(of: #"https?://(?:www\.)?nusmods\.com/timetable/\S+"#, options: .regularExpression) else { return nil }
    return String(text[r]).trimmingCharacters(in: CharacterSet(charactersIn: ".,)"))
}

private struct AddClassSheet: View {
    let model: SettingsModel
    @State private var day = 1
    @State private var start = SettingsTime.date(9 * 60)
    @State private var hasEnd = false
    @State private var end = SettingsTime.date(10 * 60)
    @State private var name = ""
    @State private var picked: WhereItem?
    @State private var picking = false
    @Environment(\.dismiss) private var dismiss

    private var startMin: Int { SettingsTime.minutes(start) }
    private var endMin: Int { SettingsTime.minutes(end) }
    private var nextEnd: Int? { SettingsTime.suggestedEnd(after: startMin) }
    private var ends: Binding<Bool> {
        Binding(get: { hasEnd }) { on in
            if on, let nextEnd { end = SettingsTime.date(nextEnd) }
            withAnimation { hasEnd = on }
        }
    }
    private var canAdd: Bool {
        picked != nil && !name.trimmingCharacters(in: .whitespaces).isEmpty && (!hasEnd || endMin > startMin)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker(L("Day"), selection: $day) {
                        ForEach(mondayFirst, id: \.self) { Text(SettingsTime.dayLong($0)).tag($0) }
                    }
                    DatePicker(L("Starts"), selection: $start, displayedComponents: .hourAndMinute)
                    Toggle(L("Ends"), isOn: ends).tint(.brand).disabled(!hasEnd && nextEnd == nil)
                    if hasEnd {
                        DatePicker(L("Ends at"), selection: $end, displayedComponents: .hourAndMinute)
                        if endMin <= startMin { Text(L("It has to end after it starts.")).font(.footnote).foregroundStyle(Color.bad) }
                    } else if nextEnd == nil {
                        SettingsHint(L("There's no later time that day."))
                    }
                }
                .environment(\.timeZone, TimeZone(identifier: "UTC")!)
                .environment(\.locale, SettingsTime.pickerLocale)
                .listRowBackground(Color.surface)
                Section {
                    TextField(L("Name, e.g. Gym"), text: $name)
                        .onChange(of: name) { _, v in
                            let max = model.profile?.limits.label ?? 60
                            if v.utf16.count > max { name = clippedUTF16(v, max) }
                        }
                        .accessibilityIdentifier("settings.className")
                    Button {
                        picking = true
                    } label: {
                        HStack {
                            Text(L("Where")).foregroundStyle(Color.ink)
                            Spacer()
                            Text(picked?.label ?? L("Stop, building or room")).foregroundStyle(picked == nil ? Color.faint : Color.brand)
                            Image(systemName: "chevron.forward").font(.footnote.weight(.semibold)).foregroundStyle(Color.faint)
                        }
                    }
                    .accessibilityIdentifier("settings.classWhere")
                }
                .listRowBackground(Color.surface)
            }
            .scrollContentBackground(.hidden)
            .background(Color.page)
            .navigationTitle(L("Add a class or commitment"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L("Cancel")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(L("Add")) {
                        guard let d = picked else { return }
                        let s = startMin
                        let e = endMin
                        model.edit {
                            $0.addManual(
                                ProfileTrip(
                                    day: day, arriveByMin: s, endMin: hasEnd && e > s ? e : nil, to: d.goesTo,
                                    label: name.trimmingCharacters(in: .whitespaces), venue: ""))
                        }
                        dismiss()
                    }
                    .disabled(!canAdd)
                    .accessibilityIdentifier("settings.addClassDone")
                }
            }
            .sheet(isPresented: $picking) {
                SettingsWherePicker(title: L("Where"), destinations: model.campus?.destinations ?? []) { picked = $0 }
            }
        }
    }
}
