import SwiftUI

extension View {
    func importReview(_ importer: Importer) -> some View { modifier(AsksBeforeImport(importer: importer)) }
}

private struct AsksBeforeImport: ViewModifier {
    let importer: Importer
    @State private var window: NSWindow?

    func body(content: Content) -> some View {
        content
            .sheet(item: Binding(get: { importer.review }, set: { if $0 == nil { importer.cancel() } })) {
                ImportReviewSheet(review: $0, importer: importer)
            }
            .background(WindowReader { if window !== $0 { window = $0 } })
            .onReceive(NotificationCenter.default.publisher(for: NSWindow.willCloseNotification)) { n in
                if let window, n.object as? NSWindow === window { importer.cancel() }
            }
    }
}

struct ImportReviewSheet: View {
    let review: ImportReview
    let importer: Importer
    @AccessibilityFocusState private var isTitleFocused: Bool

    private var removes: Bool { review.preview.groups.contains { $0.kind == "removed" } }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(review.preview.title)
                .font(.title2.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
                .accessibilityFocused($isTitleFocused)
                .padding([.horizontal, .top], 20)
                .padding(.bottom, 12)
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    ForEach(review.preview.groups, id: \.self) { ImportGroupView(group: $0) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 20)
                .padding(.bottom, 16)
            }
            .id(review.preview.review)
            .frame(maxHeight: 380)
            Divider()
            VStack(alignment: .leading, spacing: 10) {
                if let error = review.error {
                    Text(error)
                        .foregroundStyle(Color.bad)
                        .fixedSize(horizontal: false, vertical: true)
                        .announced(error)
                }
                HStack {
                    Spacer()
                    Button(L("Cancel")) { importer.cancel() }.keyboardShortcut(.cancelAction)
                    Button(review.isSaving ? L("Saving…") : review.preview.action) { Task { await importer.confirm() } }
                        .keyboardShortcut(removes ? nil : .defaultAction)
                }
                .disabled(review.isSaving)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 14)
        }
        .frame(width: 420)
        .interactiveDismissDisabled(review.isSaving)
        .onAppear { isTitleFocused = true }
    }
}

private struct ImportGroupView: View {
    let group: ImportGroup

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(group.title)
                .font(.headline)
                .foregroundStyle(group.kind == "removed" ? Color.bad : .primary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            if group.classes.isEmpty, let text = group.text { Hint(text) }
            ForEach(Array(group.classes.enumerated()), id: \.offset) { _, row in
                VStack(alignment: .leading, spacing: 2) {
                    Text(row.name).fixedSize(horizontal: false, vertical: true)
                    Hint(row.placed)
                    if let note = row.note { Hint(note) }
                }
                .accessibilityElement(children: .combine)
            }
        }
    }
}
