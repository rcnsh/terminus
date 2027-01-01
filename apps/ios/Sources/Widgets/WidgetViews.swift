import SwiftUI
import WidgetKit

struct BusWidgetView: View {
    let entry: BusEntry
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let s = Scene(entry: entry, dark: scheme == .dark, hasButton: !family.isAccessory)
        Group {
            switch family {
            case .accessoryRectangular: RectangularView(s: s)
            case .accessoryCircular: CircularView(s: s)
            case .accessoryInline: InlineView(s: s)
            default:
                GeometryReader { geo in
                    let w = geo.size.width
                    let h = geo.size.height
                    let chipped = s.withChips(width: w)
                    let sc = chipped.waiting ? chipped.standIn(family: family) : chipped
                    Group {
                        if sc.mode == .nearby {
                            BoardLayout(s: sc, w: w, h: h)
                        } else if family == .systemSmall {
                            SquareLayout(s: sc, w: w, h: h)
                        } else if family == .systemLarge {
                            DayLayout(s: sc, w: w, h: h)
                        } else {
                            TripLayout(s: sc, w: w, h: h)
                        }
                    }
                    .standingIn(sc.stood, spoken: sc.spoken)
                    .frame(width: w, height: h, alignment: .topLeading)
                }
            }
        }
        .widgetURL(s.link)
        .containerBackground(for: .widget) { family.isAccessory ? Color.clear : s.look.page }
    }
}

extension EnvironmentValues {
    @Entry var widgetStandIn: String?
}

extension View {
    @ViewBuilder func standingIn(_ on: Bool, spoken: String) -> some View {
        if on {
            redacted(reason: .placeholder).environment(\.widgetStandIn, spoken)
        } else {
            self
        }
    }

    func standInHidden() -> some View { modifier(StandInWords(spoken: false)) }

    func standInSpoken() -> some View { modifier(StandInWords(spoken: true)) }
}

private struct StandInWords: ViewModifier {
    let spoken: Bool
    @Environment(\.widgetStandIn) private var standIn

    func body(content: Content) -> some View {
        if let standIn {
            if spoken {
                content.accessibilityElement(children: .ignore).accessibilityLabel(standIn)
            } else {
                content.accessibilityHidden(true)
            }
        } else {
            content
        }
    }
}

extension WidgetFamily {
    var isAccessory: Bool { self == .accessoryCircular || self == .accessoryInline || self == .accessoryRectangular }
}

struct Scene {
    let entry: BusEntry
    let look: WidgetLook
    let slot: String?
    let hasButton: Bool
    var chips: [WidgetMode] = []
    var mode: WidgetMode = .timetable
    var answer: NextAnswer?
    var face: WidgetFace
    var waiting = false
    var stood = false
    private var standInStops: [NearbyStop]?

    init(entry: BusEntry, dark: Bool, hasButton: Bool) {
        self.entry = entry
        self.hasButton = hasButton
        look = WidgetLook(date: entry.date, dark: dark)
        slot = entry.slotID
        answer = entry.plan
        face = WidgetFace.of(paired: entry.paired, mode: .timetable, answer: nil, error: nil, offline: nil, now: entry.serverNow)
        apply()
    }

    func withChips(width: CGFloat) -> Scene {
        guard entry.paired, slot != nil, !entry.sample else { return self }
        var s = self
        s.chips = WidgetMode.chips(places: entry.plan?.places ?? [], added: entry.added, width: width - 28 - 40)
        s.apply()
        return s
    }

    private mutating func apply() {
        let now = entry.serverNow
        mode = WidgetMode.effective(
            entry.slot?.chosen ?? .timetable, at: entry.slot?.at, plan: entry.plan, rowShown: !chips.isEmpty, now: now)
        let onTimetable = mode == .timetable
        if case .to = mode { answer = entry.slot?.answer } else { answer = onTimetable ? entry.plan : nil }
        answer = answer?.unlessEarlierDay(at: now)
        let error = onTimetable ? entry.error : entry.slot?.error
        var offline: OfflineDay.Pick?
        if onTimetable, entry.paired, WidgetFace.isFailure(error), answer.map({ WidgetFace.isOld($0, now: now) }) ?? true {
            offline = OfflineDay.next(entry.day, now: now)
        }
        face = WidgetFace.of(
            paired: entry.paired, mode: mode, answer: answer, error: error, offline: offline, now: now, hasButton: hasButton)
        if mode == .nearby {
            waiting = entry.paired && !entry.sample && (entry.nearby?.isEmpty ?? true) && entry.slot?.error == WidgetFace.updating
        } else {
            let updating = error == nil || error == WidgetFace.updating
            waiting = entry.paired && !entry.sample && answer == nil && offline == nil && updating
        }
    }

    func standIn(family: WidgetFamily) -> Scene {
        var s = self
        s.stood = true
        if mode == .nearby {
            s.standInStops = NearbyProvider.sampleEntry(family: family).stops
        } else {
            let sample = BusProvider.sampleEntry(kind: "next", family: family)
            s.answer = sample.plan
            s.face = WidgetFace.of(paired: true, mode: mode, answer: sample.plan, error: nil, offline: nil, now: sample.serverNow)
            s.face.road = Road()
        }
        return s
    }

    var refreshSlot: String? { mode.refreshSlot(slot) }
    var link: URL { entry.paired ? mode.link : URL(string: "terminus://plan")! }

    func nearbyModel(error: String?) -> NearbyModel {
        NearbyModel(
            paired: entry.paired, all: standInStops ?? entry.nearby, swap: entry.slot?.swap,
            fetchedAt: standInStops != nil ? entry.date : entry.nearbyAt, error: standInStops != nil ? nil : error, now: entry.date,
            skew: ServerClock.skew, slot: slot, refresh: refresh, standIn: standInStops != nil,
            origin: standInStops != nil ? .here : entry.nearbyOrigin)
    }
    var todayIsOld: Bool {
        WidgetFace.todayIsOld(
            listAt: entry.dayAt, listNow: entry.date.addingTimeInterval(entry.daySkew), mode: mode, answer: answer, now: entry.serverNow)
    }
    var refresh: Bool { entry.paired && !entry.sample }
    var onChosenSky: Color { look.palette.lightInk ? Color(rgb: 0x1C1917) : Color(rgb: 0xFAFAF9) }

    var spoken: String {
        if stood { return mode == .nearby ? L("Checking…") : L("Loading…") }
        if mode == .nearby { return nearbyModel(error: entry.slot?.error).spoken }
        if let a = answer, entry.paired, !WidgetFace.isOld(a, now: entry.serverNow) {
            return Spoken.summary(a, now: entry.serverNow, problem: face.isUpdating ? nil : face.notes.first)
        }
        return Spoken.sentences(face.heading, face.headline, face.isNoted ? face.notes.first : face.sub)
    }
}

private let pad: CGFloat = 14

private struct HeadRow: View {
    let text: String?
    let s: Scene
    let inks: Inks
    var side: CGFloat = 26
    var isNoted = false

    var body: some View {
        HStack(spacing: 6) {
            Group {
                if isNoted {
                    HeadNote(face: s.face, head: text, inks: inks)
                } else {
                    small(text ?? "", inks.muted, 12, bold: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .standInHidden()
            if s.refresh { RefreshButton(slot: s.refreshSlot, inks: inks, side: side) }
        }
        .frame(height: side + 6)
    }
}

private struct SubLine: View {
    let s: Scene
    let inks: Inks

    var body: some View {
        let f = s.face
        HStack(spacing: 6) {
            if f.isNoted {
                NoteLine(face: f, inks: inks)
            } else if let sub = f.sub {
                small(sub, inks.muted, 12)
            }
            if let pill = f.pill { PillView(pill: pill, inks: inks).layoutPriority(1) }
            Spacer(minLength: 0)
        }
        .standInHidden()
    }
}

struct SquareLayout: View {
    let s: Scene
    let w: CGFloat, h: CGFloat

    var body: some View {
        let f = s.face
        let sky = s.look.sky
        let footH: CGFloat = 30
        let skyH = h - footH - 2
        let strip = min(max(skyH * 0.3, 24), 40)
        let color = f.dim ? sky.muted : f.late ? sky.late : sky.ink
        let foot =
            f.journey?.bus.map { WidgetLeg(svc: $0.svc, color: $0.color, paid: $0.paid, text: "\($0.stop) \($0.board)") } ?? f.leg
            ?? f.tile.map { WidgetLeg(text: $0.title) }
        let head = f.big != nil && !f.bigFirst ? f.bigLabel : f.tile?.label ?? f.journey?.place ?? f.heading
        ZStack(alignment: .topLeading) {
            SkyBackdrop(look: s.look, height: skyH, scale: strip / 92, road: f.road, moon: CGPoint(x: 28, y: 92))
            VStack(alignment: .leading, spacing: 0) {
                VStack(alignment: .leading, spacing: 0) {
                    HeadRow(text: head, s: s, inks: sky, side: 24)
                    if let big = f.big {
                        HStack(alignment: .lastTextBaseline, spacing: 4) {
                            Text(verbatim: big).font(.system(size: big.count > 6 ? 28 : 34, weight: .bold)).foregroundStyle(color)
                                .lineLimit(1).minimumScaleFactor(0.6)
                            if f.bigFirst, let label = f.bigLabel { small(label, sky.muted, 13) }
                        }
                    } else {
                        Text(verbatim: f.headline).font(.system(size: f.headline.count <= 12 ? 24 : 18, weight: .bold)).foregroundStyle(
                            color
                        ).lineLimit(2).minimumScaleFactor(0.7)
                    }
                    if f.isNoted {
                        NoteLine(face: f, inks: sky).padding(.top, 2)
                    } else if foot == nil, let sub = f.sub {
                        small(sub, sky.muted, 12, lines: 2).padding(.top, 2)
                    }
                }
                .frame(height: skyH, alignment: .topLeading)
                if let foot { LegRow(leg: foot, inks: s.look.ground, size: 12).frame(height: footH) }
            }
            .padding(.horizontal, 12)
            .padding(.top, 6)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(s.spoken)
    }
}

struct TripLayout: View {
    let s: Scene
    let w: CGFloat, h: CGFloat

    var body: some View {
        let f = s.face
        let sky = s.look.sky
        let chipsH: CGFloat = s.chips.isEmpty ? 0 : 42
        let tileH: CGFloat = f.tile == nil ? 0 : 50
        let textFull: CGFloat = 6 + 32 + 32
        var leg = f.leg != nil
        var sub = f.isNoted || f.sub != nil || f.pill != nil
        let need = { textFull + (sub ? 20 : 0) + tileH + 26 + (leg ? 26 : 0) + chipsH + 6 }
        if need() > h { leg = false }
        if need() > h { sub = false }
        let groundH = (leg ? 26 : 0) + chipsH + 6
        let skyH = h - groundH
        let textH = textFull + (sub ? 20 : 0) + tileH
        let strip = min(max(skyH - textH + 8, 24), 48)
        return ZStack(alignment: .topLeading) {
            SkyBackdrop(look: s.look, height: skyH, scale: strip / 92, road: f.road, moon: CGPoint(x: 70, y: 22))
            VStack(alignment: .leading, spacing: 0) {
                VStack(alignment: .leading, spacing: 0) {
                    HeadRow(text: f.heading, s: s, inks: sky, isNoted: f.isNoted && !sub)
                    Headline(face: f, inks: sky, size: 24)
                    if sub { SubLine(s: s, inks: sky).padding(.top, 2) }
                    if let tile = f.tile { TileView(tile: tile, inks: sky).padding(.top, 6) }
                }
                .padding(.top, 6)
                .frame(height: skyH, alignment: .topLeading)
                if leg, let l = f.leg { LegRow(leg: l, inks: s.look.ground).frame(height: 26) }
                if let slot = s.slot, !s.chips.isEmpty {
                    ModeChips(chips: s.chips, showing: s.mode, slot: slot, inks: s.look.ground, onChosen: s.look.page).frame(height: chipsH)
                }
            }
            .padding(.horizontal, pad)
        }
        .accessibilityElement(children: .contain)
    }
}

struct DayLayout: View {
    let s: Scene
    let w: CGFloat, h: CGFloat

    var body: some View {
        let f = s.face
        let sky = s.look.sky
        let ground = s.look.ground
        let sub = f.isNoted || f.sub != nil || f.pill != nil
        let textH: CGFloat = 8 + 36 + (f.heading != nil ? 18 : 0) + 34 + (sub ? 22 : 0) + (f.tile != nil ? 56 : 0)
        let skyH = textH + 40
        let journey = s.answer?.phase == "riding" ? nil : f.journey
        let bodyH: CGFloat = journey.map { JourneyView.height($0) } ?? (f.leg != nil ? 30 : 0)
        var left = h - skyH - bodyH - 12
        let tiles = left >= NearbyPair.head + NearbyPair.tile
        let pairH = NearbyPair.head + (tiles ? NearbyPair.tile : NearbyPair.line)
        let fresh = s.entry.nearbyAt.map { s.entry.date.timeIntervalSince($0) <= NearbyShared.keep } ?? false
        let nearby =
            left >= pairH && fresh && s.entry.nearbyPlaced && !s.entry.sample
            ? Optional(s.nearbyModel(error: s.entry.nearbyError)).flatMap { $0.buses.isEmpty ? nil : $0 } : nil
        if nearby != nil { left -= pairH }
        let rows = max(0, min(6, Int((left - 26) / 28)))
        let now = s.entry.serverNow
        let today = Array((s.entry.day?.toCome(at: now) ?? []).prefix(rows))
        let pairRows = !tiles ? 0 : nearby.map { today.isEmpty && left >= NearbyPair.tile + 1 && $0.buses.count > 2 } == true ? 2 : 1
        let nearbyH: CGFloat = nearby == nil ? 0 : pairH + (pairRows == 2 ? NearbyPair.tile + 1 : 0)
        let todayH: CGFloat = today.isEmpty ? 0 : 8 + 17 + 28 * CGFloat(today.count)
        let tallSky = max(skyH, h - 6 - bodyH - nearbyH - todayH - 14)
        return ZStack(alignment: .topLeading) {
            SkyBackdrop(look: s.look, height: tallSky, scale: 48 / 92, road: f.road, moon: CGPoint(x: 34, y: 66))
            VStack(alignment: .leading, spacing: 0) {
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 6) {
                        if let slot = s.slot, !s.chips.isEmpty {
                            ModeChips(chips: s.chips, showing: s.mode, slot: slot, inks: sky, onChosen: s.onChosenSky)
                        } else {
                            Wordmark(size: 15, accent: sky.accent).foregroundStyle(sky.ink)
                        }
                        Spacer(minLength: 0)
                        if s.refresh { RefreshButton(slot: s.refreshSlot, inks: sky, side: 30) }
                    }
                    .frame(height: 36)
                    if let heading = f.heading { small(heading, sky.muted, 12, bold: true).padding(.top, 2) }
                    Headline(face: f, inks: sky, size: 26)
                    if sub { SubLine(s: s, inks: sky).padding(.top, 3) }
                    if let tile = f.tile { TileView(tile: tile, inks: sky).padding(.top, 8) }
                }
                .padding(.top, 8)
                .frame(height: tallSky, alignment: .topLeading)
                Spacer().frame(height: 6)
                if let journey, let a = s.answer {
                    JourneyView(answer: a, journey: journey, inks: ground, page: s.look.page).standInHidden()
                } else if let leg = f.leg {
                    LegRow(leg: leg, inks: ground)
                }
                if let nearby { NearbyPair(v: nearby, inks: ground, rows: pairRows) }
                if !today.isEmpty { TodayList(items: today, inks: ground, old: s.todayIsOld).padding(.top, 8) }
                Spacer(minLength: 0)
            }
            .frame(width: w - 2 * pad, alignment: .leading)
            .padding(.horizontal, pad)
        }
        .accessibilityElement(children: .contain)
    }
}

private struct TodayList: View {
    let items: [DayPlan.Item]
    let inks: Inks
    let old: Bool

    var body: some View {
        let ink = old ? inks.muted : inks.ink
        VStack(alignment: .leading, spacing: 0) {
            small(L("Today").uppercased(with: Lang.locale), inks.muted, 11, bold: true).padding(.bottom, 2)
            ForEach(items) { item in
                Rectangle().fill(inks.line).frame(height: 1)
                HStack(spacing: 8) {
                    Text(verbatim: item.starts.map(campusTime) ?? "").font(.system(size: 13, weight: .bold)).foregroundStyle(ink)
                        .frame(width: 64, alignment: .leading)
                    Text(verbatim: item.title).font(.system(size: 13)).foregroundStyle(ink).lineLimit(1)
                    if let line = item.line { Text(verbatim: line).font(.system(size: 12)).foregroundStyle(inks.muted).lineLimit(1) }
                }
                .frame(height: 27)
            }
        }
    }
}

struct BoardLayout: View {
    let s: Scene
    let w: CGFloat, h: CGFloat

    var body: some View {
        let sky = s.look.sky
        let ground = s.look.ground
        let slotState = s.entry.slot
        let v = s.nearbyModel(error: slotState?.error)
        let all = v.all ?? []
        let first = v.first
        let buses = v.buses
        let large = h >= 290
        let chipsH: CGFloat = s.chips.isEmpty || large ? 0 : 42
        let skyH: CGFloat = 10 + (large ? 40 : 0) + 34 + (large ? 28 : 24) + 22
        let rows = max(0, Int((h - skyH - chipsH - 8) / 46))
        return ZStack(alignment: .topLeading) {
            SkyBackdrop(
                look: s.look, height: skyH, scale: 34 / 92, road: Road(stop: true, shuttle: false),
                moon: CGPoint(x: large ? 90 : 120, y: large ? 64 : 24))
            VStack(alignment: .leading, spacing: 0) {
                VStack(alignment: .leading, spacing: 0) {
                    if large, let slot = s.slot {
                        HStack(spacing: 6) {
                            ModeChips(chips: s.chips, showing: s.mode, slot: slot, inks: sky, onChosen: s.onChosenSky)
                            Spacer(minLength: 0)
                            if s.refresh { RefreshButton(slot: s.refreshSlot, inks: sky, side: 30) }
                        }
                        .frame(height: 40)
                    }
                    let other = first.flatMap { WidgetSwap.offer(all, v.swap, now: v.now, onScreen: [$0.stop.code]) }
                    let from = v.origin.label ?? L("Nearby")
                    let withWalk = [from, first.flatMap(v.walk)].compactMap { $0 }.joined(separator: " · ")
                    let checking = v.error == WidgetFace.updating && v.problem != nil
                    HStack(spacing: 6) {
                        if first != nil, !v.notes.isEmpty, !checking {
                            LabelledNotes(v: v, tries: v.noted(v.old ? [] : [withWalk], orJust: from), from: from, inks: sky, size: 12)
                        } else {
                            small(withWalk, sky.muted, 12, bold: true)
                                .minimumScaleFactor(v.origin.label == nil ? 1 : 0.7)
                                .standInHidden()
                        }
                        Spacer(minLength: 0)
                        if let other, let slot = s.slot, let nearest = all.first, !v.standIn {
                            NearbySwapButton(slot: slot, from: nearest.stop.code, other: other, inks: sky)
                        }
                        if !large, s.refresh { RefreshButton(slot: s.refreshSlot, inks: sky) }
                    }
                    .frame(height: 34)
                    let name: String = {
                        if let first { return first.stop.longName ?? first.stop.name }
                        if v.error == WidgetFace.updating || v.all == nil { return L("Checking…") }
                        return v.error ?? L("No stops near you")
                    }()
                    Text(verbatim: name).font(.system(size: large ? 22 : 19, weight: .bold)).foregroundStyle(sky.ink).lineLimit(1)
                        .minimumScaleFactor(0.7)
                        .standInHidden()
                }
                .padding(.top, 8)
                .frame(height: skyH, alignment: .topLeading)
                if first != nil {
                    if let problem = v.problem {
                        small(problem, ground.muted).padding(.top, 8)
                    } else {
                        let shown = Array(buses.prefix(rows))
                        VStack(spacing: 0) {
                            if rows == 0 { NearbyLine(v: v, buses: Array(buses.prefix(3)), inks: ground).frame(height: 34) }
                            ForEach(Array(shown.enumerated()), id: \.offset) { i, b in
                                if i > 0 { Rectangle().fill(ground.line).frame(height: 1) }
                                BoardLine(v: v, b: b, shown: shown, inks: ground)
                            }
                        }
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(v.spoken)
                    }
                }
                Spacer(minLength: 0)
                if chipsH > 0, let slot = s.slot {
                    ModeChips(chips: s.chips, showing: s.mode, slot: slot, inks: ground, onChosen: s.look.page).frame(height: chipsH)
                }
            }
            .padding(.horizontal, pad)
        }
        .accessibilityElement(children: .contain)
    }
}

private struct BoardLine: View {
    let v: NearbyModel
    let b: StopBus
    let shown: [StopBus]
    let inks: Inks

    var body: some View {
        HStack(spacing: 8) {
            BusBadge(svc: b.svc, color: b.color, size: 14, paid: b.paid, even: true).frame(width: 46, alignment: .leading)
            VStack(alignment: .leading, spacing: 3) {
                small(v.nextLine(b, shown).isEmpty ? b.svc : v.nextLine(b, shown), inks.ink, 13)
                NearbyPills(v: v, b: b, inks: inks)
            }
            Spacer(minLength: 4)
            VStack(alignment: .trailing, spacing: 1) {
                TimeText(v: v, b: b, inks: inks, size: 19)
                if let left = v.minutes(b) {
                    MinutesChip(b: b, left: left, inks: inks, size: 11)
                } else if let next = b.later.first {
                    small(L("then %@", v.clock(next)), inks.muted, 11)
                }
            }
        }
        .frame(height: 45)
    }
}

struct RectangularView: View {
    let s: Scene

    var body: some View {
        let f = s.face
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 4) {
                if let svc = f.busShown {
                    Text(verbatim: svc).font(.system(size: 12, weight: .heavy)).padding(.horizontal, 4).background(
                        RoundedRectangle(cornerRadius: 4).strokeBorder(lineWidth: 1))
                }
                Text(verbatim: f.journey?.place ?? f.heading ?? "terminus").font(.system(size: 13, weight: .semibold)).lineLimit(1)
            }
            .foregroundStyle(.secondary)
            Text(verbatim: f.headline).font(.system(size: 16, weight: .bold)).lineLimit(1).minimumScaleFactor(0.7)
            if f.isNoted {
                AccessoryNote(face: f)
            } else if let line = f.leg?.text ?? f.sub {
                Text(verbatim: line).font(.system(size: 13)).lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(s.spoken)
    }
}

struct CircularView: View {
    let s: Scene

    var body: some View {
        let f = s.face
        let svc = f.busShown
        ZStack {
            AccessoryWidgetBackground()
            VStack(spacing: 0) {
                if let svc {
                    Text(verbatim: svc).font(.system(size: 12, weight: .heavy)).lineLimit(1).minimumScaleFactor(0.6)
                } else {
                    Image(systemName: f.isUnsure ? warningSign : "bus.fill").font(.system(size: 12))
                }
                Text(verbatim: f.big ?? f.journey?.leave ?? f.journey?.bus?.board ?? "–").font(.system(size: 14, weight: .bold))
                    .minimumScaleFactor(0.6).lineLimit(1)
                if svc != nil, f.isUnsure { Image(systemName: warningSign).font(.system(size: 9)) }
            }
            .padding(4)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(s.spoken)
    }
}

private let warningSign = "exclamationmark.triangle.fill"

struct InlineView: View {
    let s: Scene

    var body: some View {
        let tries = s.face.inlineTries(s.answer, now: s.entry.serverNow)
        ViewThatFits(in: .horizontal) {
            ForEach(tries, id: \.self) { text in
                Label {
                    Text(verbatim: text)
                } icon: {
                    Image(systemName: s.face.isUnsure ? warningSign : "bus.fill")
                }
            }
        }
        .accessibilityLabel(s.spoken)
    }
}
