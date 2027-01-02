import SwiftUI

extension EnvironmentValues {
    @Entry var startsOpen = false
}

struct StartsList<Badge: View>: View {
    let starts: Starts?
    let rows: [BoardRow]
    let now: Date
    let alone: Bool
    var inset: CGFloat = 0
    var height: CGFloat = 44
    var ground: (BoardRow) -> Color = { _ in .clear }
    var pick: Pick?
    var fold: Binding<Bool?>?
    @ViewBuilder let badge: (BoardRow) -> Badge
    @State private var toggled: Bool?
    @Environment(\.startsOpen) private var startsOpen
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    struct Pick {
        let svc: String?
        let help: (BoardRow) -> String
        let choose: (BoardRow) -> Void
    }

    private var open: Bool { (fold?.wrappedValue ?? toggled) ?? startsOpen }

    var body: some View {
        if let starts, let words = starts.at(now), !rows.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                if let note = starts.note {
                    line
                    Text(note).font(.system(size: 13)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, inset).padding(.vertical, 8)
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
                                start(row, NearbyBoard.spokenStart(row, heading: starts.heading, day: day.label))
                            }
                        }
                    }
                    .transition(reduceMotion ? .identity : .opacity)
                }
            }
            .clipped()
        }
    }

    private var line: some View { Rectangle().fill(.primary.opacity(0.08)).frame(height: 1) }

    private func more(_ title: String) -> some View {
        VStack(spacing: 0) {
            line
            Button {
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.22)) { (fold ?? $toggled).wrappedValue = !open }
            } label: {
                HStack(spacing: 8) {
                    Text(title).font(.system(size: 13, weight: .semibold)).fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold)).foregroundStyle(.secondary)
                        .rotationEffect(.degrees(open ? 90 : 0))
                        .accessibilityHidden(true)
                }
                .padding(.horizontal, inset)
                .frame(minHeight: max(height, 36))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(open ? L("Expanded") : L("Collapsed"))
        }
    }

    private func heading(_ title: String, _ day: String) -> some View {
        HStack(spacing: 8) {
            ForEach([title, day], id: \.self) { words in
                Text(words.uppercased(with: Lang.locale)).font(Font(NearbyLayout.heading())).tracking(NearbyLayout.headingTracking)
                if words == title { Spacer(minLength: 0) }
            }
        }
        .foregroundStyle(.secondary)
        .padding(.horizontal, inset)
        .padding(.top, 6)
        .padding(.bottom, 2)
        .accessibilityHidden(true)
    }

    @ViewBuilder private func start(_ row: BoardRow, _ spoken: String) -> some View {
        let words = HStack(spacing: NearbyLayout.destGap) {
            badge(row)
            NearbyBoard.destination(row, width: 0).font(Font(NearbyLayout.words())).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(row.resumes.map(campusTime) ?? "").font(.system(size: 13, weight: .semibold)).monospacedDigit().fixedSize()
        }
        .padding(.horizontal, inset)
        .frame(minHeight: height)
        .background(ground(row))
        .contentShape(Rectangle())
        if let pick {
            Button {
                pick.choose(row)
            } label: {
                words
            }
            .buttonStyle(.plain)
            .help(pick.help(row))
            .accessibilityLabel(spoken)
            .accessibilityAddTraits(pick.svc == row.svc ? .isSelected : [])
        } else {
            words.accessibilityElement(children: .ignore).accessibilityLabel(spoken)
        }
    }
}
