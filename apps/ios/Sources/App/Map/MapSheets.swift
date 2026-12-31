import SwiftUI
import UIKit

private let peekRows = 3

private struct ExtraRow: Transition {
    func body(content: Content, phase: TransitionPhase) -> some View {
        content
            .opacity(phase.isIdentity ? 1 : 0)
            .transaction { if phase == .didDisappear, $0.animation != nil { $0.animation = Motion.ease(90) } }
    }
}

let mapSheetFloatsFrom: CGFloat = 700
let mapSheetWidth: CGFloat = 360
let mapSheetGap: CGFloat = 16
private let mapSheetLeaves: CGFloat = 96

extension EnvironmentValues {
    @Entry var mapSheetFloats = false
    @Entry var mapSheetRoom: CGFloat = 600
}

struct SheetSize: Equatable {
    var rows: CGFloat
    var footer: CGFloat
    var whole: CGFloat { rows + footer }

    func rows(withFooter own: CGFloat?) -> CGFloat {
        max(0, rows + footer - (own.map { footer > 0 ? footer : $0 } ?? 0))
    }
}

@MainActor @Observable
final class SheetOnShow {
    static let shared = SheetOnShow()
    var size: SheetSize?
    fileprivate var owner: UUID?
}

struct SheetMoves: Transition {
    let map: MapModel
    let still: Bool
    let wide: Bool

    func body(content: Content, phase: TransitionPhase) -> some View {
        let gone = phase == .didDisappear
        let swaps = gone ? map.sheet != nil : SheetOnShow.shared.size != nil
        let away = !phase.isIdentity && !(phase == .willAppear && swaps)
        let falls = away && !swaps && !still
        content
            .visualEffect { sheet, place in sheet.offset(y: falls ? place.size.height + place.safeAreaInsets.bottom + 24 : 0) }
            .opacity(away && (swaps || still || wide) ? 0 : 1)
            .transaction(value: phase) { if gone, swaps { $0.animation = Motion.ease(90) } }
            .allowsHitTesting(!gone)
            .accessibilityHidden(gone)
    }
}

private struct SheetFrame<Lead: View, Facts: View, Content: View, Footer: View>: View {
    let title: String
    let sub: String?
    let close: () -> Void
    var back: (() -> Void)? = nil
    var handle: ((Bool?) -> Bool)? = nil
    var footerShown = true
    @ViewBuilder let lead: () -> Lead
    @ViewBuilder let facts: () -> Facts
    @ViewBuilder let content: () -> Content
    @ViewBuilder let footer: () -> Footer

    @State private var dragged: CGFloat = 0
    @State private var sheetHeight: CGFloat = 400
    @State private var gone = false
    @State private var flight = 0
    private let lift: CGFloat = 22
    @State private var contentHeight: CGFloat?
    @State private var before = SheetOnShow.shared.size
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.mapSheetFloats) private var floats
    @Environment(\.mapSheetRoom) private var room
    @State private var id = UUID()
    private let onShow = SheetOnShow.shared
    @State private var footerHeight: CGFloat = 69
    @AccessibilityFocusState private var titleFocused: Bool

    private var shape: UnevenRoundedRectangle {
        let bottom: CGFloat = floats ? 20 : 0
        return UnevenRoundedRectangle(
            topLeadingRadius: 20, bottomLeadingRadius: bottom, bottomTrailingRadius: bottom, topTrailingRadius: 20, style: .continuous)
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView(.vertical) {
                scrolled.onGeometryChange(for: CGFloat.self) {
                    $0.size.height
                } action: { height in
                    withAnimation((contentHeight != nil || before != nil) && !reduceMotion ? Motion.drawer(280) : nil) {
                        let first = contentHeight == nil
                        contentHeight = height
                        if first { onShow.owner = id }
                        if onShow.owner == id { onShow.size = size }
                    }
                }
            }
            .scrollBounceBehavior(.basedOnSize)
            .noScrollEdgeEffect()
            .frame(height: rows)
            if footerShown {
                Divider().overlay(Color.line)
                HStack(spacing: 8) { footer() }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                    .onGeometryChange(for: CGFloat.self) {
                        $0.size.height + 1
                    } action: {
                        footerHeight = $0
                    }
            }
        }
        .animation(reduceMotion ? nil : Motion.drawer(280), value: footerShown)
        .modifier(FadesIn(on: before != nil))
        .onChange(of: size) { _, size in
            if onShow.owner == id, !gone { onShow.size = size }
        }
        .clipShape(shape)
        .background {
            shape
                .fill(Color.surface)
                .padding(.bottom, dragged < 0 && !floats ? -lift : 0)
                .shadow(color: .black.opacity(0.16), radius: 12, y: -2)
        }
        .overlay(
            shape.strokeBorder(Color.line, lineWidth: 0.5)
        )
        .mask(alignment: .bottom) {
            let shadow: CGFloat = givesWayTo == nil ? 60 : 0
            shape
                .frame(height: (givesWayTo ?? size.whole) + 2 * shadow)
                .padding(.horizontal, -shadow)
                .offset(y: shadow)
        }
        .onGeometryChange(for: CGFloat.self) {
            $0.size.height
        } action: {
            sheetHeight = $0
        }
        .offset(y: floats ? max(0, dragged) : Fling.rubber(dragged, limit: lift))
        .onAppear {
            titleFocused = true
            gone = false
            dragged = 0
        }
        .onDisappear { gone = true }
    }

    private var size: SheetSize { SheetSize(rows: rows, footer: footerShown ? footerHeight : 0) }

    private var rows: CGFloat {
        min(contentHeight ?? before?.rows(withFooter: footerShown ? footerHeight : nil) ?? 200, maxHeight)
    }

    private var givesWayTo: CGFloat? {
        guard contentHeight != nil, onShow.owner != id, let size = onShow.size else { return nil }
        return size.whole
    }

    private var maxHeight: CGFloat {
        if floats { return max(80, room - (footerShown ? footerHeight : 0)) }
        let h = (UIApplication.shared.connectedScenes.first as? UIWindowScene)?.keyWindow?.bounds.height ?? 800
        return max(120, min(460, h * 0.5, room + 32 - mapSheetLeaves - (footerShown ? footerHeight : 0)))
    }

    private var scrolled: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 0) {
                grabber
                HStack(alignment: .center, spacing: 12) {
                    if let back {
                        Button(action: back) {
                            Image(systemName: "chevron.backward")
                                .font(.system(size: 17, weight: .semibold))
                                .foregroundStyle(Color.ink)
                                .frame(width: 32, height: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(L("Back"))
                        .accessibilityIdentifier("map.sheet.back")
                    }
                    lead()
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: title)
                            .font(.title3.weight(.semibold))
                            .foregroundStyle(Color.ink)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityAddTraits(.isHeader)
                            .accessibilityFocused($titleFocused)
                            .accessibilityIdentifier("map.sheet.title")
                        if let sub {
                            Text(verbatim: sub).font(.subheadline).foregroundStyle(Color.muted)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    Button(action: close) {
                        Image(systemName: "xmark")
                            .font(.system(size: 13, weight: .bold))
                            .foregroundStyle(Color.muted)
                            .frame(width: 30, height: 30)
                            .background(Color.surface2, in: Circle())
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(L("Close"))
                    .accessibilityIdentifier("map.sheet.close")
                }
                .padding(.leading, back == nil ? 16 : 6)
                .padding(.trailing, 6)
                facts().padding(.horizontal, 16).padding(.top, 10)
            }
            .contentShape(Rectangle())
            .gesture(drag)
            content().padding(.top, 12)
            if !footerShown { Spacer().frame(height: 16) }
        }
    }

    private var grabber: some View {
        Capsule()
            .fill(Color.lineStrong.opacity(0.5))
            .frame(width: 36, height: 5)
            .frame(maxWidth: .infinity, minHeight: 20)
            .contentShape(Rectangle())
            .onTapGesture { _ = handle?(nil) }
            .accessibilityHidden(true)
    }

    private var drag: some Gesture {
        DragGesture(minimumDistance: 8)
            .onChanged {
                flight += 1
                dragged = $0.translation.height
            }
            .onEnded { v in
                let d = v.translation.height
                let speed = v.velocity.height
                let flung = v.predictedEndTranslation.height - d > 200
                if d < -24 {
                    _ = handle?(true)
                } else if d > 96 || (d > 24 && flung), handle?(false) != true {
                    if reduceMotion {
                        close()
                        return
                    }
                    let off = sheetHeight + lift
                    flight += 1
                    let mine = flight
                    withAnimation(Fling.spring(speed: speed, from: dragged, to: off)) {
                        dragged = off
                    } completion: {
                        if mine == flight && !gone { close() }
                    }
                    return
                }
                let shownSpeed = Fling.rubberSpeed(speed, at: dragged, limit: lift)
                withAnimation(reduceMotion ? nil : Fling.spring(speed: shownSpeed, from: Fling.rubber(dragged, limit: lift), to: 0)) {
                    dragged = 0
                }
            }
    }
}

extension View {
    @ViewBuilder fileprivate func noScrollEdgeEffect() -> some View {
        if #available(iOS 26.0, *) {
            scrollEdgeEffectHidden(true, for: .all)
        } else {
            self
        }
    }
}

private struct SheetButtonStyle: ButtonStyle {
    var filled = false
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.semibold))
            .lineLimit(1)
            .minimumScaleFactor(0.8)
            .foregroundStyle(filled ? Color.white : Color.ink)
            .frame(maxWidth: .infinity, minHeight: 44)
            .padding(.horizontal, 14)
            .background(filled ? Color.brand : Color.surface, in: Capsule())
            .overlay(Capsule().strokeBorder(filled ? Color.clear : Color.line))
            .opacity(configuration.isPressed ? 0.75 : enabled ? 1 : 0.5)
            .contentShape(Capsule())
    }
}

private struct SheetTile<Content: View>: View {
    let fill: Color
    @ViewBuilder let content: () -> Content

    var body: some View {
        content()
            .frame(width: 48, height: 48)
            .background(fill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}

private struct SectionBand: View {
    let text: String

    var body: some View { BandLabel(text: text).accessibilityAddTraits(.isHeader) }
}

private struct FoldButton<Label: View>: View {
    let open: Bool
    let toggle: () -> Void
    @ViewBuilder let label: () -> Label

    var body: some View {
        Button(action: toggle, label: label)
            .buttonStyle(.plain)
            .accessibilityValue(open ? L("Expanded") : L("Collapsed"))
            .accessibilityIdentifier("map.sheet.band")
    }
}

private struct BandLabel: View {
    let text: String
    var open: Bool? = nil

    var body: some View {
        HStack(spacing: 4) {
            Text(text).font(.subheadline.weight(.medium)).foregroundStyle(Color.muted)
            Spacer(minLength: 6)
            if let open {
                Image(systemName: "chevron.right")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Color.muted)
                    .rotationEffect(.degrees(open ? -90 : 90))
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 16)
        .frame(maxWidth: .infinity, minHeight: 44)
        .background(Color.surface2)
        .contentShape(Rectangle())
    }
}

struct StopSheet: View {
    let stop: MapStop
    let map: MapModel
    let campus: CampusMap
    let back: Bool
    @State private var all = false
    @State private var kept: Board?
    @State private var mode = (open: false, line: false)
    @Environment(\.openURL) private var openURL
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.mapSheetFloats) private var beside

    private var givenWay: Bool { map.openStop.map { $0 != stop.code } ?? false }
    private var board: Board? { givenWay ? kept : map.board }

    var body: some View {
        SheetFrame(
            title: stop.name,
            sub: stop.longName.flatMap { $0 == stop.name ? nil : $0 },
            close: { [shown = map.sheet] in map.closeSheet(ifShowing: shown) },
            back: back ? { map.back() } : nil,
            handle: beside
                ? nil
                : { want in
                    let next = want ?? !open
                    guard next != open else { return false }
                    map.unfold(next)
                    return true
                },
            footerShown: open || !line
        ) {
            SheetTile(fill: Color.surface2) {
                Image(systemName: "mappin.and.ellipse")
                    .font(.system(size: 20, weight: .medium))
                    .foregroundStyle(Color.ink)
            }
            .accessibilityHidden(true)
        } facts: {
            EmptyView()
        } content: {
            VStack(alignment: .leading, spacing: 0) {
                if beside {
                    SectionBand(text: L("Buses here"))
                } else {
                    FoldButton(open: open) {
                        map.unfold(!open)
                    } label: {
                        if open { BandLabel(text: L("Buses here"), open: true) } else { summary }
                    }
                }
                if open {
                    rows.animation(reduceMotion ? nil : Motion.ease(150), value: board == nil).transition(.opacity)
                }
            }
            .clipped()
            .animation(reduceMotion ? nil : Motion.drawer(280), value: open)
        } footer: {
            footer
        }
        .onChange(of: map.board, initial: true) { _, board in if !givenWay { kept = board } }
        .onChange(of: map.sheet, initial: true) { mode = shown }
    }

    private var open: Bool { beside || shown.open }
    private var line: Bool { !beside && shown.line }
    private var shown: (open: Bool, line: Bool) {
        if case .stop(stop.code, _, let open, let line) = map.sheet { (open, line) } else { mode }
    }

    private var summary: some View {
        TimelineView(.periodic(from: .now, by: 1)) { _ in
            let next = StopSummary.of(stop, board: board?.aged(ServerClock.now), selected: map.selected, following: line)
            VStack(spacing: 0) {
                Divider().overlay(Color.line)
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 12) {
                        nextBus(next).fixedSize()
                        Spacer(minLength: 0)
                        more(next).fixedSize()
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        nextBus(next)
                        more(next)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
                .frame(maxWidth: .infinity, minHeight: 56, alignment: .leading)
                .contentShape(Rectangle())
            }
        }
    }

    private func more(_ next: StopSummary) -> some View {
        Text(line || next.services < 2 ? L("Show arrivals") : L("All %@ services", "\(next.services)"))
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(Color.brand)
    }

    private func nextBus(_ next: StopSummary) -> some View {
        let row = next.row
        let to = row.flatMap(BusWords.destination)
        let time = time(next)
        return HStack(spacing: 12) {
            if let svc = next.svc ?? row?.svc {
                BusChip(svc: svc, color: mapColor(row?.color ?? campus.color(svc)), paid: row?.paid ?? false, size: .small)
            }
            Text(verbatim: [to, time.text].compactMap { $0 }.joined(separator: " · "))
                .font(.body.weight(.semibold))
                .foregroundStyle(row == nil ? Color.muted : Color.ink)
                .accessibilityLabel([to, time.said].compactMap { $0 }.joined(separator: ", "))
        }
    }

    private func time(_ next: StopSummary) -> (text: String, said: String) {
        guard next.servedHere else { return (L("Doesn't stop here"), L("Doesn't stop here")) }
        guard let row = next.row else {
            let why = note ?? (next.svc == nil ? L("No buses due") : L("No times right now"))
            return (why, why)
        }
        if let stopped = Stopped.of(running: row.running, why: row.stopped, resumesAt: row.resumesAt, now: ServerClock.now) {
            return (stopped.lines.0, stopped.lines.0)
        }
        guard let eta = row.etaText else {
            let none = row.quality == "unknown" ? L("No live times") : L("No time yet")
            return (none, none)
        }
        return (eta, BusWords.spoken(row.etaS, quality: row.quality) ?? eta)
    }

    @ViewBuilder private var rows: some View {
        if let note {
            VStack(alignment: .leading, spacing: 12) {
                Text(note).font(.subheadline).foregroundStyle(Color.muted)
                if note != L("Refreshing") {
                    HStack(spacing: 6) {
                        ForEach(stop.services, id: \.self) { svc in
                            Button {
                                if map.selected != svc { map.choose(svc) }
                            } label: {
                                BusChip(svc: svc, color: campus.color(svc), size: .small)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(L("%@ on the map", svc))
                        }
                    }
                }
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
        } else if board != nil {
            TimelineView(.periodic(from: .now, by: 1)) { _ in
                if let board = board?.aged(ServerClock.now) {
                    let sorted = board.rows.filter(\.running) + board.rows.filter { !$0.running }
                    let more = beside ? sorted.count - peekRows : 0
                    let shown = all || more <= 1 ? sorted : Array(sorted.prefix(peekRows))
                    VStack(spacing: 0) {
                        ForEach(Array(shown.enumerated()), id: \.offset) { i, r in
                            Group {
                                if i > 0 { Divider().overlay(Color.line) }
                                StopRow(row: r, hex: mapColor(r.color ?? campus.color(r.svc)), picked: map.selected == r.svc) {
                                    map.choose(r.svc)
                                }
                            }
                            .transition(ExtraRow())
                        }
                        if more > 1 {
                            Divider().overlay(Color.line)
                            Button(all ? L("Show fewer") : L("Show %@ more", "\(more)")) {
                                withAnimation(reduceMotion ? nil : Motion.drawer(280)) { all.toggle() }
                            }
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(Color.brand)
                            .padding(.horizontal, 16)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .accessibilityIdentifier("map.sheet.more")
                        }
                    }
                }
            }
        }
    }

    private var note: String? {
        if map.boardFailed, !givenWay { return L("Live times need a connection.") }
        if map.boardError, !givenWay { return L("Couldn't load the times. Trying again.") }
        guard let board else { return L("Refreshing") }
        if board.rows.isEmpty { return board.available ? L("No buses due") : L("No times right now") }
        return nil
    }

    @ViewBuilder private var footer: some View {
        Button(L("Go there")) {
            AppModel.shared.select(.code(stop.code, label: stop.name))
            NotificationCenter.default.post(name: .openTab, object: MainTabs.Tab.now)
        }
        .buttonStyle(SheetButtonStyle(filled: true))
        .accessibilityIdentifier("map.sheet.go")
        IconCircle(symbol: "figure.walk", label: L("Walking directions")) {
            if let u = URL(string: "https://maps.apple.com/?daddr=\(stop.lat),\(stop.lon)&dirflg=w") { openURL(u) }
        }
        let saved = map.isFavourite(stop.code)
        let full = !saved && map.favouritesFull
        IconCircle(
            symbol: saved ? "star.fill" : "star",
            label: saved ? L("Remove from favourites") : full ? L("Favourites are full") : L("Add to favourites"),
            tint: saved ? .brand : .ink
        ) {
            map.toggleFavourite(stop.code, name: stop.name)
        }
        .accessibilityAddTraits(saved ? .isSelected : [])
        .disabled(full || map.profile == nil)
        .accessibilityIdentifier("map.sheet.save")
    }
}

struct IconCircle: View {
    let symbol: String
    let label: String
    var tint: Color = .ink
    var size: CGFloat = 17
    var raised = false
    let action: () -> Void
    @Environment(\.isEnabled) private var enabled

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: size, weight: .medium))
                .foregroundStyle(enabled || tint == .brand ? tint : Color.faint)
                .frame(width: 44, height: 44)
                .background(Color.surface, in: Circle())
                .overlay(Circle().strokeBorder(Color.line))
                .shadow(color: .black.opacity(raised ? 0.15 : 0), radius: 4, y: 1)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

private struct StopRow: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .title) private var scale: CGFloat = 1
    let row: BoardRow
    let hex: String
    let picked: Bool
    let pick: () -> Void

    var body: some View {
        let rgb = hexRGB(hex) ?? 0x8A939C
        Button(action: pick) {
            Group {
                if let stopped = Stopped.of(running: row.running, why: row.stopped, resumesAt: row.resumesAt, now: ServerClock.now) {
                    stoppedRow(stopped)
                } else {
                    runningRow
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(picked ? Color(rgb: rgb).opacity(0.16) : Color.clear)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint(L("%@ on the map", row.svc))
        .accessibilityAddTraits(picked ? .isSelected : [])
        .accessibilityIdentifier("map.row.\(row.svc)")
    }

    private var runningRow: some View {
        HStack(alignment: .top, spacing: 12) {
            BusChip(svc: row.svc, color: hex, paid: row.paid, size: .small)
            VStack(alignment: .leading, spacing: 4) {
                if let to = BusWords.destination(row) {
                    Text(verbatim: to).font(.body).bold().foregroundStyle(Color.ink).lineLimit(1)
                }
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) {
                        nextStop.fixedSize()
                        tags
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        nextStop.lineLimit(2)
                        HStack(spacing: 8) { tags }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            VStack(alignment: .trailing, spacing: 4) {
                HStack(spacing: 5) {
                    if BusWords.isLive(row) { BusLiveDot() }
                    bigTime
                }
                if let then = row.thenText {
                    Text(verbatim: then).font(.caption).foregroundStyle(Color.muted).multilineTextAlignment(.trailing)
                        .accessibilityLabel(spokenTimes(then))
                }
            }
            .frame(minWidth: 72, alignment: .trailing)
        }
    }

    private func stoppedRow(_ stopped: Stopped) -> some View {
        let (why, back) = stopped.lines
        return HStack(alignment: .center, spacing: 12) {
            BusChip(svc: row.svc, color: hex, paid: row.paid, size: .small, faded: true)
            VStack(alignment: .leading, spacing: 2) {
                if !row.endsHere, let to = BusWords.destination(row) {
                    Text(verbatim: to).font(.subheadline).foregroundStyle(Color.muted).lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                }
                Text(why).font(.body.weight(.semibold)).foregroundStyle(Color.muted)
                if let back { Text(back).font(.subheadline).foregroundStyle(Color.muted) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    @ViewBuilder private var nextStop: some View {
        if let next = BusWords.nextStop(row) { Text(verbatim: next).font(.footnote).foregroundStyle(Color.muted) }
    }

    @ViewBuilder private var tags: some View {
        if row.etaS == nil {
            Text(row.quality == "unknown" ? L("No live times") : L("No time yet"))
                .font(.footnote.weight(.medium)).foregroundStyle(Color.muted)
        } else if row.quality == "stale" {
            BusTag(text: L("Last known"), color: .muted, font: .footnote)
        } else if row.quality != "live" {
            BusTag(text: L("Estimate"), color: .warn, font: .footnote)
        }
        if let word = busCrowdWord(row.crowd) { BusCrowdPill(text: word, packed: row.crowd == "high", font: .footnote) }
    }

    @ViewBuilder private var bigTime: some View {
        let arriving = (row.etaS ?? .max) < BusTimes.arrivingS && row.quality == "live"
        let color: Color = arriving ? .brand : row.quality == "live" ? .ink : .muted
        if row.etaS == nil {
            Text(verbatim: "–").font(.system(size: 24 * scale, weight: .bold)).foregroundStyle(Color.faint)
        } else if let eta = row.etaText {
            Group {
                if let r = eta.range(of: #"\d+"#, options: .regularExpression) {
                    Text(verbatim: String(eta[..<r.lowerBound])).font(.system(size: 14 * scale, weight: .semibold))
                        + Text(verbatim: String(eta[r])).font(.system(size: 26 * scale, weight: .heavy))
                        + Text(verbatim: String(eta[r.upperBound...])).font(.system(size: 14 * scale, weight: .semibold))
                } else {
                    Text(verbatim: eta).font(.system(size: 26 * scale, weight: .heavy))
                }
            }
            .foregroundStyle(color)
            .lineLimit(1)
            .fixedSize()
            .accessibilityLabel(spokenTimes(eta))
        }
    }
}

struct BusSheet: View {
    let bus: LiveBus
    let svc: String
    let hex: String
    let campus: CampusMap
    let map: MapModel
    @State var open: Bool
    @State var all: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var now: MapModel.Sheet.Bus { MapModel.Sheet.Bus(id: bus.id, stops: open, all: all) }

    private var hidden: Int {
        let m = BusStrip.of(bus).more
        return m > 1 ? m : 0
    }
    private var strip: BusStrip { BusStrip.of(bus, all: all || hidden == 0) }

    var body: some View {
        let rgb = hexRGB(hex) ?? 0x8A939C
        let tint = Color(rgb: rgb)
        let where_ = bus.at.map { L("At %@", $0) } ?? bus.nextStop.map { L("Next: %@", $0) }
        let title = bus.towards.map { L("Towards %@", $0) } ?? where_ ?? L("Bus %@", svc)
        let strip = strip
        let stop = Self.stop(for: bus, in: campus)
        SheetFrame(
            title: title,
            sub: bus.towards != nil ? where_ : nil,
            close: { [shown = map.sheet] in map.closeSheet(ifShowing: shown) },
            handle: strip.any
                ? { want in
                    let next = want ?? !open
                    guard next != open else { return false }
                    withAnimation(reduceMotion ? nil : Motion.drawer(280)) { open = next }
                    return true
                } : nil,
            footerShown: stop != nil
        ) {
            SheetTile(fill: tint) {
                Text(verbatim: svc)
                    .font(.system(size: 20, weight: .heavy))
                    .foregroundStyle(inkOn(rgb))
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
                    .padding(.horizontal, 4)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(L("Bus %@", svc))
        } facts: {
            facts
        } content: {
            if strip.any {
                VStack(alignment: .leading, spacing: 0) {
                    FoldButton(open: open) {
                        withAnimation(reduceMotion ? nil : Motion.drawer(280)) { open.toggle() }
                    } label: {
                        BandLabel(text: L("Stops ahead"), open: open)
                    }
                    if open {
                        VStack(alignment: .leading, spacing: 0) {
                            stripList(strip, tint)
                            if hidden > 0 {
                                Button(all ? L("Show fewer") : L("Show %@ more stops", "\(hidden)")) {
                                    withAnimation(reduceMotion ? nil : Motion.drawer(280)) { all.toggle() }
                                }
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(Color.brand)
                                .frame(minHeight: 44)
                                .padding(.leading, 30)
                                .accessibilityIdentifier("map.sheet.more")
                            }
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 6)
                        .transition(.opacity)
                    }
                }
                .clipped()
            }
        } footer: {
            if let stop {
                Button(L("Show %@", stop.name)) { map.showStop(stop.code, from: now) }
                    .buttonStyle(SheetButtonStyle())
                    .accessibilityIdentifier("map.sheet.showStop")
            }
        }
    }

    static func stop(for bus: LiveBus, in campus: CampusMap) -> MapStop? {
        (bus.at != nil ? bus.atCode : bus.nextStopCode).flatMap(campus.stop)
    }

    private var facts: some View {
        HStack(spacing: 12) {
            if let plate = bus.plate {
                Text(verbatim: plate)
                    .font(.system(.footnote, design: .monospaced).weight(.medium))
                    .tracking(0.5)
                    .foregroundStyle(Color.muted)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 1)
                    .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(Color.lineStrong.opacity(0.6)))
                    .accessibilityIdentifier("map.sheet.plate")
            }
            HStack(spacing: 6) {
                Circle().fill(Color.lineStrong).frame(width: 8, height: 8).accessibilityHidden(true)
                Text(bus.moving ? L("Moving") : L("Stopped"))
            }
            if let (filled, color, word) = crowd {
                HStack(alignment: .center, spacing: 6) {
                    HStack(alignment: .bottom, spacing: 2) {
                        ForEach(0..<3, id: \.self) { i in
                            RoundedRectangle(cornerRadius: 1)
                                .fill(i < filled ? color : Color.line)
                                .frame(width: 4, height: [6, 10, 14][i])
                        }
                    }
                    .accessibilityHidden(true)
                    Text(word)
                }
            }
            Spacer(minLength: 0)
        }
        .font(.subheadline)
        .foregroundStyle(Color.muted)
        .accessibilityElement(children: .combine)
    }

    private var crowd: (Int, Color, String)? {
        switch bus.crowd {
        case "low": (1, .good, L("Seats"))
        case "medium": (2, .warn, L("Busy"))
        case "high": (3, .bad, L("Packed"))
        default: nil
        }
    }

    private enum Mark { case passed, bus, here, next, ahead }

    private func stripList(_ strip: BusStrip, _ tint: Color) -> some View {
        var rows: [(mark: Mark, name: String?, code: String?)] = []
        if let p = strip.passed { rows.append((.passed, p, strip.passedCode)) }
        if strip.between { rows.append((.bus, nil, nil)) } else { rows.append((.here, strip.here, strip.hereCode)) }
        if let n = strip.next { rows.append((.next, n, strip.nextCode)) }
        for (j, s) in strip.after.enumerated() {
            rows.append((.ahead, s, strip.afterCodes.indices.contains(j) ? strip.afterCodes[j] : nil))
        }
        return VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(rows.enumerated()), id: \.offset) { i, row in
                let first = i == 0
                let last = i == rows.count - 1 && strip.more == 0
                let stop = row.mark == .bus ? nil : row.code.flatMap(campus.stop)
                Group {
                    if let stop {
                        Button {
                            map.showStop(stop.code, from: now)
                        } label: {
                            line(row.mark, row.name, tint, first: first, last: last, chevron: true)
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint(L("Show this stop"))
                    } else {
                        line(row.mark, row.name, tint, first: first, last: last, chevron: false)
                    }
                }
                .transition(ExtraRow())
            }
            if strip.more > 0 {
                LinearGradient(colors: [tint.opacity(0.35), tint.opacity(0)], startPoint: .top, endPoint: .bottom)
                    .frame(width: 3, height: 16)
                    .frame(width: 20)
                    .accessibilityHidden(true)
            }
        }
    }

    private func line(_ mark: Mark, _ name: String?, _ tint: Color, first: Bool, last: Bool, chevron: Bool) -> some View {
        let bold = mark == .next || mark == .here
        let above: Color = mark == .passed || mark == .bus || mark == .here ? Color.line : tint
        let below: Color = mark == .passed ? Color.line : tint
        return HStack(spacing: 10) {
            ZStack {
                VStack(spacing: 0) {
                    Rectangle().fill(first ? .clear : above)
                    Rectangle().fill(last ? .clear : below)
                }
                .frame(width: 3)
                marker(mark, tint)
            }
            .frame(width: 20)
            .accessibilityHidden(true)
            Group {
                if mark == .bus {
                    Text(L("On its way")).font(.subheadline).foregroundStyle(Color.muted)
                } else {
                    Text(verbatim: name ?? "")
                        .font(bold ? .body.weight(.bold) : .body)
                        .foregroundStyle(mark == .passed ? Color.muted.opacity(0.8) : Color.ink)
                }
            }
            .lineLimit(1)
            Spacer(minLength: 6)
            if chevron {
                Image(systemName: "chevron.right")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Color.muted)
                    .accessibilityHidden(true)
            }
        }
        .frame(height: bold ? 44 : 40)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityValue(said(mark) ?? "")
    }

    private func said(_ mark: Mark) -> String? {
        switch mark {
        case .passed: L("passed")
        case .here: L("here")
        case .next: L("next")
        case .ahead, .bus: nil
        }
    }

    @ViewBuilder private func marker(_ mark: Mark, _ tint: Color) -> some View {
        switch mark {
        case .bus, .here:
            Circle().fill(tint).frame(width: 14, height: 14)
                .padding(2)
                .background(Circle().fill(Color.surface))
        case .passed:
            Circle().strokeBorder(Color.line, lineWidth: 2).background(Circle().fill(Color.surface)).frame(width: 9, height: 9)
        case .next:
            Circle().strokeBorder(tint, lineWidth: 3).background(Circle().fill(Color.surface)).frame(width: 12, height: 12)
        case .ahead:
            Circle().strokeBorder(tint, lineWidth: 2).background(Circle().fill(Color.surface)).frame(width: 9, height: 9)
        }
    }
}
