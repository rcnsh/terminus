import SwiftUI

struct NowSearch: View {
    let choosingTo: Bool
    let close: () -> Void
    @State var editingFrom: Bool
    @State var origin: Target?
    @Environment(AppModel.self) private var app
    @Environment(\.inks) private var inks
    @State private var locator = Locator.shared
    @State private var query = ""
    @State private var destinationQuery = ""
    @FocusState private var focused: Bool

    var body: some View {
        let q = query.trimmingCharacters(in: .whitespaces)
        let saved = app.places.filter { q.isEmpty || $0.label.localizedCaseInsensitiveContains(q) }
        VStack(alignment: .leading, spacing: 0) {
            VStack(spacing: 0) {
                if !editingFrom { endpoint(L("From"), name: app.originName(origin)) }
                HStack(spacing: 8) {
                    Text(editingFrom ? L("From") : L("To")).font(.subheadline.weight(.semibold)).foregroundStyle(inks.accent)
                    TextField(text: $query, prompt: Text(L("Stop, building or room")).foregroundStyle(inks.muted)) {
                        Text(editingFrom ? L("From") : L("To"))
                    }
                    .focused($focused)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.search)
                    .onSubmit {
                        if let first = saved.first, !q.isEmpty {
                            choose(.place(key: first.key))
                        } else if let first = rankDestinations(app.destinations, q).first {
                            pick(first)
                        }
                    }
                    .accessibilityIdentifier("search.field")
                    if !query.isEmpty {
                        Button {
                            query = ""
                        } label: {
                            Image(systemName: "xmark.circle.fill").foregroundStyle(inks.muted)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(L("Clear"))
                    }
                }
                .frame(minHeight: 48)
                if editingFrom { endpoint(L("To"), name: destinationLabel) }
            }
            .padding(.horizontal, 14)
            .background(inks.pane, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(inks.line))

            if editingFrom, q.isEmpty, locator.denied { LocationLine() }
            if editingFrom, q.isEmpty, origin != nil {
                Button(L("Automatic · %@", app.originName(nil))) { choose(nil) }
                    .font(.subheadline.weight(.semibold)).foregroundStyle(inks.accent)
                    .frame(minHeight: 44)
            }
            if !saved.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(saved, id: \.key) { place in
                            NowChip(label: place.label, selected: false) { choose(.place(key: place.key)) }
                        }
                    }.padding(.vertical, 6)
                }
                .accessibilityLabel(L("Favourites"))
            }
            if !q.isEmpty { results(q, hasSaved: !saved.isEmpty) }
        }
        .onAppear {
            app.loadDestinations()
            focused = true
        }
    }

    private func endpoint(_ prompt: String, name: String) -> some View {
        Button {
            switchEnd()
        } label: {
            HStack(spacing: 8) {
                Text(prompt).foregroundStyle(inks.muted)
                Text(name).lineLimit(1)
                Spacer()
                Image(systemName: "pencil").foregroundStyle(inks.muted)
            }
            .font(.subheadline.weight(.semibold))
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(editingFrom ? "search.to" : "search.from")
        .overlay(alignment: editingFrom ? .top : .bottom) { Rectangle().fill(inks.line).frame(height: 1) }
    }

    private var destinationLabel: String {
        if !destinationQuery.isEmpty { return destinationQuery }
        if !choosingTo, let label = app.endpointName(app.target == .plan ? app.answer?.origin?.trip?.to : app.target) { return label }
        return L("Choose destination")
    }

    private func switchEnd() {
        if !editingFrom { destinationQuery = query }
        query = editingFrom ? destinationQuery : ""
        editingFrom.toggle()
        focused = true
    }

    @ViewBuilder private func results(_ q: String, hasSaved: Bool) -> some View {
        let matches = rankDestinations(app.destinations, q)
        if matches.isEmpty && !app.destinations.isEmpty && !hasSaved {
            Text(L("No stop, building or room by that name")).foregroundStyle(inks.muted).padding(.vertical, 12)
        }
        VStack(alignment: .leading, spacing: 0) {
            ForEach(SearchRank.headed(matches, kind: \.kind), id: \.heading) { section in
                SectionLabel(group(section.heading), color: inks.muted).padding(.top, 14).padding(.bottom, 4)
                ForEach(section.rows, id: \.kindCode) { d in
                    Button {
                        pick(d)
                    } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(d.label)
                            Text(meta(d)).font(.footnote).foregroundStyle(inks.muted)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.vertical, 10)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("result.\(d.kindCode)")
                    Rectangle().fill(inks.line).frame(height: 1)
                }
            }
        }
    }

    private func pick(_ d: Destination) {
        choose(.code(d.code, label: d.kind == "stop" || d.kind == "landmark" ? d.label : d.code))
    }

    private func choose(_ endpoint: Target?) {
        if editingFrom {
            origin = endpoint
            if choosingTo || !destinationQuery.isEmpty {
                switchEnd()
                return
            }
            app.startFrom(origin)
        } else if let endpoint {
            app.select(endpoint, search: SearchOptions(origin: origin, arriveBy: app.search.arriveBy))
        }
        focused = false
        close()
    }

    private func group(_ kind: String) -> String {
        switch kind {
        case "stop": L("Stops")
        case "landmark": L("Food & places")
        case "building": L("Buildings")
        case "places": L("Places")
        default: L("Rooms")
        }
    }

    private func stopName(_ code: String) -> String {
        app.destinations.first { $0.kind == "stop" && $0.code == code }?.label ?? code
    }

    private func meta(_ d: Destination) -> String {
        switch d.kind {
        case "stop": return L("Bus stop")
        case "landmark":
            return [d.detail, L("%@ stop", d.stops.map(stopName).joined(separator: L(" or ")))].compactMap { $0 }.joined(separator: " · ")
        default:
            let speed = app.answer?.walkSpeedMs ?? 1.3
            var s = d.label != d.code ? "\(d.code) · " : ""
            s += L("%@ stop", stopName(d.stopCode))
            if let m = d.walkM { s += L(", %@ min walk", "\(max(1, Int((Double(m) / speed / 60).rounded())))") }
            return s
        }
    }
}

extension Destination {
    var kindCode: String { "\(kind):\(code)" }
}

extension AppModel {
    func endpointName(_ endpoint: Target?) -> String? {
        switch endpoint {
        case .code(_, let label): label
        case .place(let key): places.first { $0.key == key }?.label
        default: nil
        }
    }

    func originName(_ origin: Target?) -> String {
        endpointName(origin) ?? (search.origin == nil ? answer?.searchFrom : nil) ?? plan?.searchFrom ?? L("Choose start")
    }
}
