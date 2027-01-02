import SwiftUI

struct TodayPart: View {
    let day: DayPlan
    let top: CGFloat
    @Environment(AppModel.self) private var app
    @State private var turned = 0

    private struct Wait: Equatable {
        let turns: [Date]
        let after: Int
    }

    var body: some View {
        let wait = Wait(turns: app.todayTurns, after: turned)
        DayTimeline(day: day, old: app.todayIsOld(at: ServerClock.now), top: top)
            .task(id: wait) {
                guard let next = wait.turns.first(where: { $0 > .now }) else { return }
                guard (try? await Task.sleep(for: .seconds(next.timeIntervalSinceNow))) != nil else { return }
                turned += 1
            }
    }
}

struct DayTimeline: View {
    let day: DayPlan
    let old: Bool
    let top: CGFloat
    @Environment(AppModel.self) private var app

    var body: some View {
        let removed = app.removed
        if !day.items.isEmpty || removed != nil {
            VStack(alignment: .leading, spacing: 0) {
                SectionLabel(L("Today")).padding(.bottom, 6)
                ForEach(rows(with: removed)) { row in
                    switch row {
                    case .note(let note): RemovedRow(note: note)
                    case .item(let item):
                        SwipeAway(allowed: item.removable, onRemove: { app.removeFromToday(item) }) {
                            DayRow(item: item, old: old) {
                                if item.removable {
                                    Button {
                                        app.removeFromToday(item)
                                    } label: {
                                        Image(systemName: "xmark")
                                            .font(.system(size: 13, weight: .semibold))
                                            .foregroundStyle(Color.muted)
                                            .frame(width: 44, height: 44)
                                            .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityLabel(L("Remove %@ from today", shortName(item)))
                                    .accessibilityIdentifier("remove.\(item.key)")
                                } else if let choose = item.choose {
                                    ChooseStopRow(choose: choose, title: item.title)
                                }
                            }
                        }
                        .accessibilityActions {
                            if item.removable {
                                Button(L("Remove %@ from today", shortName(item))) { app.removeFromToday(item) }
                            }
                        }
                        .transition(app.undoing.contains(item.key) ? .swap : .leaving)
                    }
                }
            }
            .padding(.top, top)
            .animation(.snappy, value: day.items.map(\.key))
        }
    }

    private enum Row: Identifiable {
        case item(DayPlan.Item)
        case note(AppModel.Removed)

        var id: String {
            switch self {
            case .item(let item): item.key
            case .note(let note): "removed \(note.item.key)"
            }
        }
    }

    private func rows(with removed: AppModel.Removed?) -> [Row] {
        var rows = day.items.map(Row.item)
        if let n = removed {
            let at = n.before.flatMap { b in day.items.firstIndex { $0.key == b } } ?? min(n.at, rows.count)
            rows.insert(.note(n), at: at)
        }
        return rows
    }
}

extension AnyTransition {
    fileprivate static var swap: AnyTransition { .asymmetric(insertion: .opacity.animation(Motion.out(210, after: 90)), removal: .leaving) }
    fileprivate static var leaving: AnyTransition { .asymmetric(insertion: .opacity, removal: .opacity.animation(Motion.out(90))) }
}

func shortName(_ item: DayPlan.Item) -> String {
    item.kind == "home" ? L("The trip home") : (item.label.components(separatedBy: " @ ").first ?? item.label)
}

private struct DayRow<End: View>: View {
    let item: DayPlan.Item
    let old: Bool
    @ViewBuilder var end: End
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .subheadline) private var timeWidth: CGFloat = 72

    var body: some View {
        let past = item.status == "done" || item.status == "skipped"
        let current = item.status == "next" || item.status == "now"
        let ink = past || old ? Color.muted : Color.ink
        let isUnder = item.choose != nil && typeSize.isAccessibilitySize
        HStack(alignment: .center, spacing: 0) {
            HStack(alignment: .top, spacing: 8) {
                Text(item.starts.map(campusTime) ?? "")
                    .font(.subheadline.weight(current ? .semibold : .regular))
                    .foregroundStyle(ink)
                    .frame(minWidth: timeWidth, alignment: .leading)
                VStack(alignment: .leading, spacing: 2) {
                    Text(item.title)
                        .fontWeight(current ? .semibold : .regular)
                        .foregroundStyle(ink)
                        .strikethrough(item.status == "skipped")
                    if item.arrived, let line = item.line {
                        HStack(alignment: .firstTextBaseline, spacing: 4) {
                            Image(systemName: "checkmark.circle.fill").accessibilityHidden(true)
                            Text(line)
                        }
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Color.good)
                    } else if let sub = subline {
                        Text(sub).font(.footnote).foregroundStyle(Color.muted)
                    }
                    if isUnder { end }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.vertical, 6)
            .accessibilityElement(children: isUnder ? .contain : .combine)
            if !isUnder { end }
        }
        .frame(minHeight: 48)
        .animation(nil, value: old)
    }

    private var subline: String? { item.status == "done" ? nil : item.line }
}

private struct RemovedRow: View {
    let note: AppModel.Removed
    @Environment(AppModel.self) private var app
    @Environment(\.accessibilityReduceMotion) private var still
    @ScaledMetric(relativeTo: .subheadline) private var timeWidth: CGFloat = 72

    var body: some View {
        let text = note.failed ? L("Couldn't remove it. Check your connection.") : L("%@ removed from today", shortName(note.item))
        HStack(spacing: 0) {
            HStack(alignment: .top, spacing: 8) {
                Text(note.item.starts.map(campusTime) ?? "").font(.subheadline).foregroundStyle(Color.muted).frame(
                    minWidth: timeWidth, alignment: .leading)
                Text(text).foregroundStyle(note.failed ? Color.bad : Color.muted).frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.vertical, 6)
            if !note.failed {
                Button(L("Undo")) { app.undoRemove() }
                    .font(.body.weight(.semibold))
                    .frame(minHeight: 44)
                    .padding(.leading, 8)
                    .accessibilityIdentifier("undo")
            }
        }
        .frame(minHeight: 48)
        .announced(text)
        .task(id: note.id) {
            guard (try? await Task.sleep(for: .seconds(20))) != nil else { return }
            withAnimation(still ? .easeOut(duration: 0.15) : .snappy(duration: 0.22)) { app.dismissRemoved(note) }
        }
        .transition(.swap)
    }
}

private struct SwipeAway<Content: View>: View {
    let allowed: Bool
    let onRemove: () -> Void
    @ViewBuilder var content: Content
    @State private var dx: CGFloat = 0
    @State private var width: CGFloat = 1
    @Environment(\.accessibilityReduceMotion) private var still
    private var reach: CGFloat { min(140, width * 0.4) }
    private var armed: Bool { abs(dx) > reach }

    var body: some View {
        content
            .padding(allowed ? .leading : .horizontal, 8)
            .background(dx == 0 ? Color.page : Color.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .shadow(color: .black.opacity(dx == 0 ? 0 : 0.12), radius: 3, y: 1)
            .offset(x: dx)
            .background {
                if dx != 0 {
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(armed ? Color.bad.opacity(0.18) : Color.surface2)
                        .overlay(alignment: dx > 0 ? .leading : .trailing) {
                            Image(systemName: "trash")
                                .foregroundStyle(armed ? Color.bad : Color.muted)
                                .scaleEffect(armed ? 1.15 : 1)
                                .padding(.horizontal, 20)
                        }
                        .accessibilityHidden(true)
                }
            }
            .padding(.horizontal, -8)
            .onGeometryChange(for: CGFloat.self) {
                $0.size.width
            } action: {
                width = $0
            }
            .simultaneousGesture(
                DragGesture(minimumDistance: 20)
                    .onChanged { v in
                        guard allowed, abs(v.translation.width) > abs(v.translation.height) else { return }
                        dx = v.translation.width
                    }
                    .onEnded { v in
                        guard dx != 0 else { return }
                        let speed = v.velocity.width
                        let heading = dx + Fling.project(speed)
                        let sideways =
                            abs(v.velocity.width) > abs(v.velocity.height) && abs(v.translation.width) > abs(v.translation.height)
                        if allowed && (armed || sideways) && abs(heading) > reach && (heading > 0) == (dx > 0) {
                            let out = dx > 0 ? width : -width
                            withAnimation(still ? nil : Fling.spring(speed: speed, from: dx, to: out)) {
                                dx = out
                            } completion: {
                                onRemove()
                            }
                        } else {
                            withAnimation(still ? nil : Fling.spring(speed: speed, from: dx, to: 0)) { dx = 0 }
                        }
                    }
            )
            .sensoryFeedback(.impact(weight: .light), trigger: armed)
    }
}
