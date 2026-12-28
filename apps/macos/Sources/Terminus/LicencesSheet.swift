import AppKit
import SwiftUI

struct LicencesSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var chosen: Licence?
    private let folder: URL?
    private let licences: [Licence]

    init(folder: URL? = Licence.folder) {
        self.folder = folder
        licences = Licence.all(in: folder)
        _chosen = State(initialValue: licences.first)
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                List(licences, id: \.self, selection: Binding(get: { chosen }, set: { if let entry = $0 { chosen = entry } })) { entry in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: entry.name)
                        Hint(entry.licence)
                    }
                    .padding(.vertical, 2)
                }
                .frame(width: 210)
                Divider()
                if let chosen { LicenceText(entry: chosen, folder: folder).id(chosen) }
            }
            .frame(maxHeight: .infinity)
            Divider()
            HStack {
                if let chosen, let url = URL(string: chosen.url) {
                    Button(L("Website")) { NSWorkspace.shared.open(url) }.help(chosen.url)
                }
                Spacer()
                Button(L("Done")) { dismiss() }.keyboardShortcut(.defaultAction)
            }
            .padding(12)
        }
        .frame(width: 620, height: 440)
        .onExitCommand { dismiss() }
    }
}

private struct LicenceText: View {
    let entry: Licence
    let folder: URL?
    @State private var paragraphs: [String] = []

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 10) {
                ForEach(Array(paragraphs.enumerated()), id: \.offset) { _, paragraph in
                    Text(verbatim: paragraph).font(.callout).textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
        }
        .onAppear { paragraphs = entry.paragraphs(in: folder) }
    }
}
