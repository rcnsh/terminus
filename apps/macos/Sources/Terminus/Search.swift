import SwiftUI

struct Search: View {
    @Bindable var model: AppModel

    var body: some View {
        switch model.picking {
        case .to:
            VStack(alignment: .leading, spacing: 8) {
                StartButton(name: model.startName(model.draftFrom)) { model.picking = .from }
                PlacePicker(model: model, end: .to, chosen: nil) {
                    if let to = $0 { model.go(to: to) }
                } onCancel: {
                    model.picking = nil
                }
            }
            .card(padding: 10)
        case .from:
            PlacePicker(model: model, end: .from, chosen: model.draftFrom) {
                model.draftFrom = $0
                model.picking = .to
            } onCancel: {
                model.picking = .to
            }
            .card(padding: 10)
        case nil, .newFrom:
            Button {
                model.openSearch()
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass").font(.system(size: 12)).accessibilityHidden(true)
                    Text(L("Go somewhere else"))
                    Spacer(minLength: 0)
                }
                .foregroundStyle(.secondary)
                .searchField()
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .keyboardShortcut("f")
        }
    }
}

extension View {
    fileprivate func searchField() -> some View {
        padding(.horizontal, 10)
            .padding(.vertical, 8)
            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(.primary.opacity(0.05)))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(.primary.opacity(0.08)))
    }
}

struct StartButton: View {
    let name: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text(L("From")).foregroundStyle(.secondary)
                Text(name).fontWeight(.medium).lineLimit(1)
                Image(systemName: "chevron.down").font(.system(size: 9, weight: .semibold)).foregroundStyle(.secondary)
            }
            .font(.callout)
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(Capsule().fill(.primary.opacity(0.06)))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(L("From"))
        .accessibilityValue(name)
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { action() }
    }
}

struct TripBar: View {
    @Bindable var model: AppModel
    let trip: Trip
    var namesStart = false
    @State private var settingTime = false
    @State private var at = Date()
    @State private var problem: String?

    nonisolated static func soon(now: Date) -> Date? {
        let cal = Calendar.campus
        let c = cal.dateComponents([.hour, .minute], from: now)
        let minute = (c.hour ?? 0) * 60 + (c.minute ?? 0)
        let m = max(minute + 1, min((minute + 30 + 4) / 5 * 5, 23 * 60 + 55))
        return m < 24 * 60 ? cal.date(bySettingHour: m / 60, minute: m % 60, second: 0, of: now) : nil
    }

    nonisolated static func deadline(at picked: Date, now: Date) -> Date? {
        let c = Calendar.campus.dateComponents([.hour, .minute], from: picked)
        guard let by = Calendar.campus.date(bySettingHour: c.hour ?? 0, minute: c.minute ?? 0, second: 0, of: now), by > now else {
            return nil
        }
        return by
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if model.picking == .newFrom {
                PlacePicker(model: model, end: .from, chosen: trip.from) {
                    model.setFrom($0)
                } onCancel: {
                    model.picking = nil
                }
                .card(padding: 10)
            } else {
                HStack(spacing: 8) {
                    if !namesStart { StartButton(name: model.startName(trip.from)) { model.picking = .newFrom } }
                    Spacer(minLength: 0)
                    if !settingTime { arrival.fixedSize() }
                }
            }
            if settingTime { timeForm }
        }
        .onChange(of: model.target) { settingTime = false }
        .onChange(of: model.picking) { _, picking in if picking != nil { settingTime = false } }
    }

    @ViewBuilder private var arrival: some View {
        if let by = trip.arriveBy {
            HStack(spacing: 4) {
                Button(L("Arrive by %@", campusTime(by))) { open(at: by) }.buttonStyle(.link)
                Button {
                    model.setArriveBy(nil)
                } label: {
                    Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help(L("Clear arrival time"))
                .accessibilityLabel(L("Clear arrival time"))
            }
            .font(.callout)
        } else {
            Ticking(every: 10) { now in
                if Self.soon(now: now) != nil {
                    Button(L("Arrive by…")) {
                        if let soon = Self.soon(now: ServerClock.now) { open(at: soon) }
                    }
                    .buttonStyle(.link)
                    .font(.callout)
                }
            }
        }
    }

    private var timeForm: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                DatePicker(L("Arrive by"), selection: $at, displayedComponents: .hourAndMinute)
                    .environment(\.timeZone, .campus)
                    .fixedSize()
                Spacer()
                Button(L("Cancel")) { settingTime = false }.controlSize(.small).keyboardShortcut(.cancelAction)
                Button(L("Set")) {
                    guard let by = Self.deadline(at: at, now: ServerClock.now) else {
                        problem = L("Choose a later arrival time today.")
                        return
                    }
                    settingTime = false
                    model.setArriveBy(by)
                }
                .controlSize(.small)
                .keyboardShortcut(.defaultAction)
            }
            if let problem { Text(problem).font(.caption).foregroundStyle(Color.bad).announced(problem) }
        }
        .card(padding: 10)
    }

    private func open(at time: Date) {
        at = time
        problem = nil
        model.picking = nil
        settingTime = true
    }
}

struct PlacePicker: View {
    enum End { case to, from }

    struct Choice: Hashable {
        let end: TripEnd?
        let title: String
        let detail: String?
        let icon: String
    }

    @Bindable var model: AppModel
    let end: End
    let chosen: TripEnd?
    let onPick: (TripEnd?) -> Void
    let onCancel: () -> Void
    @State private var query = ""
    @State private var highlighted = 0
    @State private var countSaid: Int?
    @FocusState private var focused: Bool

    private var q: String { query.trimmingCharacters(in: .whitespaces) }
    private var prompt: String { end == .to ? L("Where to?") : L("Where from?") }

    static func choices(_ query: String, end: End, model: AppModel) -> [Choice] {
        let saved = { (p: Place) in Choice(end: .place(key: p.key), title: p.label, detail: L("Favourite"), icon: "mappin") }
        guard !query.isEmpty else {
            let automatic = Choice(end: nil, title: L("Automatic"), detail: model.automaticFrom, icon: "location")
            return (end == .from ? [automatic] : []) + model.places.map(saved)
        }
        let places = SearchRank.rank(model.places, query) { SearchRank.Key(kind: "place", code: "", label: $0.label, aliases: []) }
        let named = Set(end == .to ? places.map { $0.label.lowercased() } : [])
        let found = rankDestinations(model.destinations, query).filter { !named.contains(name(of: $0).lowercased()) }
        return Array((places.map(saved) + found.map { choice($0, model: model) }).prefix(8))
    }

    private static func name(of d: Destination) -> String { d.kind == "stop" || d.kind == "landmark" ? d.label : d.code }

    private static func choice(_ d: Destination, model: AppModel) -> Choice {
        let stopName = { (code: String) in model.destinations.first { $0.kind == "stop" && $0.code == code }?.label ?? code }
        let detail: String
        let icon: String
        switch d.kind {
        case "stop": (detail, icon) = (L("Bus stop"), "bus")
        case "landmark":
            let stops = L("%@ stop", (d.stops ?? []).map(stopName).joined(separator: L(" or ")))
            (detail, icon) = ([d.detail, stops].compactMap { $0 }.joined(separator: " · "), "fork.knife")
        default:
            let walk = d.walkM.map {
                L(", %@ min walk", "\(max(1, Int((Double($0) / (model.plan?.walkSpeedMs ?? 1.3) / 60).rounded())))")
            }
            let stop = L("%@ stop", stopName(d.stopCode)) + (walk ?? "")
            detail = d.label != d.code ? "\(d.code) · \(stop)" : stop
            icon = d.kind == "room" ? "door.left.hand.open" : "building.2"
        }
        return Choice(end: .code(d.code, label: name(of: d)), title: d.label, detail: detail, icon: icon)
    }

    var body: some View {
        let choices = Self.choices(q, end: end, model: model)
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass").font(.system(size: 12)).foregroundStyle(.secondary).accessibilityHidden(true)
                    TextField(prompt, text: $query)
                        .textFieldStyle(.plain)
                        .focused($focused)
                        .onChange(of: query) { highlighted = 0 }
                        .onSubmit { if choices.indices.contains(highlighted) { onPick(choices[highlighted].end) } }
                        .onKeyPress(.downArrow) { move(1, of: choices.count) }
                        .onKeyPress(.upArrow) { move(-1, of: choices.count) }
                    if !query.isEmpty {
                        Button {
                            query = ""
                        } label: {
                            Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(L("Clear search"))
                    }
                }
                .searchField()
                Button(L("Cancel"), action: onCancel).controlSize(.small).keyboardShortcut(.cancelAction)
            }
            if !q.isEmpty, choices.isEmpty, !model.destinations.isEmpty {
                Text(L("No matches")).font(.callout).foregroundStyle(.secondary).padding(.horizontal, 10).padding(.top, 4)
            }
            if end == .from, q.isEmpty, model.locationDenied {
                HStack {
                    Text(L("Your location"))
                    Spacer()
                    Button(L("Open Settings")) { model.openLocationSettings() }
                        .controlSize(.small)
                        .accessibilityLabel("\(L("Open Settings")), \(L("Your location"))")
                }
                .padding(.vertical, 5)
                .padding(.horizontal, 8)
            }
            VStack(spacing: 0) {
                ForEach(Array(choices.enumerated()), id: \.element) { i, c in row(c, highlighted: i == highlighted) }
            }
        }
        .onAppear {
            focused = true
            model.loadDestinations()
        }
        .task(id: "\(model.destinations.count)|\(q)") {
            guard !q.isEmpty else {
                countSaid = nil
                return
            }
            try? await Task.sleep(for: .milliseconds(500))
            guard !Task.isCancelled, !model.destinations.isEmpty else { return }
            let n = Self.choices(q, end: end, model: model).count
            guard n != countSaid else { return }
            countSaid = n
            announce(n == 0 ? L("No matches") : n == 1 ? L("1 result") : L("%@ results", "\(n)"))
        }
    }

    private func row(_ c: Choice, highlighted: Bool) -> some View {
        let on = end == .from && c.end == chosen
        return Button {
            onPick(c.end)
        } label: {
            HStack(alignment: .firstTextBaseline) {
                Image(systemName: c.icon).foregroundStyle(.secondary).frame(width: 16).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 1) {
                    Text(c.title)
                    if let detail = c.detail { Text(detail).font(.caption).foregroundStyle(.secondary) }
                }
                Spacer()
                if on { Image(systemName: "checkmark").foregroundStyle(Color.brand).accessibilityHidden(true) }
            }
            .padding(.vertical, 5)
            .padding(.horizontal, 8)
            .background(
                RoundedRectangle(cornerRadius: 6, style: .continuous).fill(
                    highlighted ? AnyShapeStyle(.primary.opacity(0.08)) : AnyShapeStyle(.clear))
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on || (end == .to && highlighted) ? .isSelected : [])
    }

    private func move(_ by: Int, of count: Int) -> KeyPress.Result {
        guard count > 0 else { return .ignored }
        highlighted = (highlighted + by + count) % count
        return .handled
    }
}
