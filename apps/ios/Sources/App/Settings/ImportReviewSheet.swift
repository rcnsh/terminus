import SwiftUI

extension View {
    func importReview(_ importer: Importer) -> some View {
        let question = importer.review?.id
        let asked = Binding(
            get: { importer.review },
            set: { if $0 == nil, let question, question == importer.review?.id { importer.cancel() } })
        return sheet(item: asked) { review in
            ImportReviewSheet(review: review, importer: importer).centredSheet()
        }
    }
}

private struct ImportReviewSheet: View {
    let review: ImportReview
    let importer: Importer
    @AccessibilityFocusState private var isTitleFocused: Bool

    var body: some View {
        NavigationStack {
            ScrollViewReader { scroll in
                classes.onChange(of: review.error) { _, error in
                    if error != nil { scroll.scrollTo(Self.errorID) }
                }
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L("Cancel")) { importer.cancel() }
                        .disabled(review.isSaving)
                        .accessibilityIdentifier("import.cancel")
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(review.isSaving ? L("Saving…") : review.preview.action) { Task { await importer.confirm() } }
                        .disabled(review.isSaving)
                        .accessibilityIdentifier("import.confirm")
                }
            }
        }
        .interactiveDismissDisabled(review.isSaving)
        .onAppear { isTitleFocused = true }
        .accessibilityAction(.escape) { importer.cancel() }
    }

    private static let errorID = "import.error"

    private var classes: some View {
        List {
            Section {
                Text(review.preview.title)
                    .font(.title2.bold())
                    .foregroundStyle(Color.ink)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityFocused($isTitleFocused)
                    .accessibilityIdentifier("import.title")
                    .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 0, trailing: 4))
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
                if let error = review.error {
                    Text(error)
                        .font(.subheadline)
                        .foregroundStyle(Color.bad)
                        .fixedSize(horizontal: false, vertical: true)
                        .announced(error)
                        .accessibilityIdentifier(Self.errorID)
                        .listRowInsets(EdgeInsets(top: 8, leading: 4, bottom: 12, trailing: 4))
                        .listRowBackground(Color.clear)
                        .id(Self.errorID)
                }
            }
            ForEach(review.preview.groups, id: \.self) { ImportGroupSection(group: $0) }
        }
        .id(review.preview.review)
        .scrollContentBackground(.hidden)
        .background(Color.page)
    }
}

private struct ImportGroupSection: View {
    let group: ImportGroup

    var body: some View {
        Section {
            if group.classes.isEmpty, let text = group.text { SettingsHint(text).listRowBackground(Color.surface) }
            ForEach(Array(group.classes.enumerated()), id: \.offset) { _, row in
                VStack(alignment: .leading, spacing: 3) {
                    Text(row.name).font(.body.weight(.semibold)).foregroundStyle(Color.ink)
                    SettingsHint(row.placed)
                    if let note = row.note { SettingsHint(note) }
                }
                .accessibilityElement(children: .combine)
                .listRowBackground(Color.surface)
            }
        } header: {
            Text(group.title)
                .font(.headline)
                .foregroundStyle(group.kind == "removed" ? Color.bad : Color.ink)
                .textCase(nil)
                .accessibilityAddTraits(.isHeader)
        }
    }
}
