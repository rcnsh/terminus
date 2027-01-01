import SwiftUI

struct NearbyList: View {
    let now: Date
    @Environment(WatchModel.self) private var model

    var body: some View {
        if let stops = model.nearby {
            let shown = stops.map { $0.aged(got: model.nearbyAt, now: now) }
            let boards = shown.map { $0.board.split(at: now) }
            let cells = boards.map { $0.running.map { ($0, NearbyCells.cells($0)) } }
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
                        let stopped = boards[i].stopped
                        if !s.available {
                            Text(L("No live data")).font(.footnote).foregroundStyle(Color.muted)
                        } else if cells[i].isEmpty, stopped.isEmpty || s.starts == nil {
                            Text(L("No buses due")).font(.footnote).foregroundStyle(Color.muted)
                        }
                        ForEach(Array(cells[i].enumerated()), id: \.offset) { _, line in Row(row: line.0, cells: line.1) }
                        Later(starts: s.starts, rows: stopped, now: now, alone: cells[i].isEmpty)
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

    private struct Later: View {
        let starts: Starts?
        let rows: [BoardRow]
        let now: Date
        let alone: Bool
        @State private var open = false
        @Environment(\.accessibilityReduceMotion) private var reduceMotion

        var body: some View {
            if let starts, let words = starts.at(now), !rows.isEmpty {
                if let note = starts.note { Text(note).font(.footnote).foregroundStyle(Color.muted) }
                if !alone {
                    Button {
                        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.25)) { open.toggle() }
                    } label: {
                        HStack(spacing: 6) {
                            Text(words.title).font(.footnote.weight(.semibold)).multilineTextAlignment(.leading)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(Color.muted)
                                .rotationEffect(.degrees(open ? 90 : 0))
                                .accessibilityHidden(true)
                        }
                        .frame(minHeight: 38)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityValue(open ? L("Expanded") : L("Collapsed"))
                    .accessibilityIdentifier("starts.more")
                }
                if alone || open {
                    ForEach(words.days, id: \.self) { day in
                        let mine = rows.filter { words.day(of: $0) == day }
                        if !mine.isEmpty {
                            ViewThatFits(in: .horizontal) {
                                Text(verbatim: "\(starts.heading) · \(day.label)").fixedSize()
                                VStack(alignment: .leading, spacing: 0) {
                                    Text(starts.heading)
                                    Text(day.label)
                                }
                            }
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(Color.muted)
                            .accessibilityHidden(true)
                            ForEach(Array(mine.enumerated()), id: \.offset) { _, row in
                                Start(row: row)
                                    .accessibilityElement(children: .ignore)
                                    .accessibilityLabel(NearbyCells.spokenStart(row, heading: starts.heading, day: day.label))
                            }
                        }
                    }
                }
            }
        }
    }

    private struct Start: View {
        let row: BoardRow

        var body: some View {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 6) {
                    badge
                    dest.fixedSize()
                    Spacer(minLength: 0)
                    time
                }
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        badge
                        Spacer(minLength: 0)
                        time
                    }
                    dest
                }
            }
            .padding(.vertical, 2)
        }

        private var badge: some View { BusBadge(svc: row.svc, color: row.color, size: 13, paid: row.paid, even: true) }

        private var dest: some View {
            Text(NearbyCells.destText(row)).font(.caption2).foregroundStyle(Color.muted).lineLimit(2)
        }

        private var time: some View {
            Text(row.resumes.map(campusTime) ?? "").font(.footnote.weight(.semibold)).monospacedDigit().lineLimit(1).fixedSize()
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
