import AppKit
import SwiftUI

struct DataSourcesSheet: View {
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(L("Data sources")).font(.headline)
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(DataSource.all.enumerated()), id: \.element.name) { i, source in
                    if i > 0 { Divider() }
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: source.name)
                            Hint(source.what)
                        }
                        Spacer()
                        if let url = source.url.flatMap(URL.init(string:)) {
                            Button(L("Website")) { NSWorkspace.shared.open(url) }
                                .help(url.absoluteString)
                                .accessibilityLabel(Text(verbatim: "\(L("Website")), \(source.name)"))
                        }
                    }
                    .padding(.vertical, 8)
                }
            }
            Text(DataSource.usePolicy).font(.callout).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            HStack {
                Spacer()
                Button(L("Done")) { dismiss() }.keyboardShortcut(.defaultAction)
            }
        }
        .padding(16)
        .frame(width: 440)
        .onExitCommand { dismiss() }
    }
}
