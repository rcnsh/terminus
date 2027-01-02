import SwiftUI

struct StartsList<Badge: View>: View {
    let starts: Starts?
    let rows: [BoardRow]
    let now: Date
    let alone: Bool
    var inset = NearbyColumns.inset
    var picked: Picked?
    var hint: (String) -> String = { L("See the %@ line", $0) }
    var rowID: (String) -> String = { "start-\($0)" }
    @ViewBuilder let badge: (BoardRow) -> Badge
    let onRow: (BoardRow) -> Void
    @State private var open = false
    @ScaledMetric(relativeTo: .body) private var percent: CGFloat = 100
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var scale: CGFloat { percent / 100 }

    struct Picked {
        let svc: String?
        let hex: (BoardRow) -> String
    }

    var body: some View {
        if let starts, let words = starts.at(now), !rows.isEmpty {
            VStack(spacing: 0) {
                if let note = starts.note {
                    line
                    Text(note).font(.system(size: 14.5 * scale)).foregroundStyle(Color.muted)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, inset)
                        .padding(.vertical, 12)
                        .accessibilityIdentifier("starts.note")
                }
                if !alone { more(words.title) }
                if alone || open {
                    ForEach(Array(words.days.enumerated()), id: \.offset) { i, day in
                        let mine = rows.filter { words.day(of: $0) == day }
                        if !mine.isEmpty {
                            if i > 0 { line }
                            heading(starts.heading, day.label)
                            ForEach(Array(mine.enumerated()), id: \.offset) { j, row in
                                if j > 0 { line }
                                start(row, NearbyCells.spokenStart(row, heading: starts.heading, day: day.label))
                            }
                        }
                    }
                    .transition(reduceMotion ? .identity : .opacity)
                }
            }
            .clipped()
        }
    }

    private var line: some View { Rectangle().fill(Color.line).frame(height: 1) }

    private func more(_ title: String) -> some View {
        VStack(spacing: 0) {
            line
            Button {
                withAnimation(reduceMotion ? nil : Motion.drawer(280)) { open.toggle() }
            } label: {
                HStack(spacing: 8) {
                    Text(title).font(.system(size: 14.5 * scale, weight: .semibold)).multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    FoldArrow(open: open)
                }
                .padding(.horizontal, inset)
                .padding(.vertical, 6)
                .frame(minHeight: 52)
                .contentShape(Rectangle())
            }
            .buttonStyle(BusRowPress())
            .accessibilityValue(open ? L("Expanded") : L("Collapsed"))
            .accessibilityIdentifier("starts.more")
        }
    }

    private func heading(_ title: String, _ day: String) -> some View {
        let label = { (words: String) in
            Text(words).font(.system(size: 10.5 * scale, weight: .semibold)).textCase(.uppercase).tracking(0.63 * scale)
        }
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
                label(title).fixedSize()
                Spacer(minLength: 0)
                label(day).fixedSize()
            }
            VStack(alignment: .leading, spacing: 2) {
                label(title)
                label(day)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .foregroundStyle(Color.muted)
        .padding(.horizontal, inset)
        .padding(.top, 8)
        .padding(.bottom, 2)
        .accessibilityRepresentation { EmptyView() }
    }

    private func start(_ row: BoardRow, _ spoken: String) -> some View {
        let isPicked = picked.map { $0.svc == row.svc } ?? false
        let ground = isPicked ? Color(rgb: picked.flatMap { hexRGB($0.hex(row)) } ?? 0x8A939C).opacity(0.16) : .clear
        let time = row.resumes.map { time in
            Text(verbatim: campusTime(time)).font(.system(size: 15 * scale, weight: .semibold).monospacedDigit()).fixedSize()
        }
        return Button {
            onRow(row)
        } label: {
            HStack(spacing: NearbyColumns.toDest) {
                badge(row)
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) {
                        dest(row).fixedSize()
                        Spacer(minLength: 0)
                        time
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        dest(row).fixedSize(horizontal: false, vertical: true)
                        time
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, inset)
            .padding(.vertical, 6)
            .frame(minHeight: 52)
            .background(ground)
            .contentShape(Rectangle())
        }
        .buttonStyle(BusRowPress())
        .disabled(row.paid)
        .accessibilityRepresentation { Button(spoken) { onRow(row) }.disabled(row.paid) }
        .accessibilityHint(row.paid ? "" : hint(row.svc))
        .accessibilityAddTraits(isPicked ? .isSelected : [])
        .accessibilityIdentifier(rowID(row.svc))
    }

    private func dest(_ row: BoardRow) -> Text {
        let d = NearbyCells.dest(row)
        let plain = { (s: String) in s.replacingOccurrences(of: "\u{00A0}", with: " ") }
        var place = AttributedString(plain(d.place ?? ""))
        place.foregroundColor = Color.ink
        place.font = .system(size: 14.5 * scale, weight: .semibold)
        return Text(AttributedString(plain(d.before)) + place + AttributedString(plain(d.after)))
            .font(.system(size: 14.5 * scale)).foregroundStyle(Color.muted)
    }
}

struct FoldArrow: View {
    let open: Bool

    var body: some View {
        Image(systemName: "chevron.right")
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(Color.muted)
            .rotationEffect(.degrees(open ? -90 : 90))
            .accessibilityHidden(true)
    }
}
