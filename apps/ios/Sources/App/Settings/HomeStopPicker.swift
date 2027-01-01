import SwiftUI

struct HomeStopPicker: View {
    let groups: [[HomeStop]]
    let chosen: String?
    let onPick: (String) -> Void
    @State private var query = ""
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let found = HomeStop.find(query, in: groups)
        NavigationStack {
            ScrollViewReader { list in
                List {
                    Section {
                    } footer: {
                        Text(L("Stops shown together are across the road from each other. Your trip may use either one."))
                            .font(.footnote)
                            .foregroundStyle(Color.muted)
                    }
                    ForEach(found, id: \.first?.code) { group in
                        Section { ForEach(group, id: \.code) { row($0).id($0.code) } }
                    }
                    if found.isEmpty {
                        Section { Text(L("No stop by that name")).foregroundStyle(Color.muted).listRowBackground(Color.surface) }
                    }
                    if chosen != nil, query.isEmpty {
                        Section {
                            Button(L("Remove home stop"), role: .destructive) { pick("") }.listRowBackground(Color.surface)
                        }
                    }
                }
                .onAppear { if let chosen { list.scrollTo(chosen, anchor: .center) } }
            }
            .listStyle(.insetGrouped)
            .listSectionSpacing(.compact)
            .contentMargins(.top, 0, for: .scrollContent)
            .scrollContentBackground(.hidden)
            .scrollDismissesKeyboard(.immediately)
            .background(Color.page)
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: L("Search stops"))
            .autocorrectionDisabled()
            .navigationTitle(L("Choose your home stop"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L("Cancel")) { dismiss() } } }
        }
    }

    private func pick(_ code: String) {
        onPick(code)
        dismiss()
    }

    private func row(_ stop: HomeStop) -> some View {
        Button {
            pick(stop.code)
        } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(stop.name).foregroundStyle(Color.ink)
                    if let short = stop.short { Text(short).font(.footnote).foregroundStyle(Color.muted) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if stop.code == chosen { Image(systemName: "checkmark").font(.body.weight(.semibold)).foregroundStyle(Color.brand) }
            }
            .contentShape(Rectangle())
        }
        .listRowBackground(Color.surface)
        .accessibilityLabel(stop.spoken)
        .accessibilityAddTraits(stop.code == chosen ? .isSelected : [])
        .accessibilityIdentifier("stop.\(stop.code)")
    }
}

struct NearestStopButton: View {
    static let answer = "home.nearest.answer"
    let text: String?
    let stuck: Bool
    let find: () async -> Void
    let search: () -> Void

    var body: some View {
        if Locator.shared.allowed {
            Button(L("Pick the stop nearest me")) { Task { await find() } }
                .font(.subheadline.weight(.semibold))
                .frame(minHeight: 44)
                .accessibilityIdentifier("home.nearest")
        }
        if let text {
            VStack(alignment: .leading, spacing: 6) {
                SettingsHint(text).announced(text)
                if stuck {
                    Button(L("Search for your stop"), action: search)
                        .font(.subheadline.weight(.semibold))
                        .frame(minHeight: 44)
                        .accessibilityIdentifier("home.search")
                }
            }
            .id(Self.answer)
        }
    }
}
