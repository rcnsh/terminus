import SwiftUI

struct NearbyList: View {
    let now: Date
    @Environment(WatchModel.self) private var model

    var body: some View {
        if let stops = model.nearby {
            let shown = stops.map { $0.aged(got: model.nearbyAt, now: now) }
            let cells = shown.map { s in s.board.filter(\.running).map { ($0, NearbyCells.cells($0)) } }
            VStack(alignment: .leading, spacing: 10) {
                if stops.isEmpty { Text(L("Nothing yet")).foregroundStyle(Color.muted) }
                if let home = model.nearHome {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(home.text).font(.footnote.weight(.semibold))
                        Text(home.why).font(.caption2).foregroundStyle(Color.muted)
                    }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(home.spoken)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("nearby.home")
                }
                if let e = model.error { Text(e).font(.footnote).foregroundStyle(Color.warn) }
                ForEach(Array(shown.enumerated()), id: \.element.id) { i, s in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 4) {
                            Image(systemName: "bus.fill").font(.caption2).foregroundStyle(Color.brand)
                            Text(s.stop.name).font(.headline).lineLimit(2)
                        }
                        .accessibilityElement(children: .combine)
                        .accessibilityAddTraits(.isHeader)
                        if cells[i].isEmpty {
                            Text(s.available ? L("Nothing yet") : L("Offline")).font(.footnote).foregroundStyle(Color.muted)
                        }
                        ForEach(Array(cells[i].enumerated()), id: \.offset) { _, line in Row(row: line.0, cells: line.1) }
                    }
                    .accessibilityIdentifier("nearby.stop.\(s.stop.code)")
                }
                if let foot = NearbyCells.foot(cells.flatMap { $0.map(\.1) }) {
                    Text(foot).font(.caption2).foregroundStyle(Color.muted)
                }
            }
        } else if model.loading || model.error == nil {
            HStack(spacing: 8) {
                ProgressView().frame(width: 20, height: 20)
                Text(L("Checking…")).foregroundStyle(Color.muted)
            }
        } else {
            Text(model.error ?? L("Nothing yet")).font(.footnote).foregroundStyle(Color.warn)
        }
    }

    private struct Row: View {
        let row: BoardRow
        let cells: [NearbyCell]
        @Environment(\.dynamicTypeSize) private var size

        var body: some View {
            Group {
                if size.isAccessibilitySize {
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(alignment: .center, spacing: 6) {
                            BusBadge(svc: row.svc, color: row.color, size: 13, paid: row.paid, even: true)
                            Spacer(minLength: 0)
                            times
                        }
                        dest
                    }
                } else {
                    HStack(alignment: .center, spacing: 6) {
                        BusBadge(svc: row.svc, color: row.color, size: 13, paid: row.paid, even: true)
                        dest.frame(maxWidth: .infinity, alignment: .leading)
                        times
                    }
                }
            }
            .padding(.vertical, 2)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(NearbyCells.spoken(row, cells: cells))
        }

        private var dest: some View {
            Text(NearbyCells.destText(row)).font(.caption2).foregroundStyle(Color.muted).lineLimit(2)
        }

        private var times: some View {
            VStack(alignment: .trailing, spacing: 0) {
                let next = cells[0]
                (Text(next.mark + next.figure).font(.body.weight(.bold)) + Text(next.trail).font(.caption2))
                    .lineLimit(1).fixedSize()
                let then = cells.dropFirst().filter(\.hasBus).map(\.text)
                if !then.isEmpty {
                    Text(then.joined(separator: ", ")).font(.caption2).foregroundStyle(Color.muted).lineLimit(1).fixedSize()
                }
            }
            .monospacedDigit()
        }
    }
}
