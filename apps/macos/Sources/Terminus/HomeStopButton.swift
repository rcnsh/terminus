import SwiftUI

struct HomeStopButton: View {
    let campus: Campus
    let setup: SetupModel
    @Binding var searching: Bool

    var body: some View {
        let chosen = setup.homeStops.first
        let stop = campus.homeStop(chosen)
        Button {
            searching = true
        } label: {
            HStack(spacing: 6) {
                Text(stop?.name ?? chosen ?? L("Choose a stop"))
                Image(systemName: "chevron.down").font(.caption2.weight(.semibold)).foregroundStyle(.secondary).accessibilityHidden(true)
            }
        }
        .accessibilityValue(stop?.spoken ?? "")
        .popover(isPresented: $searching, arrowEdge: .bottom) {
            HomeStopSearch(groups: campus.homeStops, chosen: chosen) {
                setup.setFirstHomeStop($0)
                searching = false
            }
        }
    }
}

struct NearestStopRow: View {
    let campus: Campus
    let setup: SetupModel
    let app: AppModel
    @Binding var searching: Bool

    var body: some View {
        HStack {
            Button(L("Pick the stop nearest me")) { Task { await setup.pickNearestStop(campus) { await app.placeToPickAStop() } } }
                .buttonStyle(.link)
            if let note = setup.nearestNote { Hint(note) }
        }
        if setup.nearestIsStuck {
            Button(L("Search for your stop")) { searching = true }.buttonStyle(.link)
        }
    }
}

struct HomeStopSearch: View {
    let groups: [[HomeStop]]
    let chosen: String?
    let onPick: (String) -> Void
    @State var query = ""
    @State private var highlighted: String?
    @FocusState private var focused: Bool

    var body: some View {
        let found = HomeStop.find(query, in: groups)
        let rows = found.flatMap { $0 }
        VStack(alignment: .leading, spacing: 8) {
            Text(L("Choose your home stop")).font(.headline).accessibilityAddTraits(.isHeader)
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").font(.system(size: 12)).foregroundStyle(.secondary).accessibilityHidden(true)
                TextField(L("Search stops"), text: $query)
                    .textFieldStyle(.plain)
                    .focused($focused)
                    .onChange(of: query) { highlighted = query.isEmpty ? nil : HomeStop.find(query, in: groups).first?.first?.code }
                    .onSubmit { if let highlighted { onPick(highlighted) } }
                    .onKeyPress(.downArrow) { move(1, in: rows) }
                    .onKeyPress(.upArrow) { move(-1, in: rows) }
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
            Hint(L("Stops shown together are across the road from each other. Your trip may use either one."))
            ScrollViewReader { list in
                ScrollView {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(found, id: \.first?.code) { group($0) }
                        if found.isEmpty { Text(L("No stop by that name")).foregroundStyle(.secondary).padding(.vertical, 8) }
                        if chosen != nil, query.isEmpty {
                            Button(L("Remove home stop")) { onPick("") }.buttonStyle(.link).padding(.vertical, 4)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .onAppear { if let chosen { list.scrollTo(chosen, anchor: .center) } }
                .onChange(of: highlighted) { if let highlighted { list.scrollTo(highlighted) } }
            }
        }
        .padding(14)
        .frame(width: 340, height: 420)
        .onAppear { focused = true }
        .task(id: query) {
            guard !query.isEmpty else { return }
            try? await Task.sleep(for: .milliseconds(500))
            guard !Task.isCancelled else { return }
            announce(rows.isEmpty ? L("No stop by that name") : rows.count == 1 ? L("1 result") : L("%@ results", "\(rows.count)"))
        }
    }

    private func group(_ stops: [HomeStop]) -> some View {
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        return VStack(spacing: 0) {
            ForEach(stops, id: \.code) { stop in
                if stop != stops.first { Divider() }
                row(stop).id(stop.code)
            }
        }
        .background(shape.fill(.primary.opacity(0.03)))
        .clipShape(shape)
        .overlay(shape.strokeBorder(.primary.opacity(0.1)))
    }

    private func row(_ stop: HomeStop) -> some View {
        Button {
            onPick(stop.code)
        } label: {
            HStack {
                VStack(alignment: .leading, spacing: 1) {
                    Text(stop.name)
                    if let short = stop.short { Text(short).font(.caption).foregroundStyle(.secondary) }
                }
                Spacer()
                if stop.code == chosen { Image(systemName: "checkmark").foregroundStyle(Color.brand) }
            }
            .padding(.vertical, 6)
            .padding(.horizontal, 10)
            .background(stop.code == highlighted ? AnyShapeStyle(.primary.opacity(0.1)) : AnyShapeStyle(.clear))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(stop.spoken)
        .accessibilityAddTraits(stop.code == chosen ? .isSelected : [])
    }

    private func move(_ by: Int, in rows: [HomeStop]) -> KeyPress.Result {
        guard !rows.isEmpty else { return .ignored }
        let at = rows.firstIndex { $0.code == highlighted }
        highlighted = rows[min(rows.count - 1, max(0, at.map { $0 + by } ?? 0))].code
        return .handled
    }
}
