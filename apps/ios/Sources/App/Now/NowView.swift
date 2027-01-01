import SwiftUI
import UIKit

struct NowView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.colorScheme) private var scheme
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.windowWidth) private var width
    @Environment(\.windowShort) private var short
    @Environment(\.arrival) private var arrival
    @Environment(\.accessibilityReduceMotion) private var still
    private let sky = SkyClock.shared
    @State private var locator = Locator.shared
    @State private var searching = false
    @State private var editingFrom = false
    @State private var scrolled: CGFloat = 0
    @State private var onScreen = false
    @State private var reporting = false
    @State private var comparing: String?
    @State private var choosingTime = false
    @State private var pull = SkyPull()
    @State private var chipsWidth: CGFloat = 0
    @State private var chipsRoom: CGFloat = 0
    @State private var hadBus = false
    @State private var skeletonHead: CGFloat?

    private var beside: Bool { width.panes && (hasDay || app.dayPane.isPlaceholder) }

    private var hasDay: Bool { (app.day.map { !$0.items.isEmpty } ?? false) || app.removed != nil }

    private var skyWidth: CGFloat { beside ? wideColumnWidth : columnWidth }

    private var noticesAt: NoticesAt { NoticesAt.of(short: short) }

    private func originRow(now: Date) -> OriginRowState {
        .of(denied: locator.denied, shows: NowShows.of(app, now: now), failed: app.error != nil, leaving: app.fadingCard)
    }

    private var namesStart: Bool { originRow(now: ServerClock.now) != .none }

    var body: some View {
        let phase = sky.phase
        let p = SkyPalette.of(phase, dark: scheme == .dark)
        let above = arrival.waits && !still
        let drops = still ? Motion.calm : Motion.drawer(560)
        GeometryReader { outer in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    VStack(alignment: .leading, spacing: 0) {
                        VStack(alignment: .leading, spacing: 0) {
                            if short {
                                Spacer().frame(height: 10)
                            } else {
                                header.arrives(0)
                            }
                            if noticesAt == .sky { notices.arrives(1) }
                            chips.arrives(2)
                            if searching {
                                NowSearch(
                                    choosingTo: !editingFrom, close: { search(false) }, editingFrom: editingFrom, origin: app.search.origin
                                )
                                .padding(.top, 12)
                                .transition(
                                    .asymmetric(insertion: .opacity, removal: still ? .identity : .opacity.animation(Motion.out(120))))
                            } else if app.target != .plan {
                                ViewThatFits(in: .horizontal) {
                                    HStack(spacing: 16) {
                                        if !namesStart { origin }
                                        deadline
                                    }
                                    VStack(alignment: .leading, spacing: 0) {
                                        if !namesStart { origin }
                                        deadline
                                    }
                                }
                                .font(.subheadline.weight(.semibold))
                                .buttonStyle(.plain)
                            }
                        }
                        .column(width: skyWidth)
                        .pullLead()
                        TimelineView(.periodic(from: .now, by: 1)) { _ in
                            let shows = NowShows.of(app, now: ServerClock.now)
                            let next = NowShows.of(app, now: ServerClock.now, settled: true)
                            let hasBus = next.road.bus != nil
                            let place = Self.busPlace(next, now: ServerClock.now)
                            let due = Self.busPlace(next, now: .distantFuture)
                            let checking = shows.isChecking
                            let eases = !still && (app.skeletonShown || arrival.isRecent())
                            VStack(alignment: .leading, spacing: 0) {
                                VStack(alignment: .leading, spacing: 0) {
                                    Room(height: shows.room, phase: phase, scrolled: scrolled)
                                        .arrives(lasts: 320, starts: 260)
                                    if beside {
                                        HStack(alignment: .top, spacing: Self.halvesGap) {
                                            NowHead(shows: shows, now: ServerClock.now)
                                                .modifier(CardFades(gone: app.fadingCard != nil || app.leavingSkeleton))
                                                .frame(maxWidth: .infinity, alignment: .leading)
                                            Color.clear.frame(maxWidth: .infinity).frame(height: 0)
                                        }
                                        .column(width: wideColumnWidth)
                                    } else {
                                        NowHead(shows: shows, now: ServerClock.now)
                                            .modifier(CardFades(gone: app.fadingCard != nil || app.leavingSkeleton))
                                            .column()
                                    }
                                }
                                .onGeometryChange(for: CGFloat.self) {
                                    $0.size.height
                                } action: {
                                    if checking { skeletonHead = $0 }
                                }
                                .animation(eases && !checking ? Motion.drawer(280) : nil) {
                                    $0.modifier(HeadSettles(before: checking ? nil : skeletonHead, settled: checking ? 0 : 1))
                                }
                                Group {
                                    if short {
                                        LowHorizon(palette: p, phase: phase)
                                    } else {
                                        DrivenHorizon(
                                            place: place, road: next.road, palette: p, phase: phase, scrolled: scrolled,
                                            coming: above ? 1 : 0
                                        )
                                        .animation(still || !hadBus || !hasBus ? nil : Motion.inOut(260), value: due)
                                        .animation(Motion.out(800, after: 420), value: above)
                                        .modifier(Joins(joined: hasBus ? 1 : 0))
                                        .animation(still || !app.leavingSkeleton ? nil : Motion.inOut(260), value: hasBus)
                                        .onChange(of: hasBus, initial: true) { _, has in hadBus = has }
                                    }
                                }
                                .visualEffect { content, place in content.offset(y: above ? -place.frame(in: .global).maxY : 0) }
                                .animation(drops, value: above)
                                .ignoresSafeArea(edges: .horizontal)
                            }
                        }
                    }
                    .pieces(from: CGSize(width: 0, height: 12), lasts: 320, starts: 260, gap: 40)
                    .skyInk(light: p.lightInk)
                    .background(alignment: .top) {
                        VStack(spacing: 0) {
                            Rectangle().fill(p.sky[0]).frame(height: 1000)
                            Rectangle().fill(p.gradient)
                        }
                        .padding(.top, -1000)
                        .visualEffect { content, place in content.offset(y: above ? -place.frame(in: .global).maxY : 0) }
                        .animation(drops, value: above)
                        .ignoresSafeArea(edges: .horizontal)
                        .accessibilityHidden(true)
                    }

                    if beside {
                        HStack(alignment: .top, spacing: Self.halvesGap) {
                            VStack(alignment: .leading, spacing: 0) {
                                card
                                if noticesAt == .underCard { notices(under: true).arrives(3) }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            VStack(alignment: .leading, spacing: 0) {
                                if hasDay, let day = app.day {
                                    TodayPart(day: day, top: 0).arrives(4)
                                } else if app.dayPane != .blank {
                                    DaySkeleton().arrives(4)
                                }
                                footer.arrives(5)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .pieces(from: CGSize(width: 0, height: 24), lasts: 380, starts: 320, gap: 55)
                        .column(width: wideColumnWidth)
                        .padding(.top, short ? LowHorizon.gap : 0)
                        .padding(.bottom, 24)
                    } else {
                        VStack(alignment: .leading, spacing: 0) {
                            card
                            if noticesAt == .underCard { notices(under: true).arrives(3) }
                            if app.target == .plan, hasDay, let day = app.day {
                                TodayPart(day: day, top: 20).arrives(4).modifier(CardFades(gone: app.leavingSkeleton, live: true))
                            }
                            footer.arrives(5).modifier(CardFades(gone: app.leavingSkeleton, live: true))
                        }
                        .pieces(from: CGSize(width: 0, height: 24), lasts: 380, starts: 320, gap: 55)
                        .column()
                        .padding(.top, short ? LowHorizon.gap : 0)
                        .padding(.bottom, 24)
                    }
                }
                .onGeometryChange(for: CGFloat.self) {
                    $0.frame(in: .scrollView).minY
                } action: {
                    scrolled = max(0, -$0)
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .skyPull(
                pull, livery: Self.road(app).bus.map(\.color),
                scene: { [app, short] w in short ? .hill(w) : .road(w / roadScale, Self.road(app)) }
            ) {
                await app.pull()
            }
            .background(Color.page)
            .overlay(alignment: .top) {
                Rectangle()
                    .fill(p.sky[0])
                    .frame(height: outer.safeAreaInsets.top)
                    .offset(y: -outer.safeAreaInsets.top)
                    .opacity(outer.safeAreaInsets.top > 0 ? min(1, scrolled / outer.safeAreaInsets.top) : 0)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
        }
        .onChange(of: onScreen && scenePhase == .active, initial: true) { _, shown in app.onScreen = shown }
        .onChange(of: scheme, initial: true) { _, scheme in MapAhead.shared.dark = scheme == .dark }
        .task(id: onScreen && scenePhase == .active) {
            guard onScreen && scenePhase == .active else { return }
            await app.poll()
        }
        .onChange(of: Spoken.announcement(app.answer)) { old, said in
            if old != nil { announce(said) }
        }
        .onChange(of: app.target) { _, _ in closePlanner() }
        .onReceive(NotificationCenter.default.publisher(for: .openTab)) { _ in closePlanner() }
        .onChange(of: app.session) { _, _ in closePlanner() }
        .onChange(of: namesStart) { had, has in if had, !has, searching, editingFrom { closePlanner() } }
        .onChange(of: locator.status) { _, _ in
            if onScreen { Task { await app.load(restart: true) } }
        }
        .onAppear { onScreen = true }
        .onDisappear {
            onScreen = false
            closePlanner()
        }
        .timedCard { CardShown.of(app.leavingSkeleton ? nil : app.answer, now: ServerClock.now) }
        .sheet(isPresented: $reporting) { ReportSheet() }
        .choosesStop()
        .sheet(isPresented: $choosingTime) { ArrivalSheet(time: app.search.arriveBy ?? soonOnCampus()) }
        .compareSheet($comparing, onDismiss: sayLostChoice) {
            CompareSheet(key: $0, answer: app.answer, busy: app.signalling, choice: app.choice, saved: app.savedTimes) {
                app.choose($0, trip: $1)
            }
            .presentationDetents(width == .narrow ? [.medium, .large] : [.large])
            .presentationBackground(Color.page)
            .centredSheet()
        }
        .onChange(of: comparing == nil) { _, isClosed in if isClosed { app.forgetChoice() } }
        .onChange(of: app.choice) { _, choice in
            if let choice, choice.isLost, comparing == nil {
                app.say(choice.said(over: app.answers[choice.target]?.card?.compare), for: 6)
            }
        }
        .onChange(of: app.lostChoice) { sayLostChoice() }
    }

    private func sayLostChoice() {
        if comparing == nil, let said = app.lostChoiceSaid() { app.say(said, for: 6) }
    }

    private static let halvesGap: CGFloat = 32

    private var card: some View {
        TimelineView(.periodic(from: .now, by: 1)) { _ in
            NowGround(shows: NowShows.of(app, now: ServerClock.now), now: ServerClock.now) { comparing = $0 }
                .modifier(CardFades(gone: app.fadingCard != nil || app.leavingSkeleton))
        }
    }

    private var origin: some View {
        Button {
            search(true, from: true)
        } label: {
            HStack(spacing: 6) {
                Text(L("From %@", app.originName(app.search.origin))).lineLimit(1)
                Image(systemName: "pencil")
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .accessibilityIdentifier("journey.from")
    }

    @ViewBuilder private var deadline: some View {
        if app.target != .plan && app.paired {
            TimelineView(.everyMinute) { _ in
                if canGoLater(ServerClock.now) || app.search.arriveBy != nil {
                    HStack(spacing: 8) {
                        Button(app.search.arriveBy.map { L("Arrive by %@", campusTime($0)) } ?? L("Arrive by…")) { choosingTime = true }
                            .frame(minHeight: 44)
                            .accessibilityIdentifier("deadline")
                        if app.search.arriveBy != nil {
                            Button(L("Go now")) { app.select(app.target, search: SearchOptions(origin: app.search.origin)) }
                                .frame(minHeight: 44)
                        }
                    }
                }
            }
        }
    }

    private static func busPlace(_ shows: NowShows, now: Date) -> RoadDrive.Place {
        guard case .journey(_, let j) = shows, let bus = shows.road.bus else { return .zero }
        return RoadDrive.place(due: j.boardDate, color: bus.color, now: now)
    }

    private static func road(_ app: AppModel) -> Road {
        let r = NowShows.of(app, now: ServerClock.now).road
        return r.stop ? r : Road(stop: false, bus: nil, shuttle: r.shuttle)
    }

    private var header: some View {
        HStack {
            NowWordmark()
            Spacer()
        }
        .frame(minHeight: 56)
    }

    private var notices: some View { notices(under: false) }

    @ViewBuilder private func notices(under: Bool) -> some View {
        if app.updateRequired {
            SkyNotice(text: L("Update terminus to keep using it.")) {
                Link(L("Update"), destination: URL(string: Api.updateLink(bundle: Bundle.main.bundleIdentifier))!)
            }
            .padding(.top, under ? 14 : 0)
            .padding(.bottom, under ? 0 : 12)
        }
        TimelineView(.periodic(from: .now, by: 1)) { _ in
            let row = originRow(now: ServerClock.now)
            if row != .none {
                OriginRow(state: row) { search(!(searching && editingFrom), from: true) }
                    .padding(.top, under ? 14 : 0)
                    .padding(.bottom, under ? 0 : 12)
            }
        }
    }

    private var chips: some View {
        let searchInRow = typeSize.isAccessibilitySize
        let allFit = width != .narrow && chipsWidth > 0 && chipsWidth <= chipsRoom
        return HStack(spacing: 8) {
            ScrollViewReader { reader in
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        if short { NowWordmark().padding(.trailing, 8) }
                        NowChip(label: L("Next"), selected: app.target == .plan, id: "chip.next") {
                            search(false)
                            app.select(.plan)
                        }
                        ForEach(app.places, id: \.key) { place in
                            NowChip(label: place.label, selected: app.target == .place(key: place.key)) {
                                search(false)
                                app.select(.place(key: place.key))
                            }
                            .modifier(FadesIn(on: app.leavingSkeleton))
                        }
                        ForEach(app.added) { a in
                            NowChip(label: a.label, selected: isTarget(a), remove: { app.removeAdded(a) }) {
                                search(false)
                                app.select(.code(a.code, label: a.label))
                            }
                            .id(a.code)
                        }
                        if searchInRow { elsewhere }
                    }
                    .onGeometryChange(for: CGFloat.self) {
                        $0.size.width
                    } action: {
                        chipsWidth = $0
                    }
                    .padding(.vertical, 2)
                    .padding(.trailing, allFit ? 0 : FadeEnd.width)
                }
                .onGeometryChange(for: CGFloat.self) {
                    $0.size.width
                } action: {
                    chipsRoom = $0
                }
                .mask {
                    if allFit { Rectangle() } else { FadeEnd() }
                }
                .onChange(of: app.target) { _, t in
                    if case .code(let c, _) = t { withAnimation { reader.scrollTo(c, anchor: .trailing) } }
                }
                .onAppear {
                    if case .code(let c, _) = app.target { reader.scrollTo(c, anchor: .trailing) }
                }
            }
            if !searchInRow { elsewhere }
        }
    }

    private var elsewhere: some View {
        ElsewhereChip(open: searching) { search(!searching) }
    }

    private func closePlanner() {
        searching = false
        choosingTime = false
    }

    private func search(_ open: Bool, from: Bool = false) {
        if open { editingFrom = from }
        withAnimation(still ? nil : open ? .snappy : Motion.out(220)) { searching = open }
    }

    private func isTarget(_ a: AppModel.Added) -> Bool {
        if case .code(let c, _) = app.target { return c == a.code }
        return false
    }

    private var footer: some View {
        let parts = [
            app.error, app.updatedAt.map { L("Updated %@", campusTime($0)) }, app.finding ? L("Finding where you are…") : nil,
        ].compactMap { $0 }
        return HStack(spacing: 0) {
            if app.loading || app.finding {
                ProgressView()
                    .controlSize(.mini)
                    .padding(.trailing, 8)
                    .accessibilityLabel(L("Refreshing"))
            }
            Text(parts.joined(separator: " · "))
                .foregroundStyle(app.error != nil ? Color.bad : Color.muted)
                .announced(app.error)
            if app.answer != nil {
                if !parts.isEmpty { Text(verbatim: " · ").foregroundStyle(Color.muted) }
                Button {
                    app.reportOpened()
                    reporting = true
                } label: {
                    Text(L("Is this wrong?"))
                        .underline()
                        .foregroundStyle(Color.muted)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("report")
            }
        }
        .font(.footnote)
        .frame(minHeight: 28)
        .padding(.top, 10)
    }
}

@MainActor func openAppSettings() {
    if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
}

private struct CardFades: ViewModifier {
    let gone: Bool
    let live: Bool
    @State private var first: Double

    init(gone: Bool, live: Bool = false) {
        (self.gone, self.live) = (gone, live)
        _first = State(initialValue: gone ? 0 : 1)
    }

    func body(content: Content) -> some View {
        content
            .keyframeAnimator(initialValue: first, trigger: gone) { card, shown in
                card.opacity(shown)
            } keyframes: { _ in
                if gone {
                    LinearKeyframe(0, duration: 0.09 * Motion.slow, timingCurve: Motion.outCurve)
                } else {
                    MoveKeyframe(0)
                    LinearKeyframe(1, duration: 0.21 * Motion.slow, timingCurve: Motion.outCurve)
                }
            }
            .onChange(of: gone) { _, gone in if !gone { first = 1 } }
            .allowsHitTesting(live || !gone)
            .accessibilityHidden(gone && !live)
    }
}

private struct NowWordmark: View {
    @Environment(\.inks) private var inks
    var body: some View { Wordmark(size: 24, accent: inks.accent).accessibilityAddTraits(.isHeader) }
}

struct NowChip: View {
    let label: String
    let selected: Bool
    var id: String?
    var remove: (() -> Void)?
    let action: () -> Void
    @Environment(\.inks) private var inks

    var body: some View {
        HStack(spacing: 2) {
            Button(action: action) {
                Text(label)
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(1)
                    .padding(.leading, 14)
                    .padding(.trailing, remove == nil ? 14 : 2)
                    .frame(minHeight: 36)
                    .contentShape(Rectangle())
            }
            .buttonStyle(ChipPress())
            .accessibilityAddTraits(selected ? .isSelected : [])
            .accessibilityIdentifier(id ?? "chip.\(label)")
            if let remove {
                Button(action: remove) {
                    Image(systemName: "xmark")
                        .font(.system(size: 11, weight: .bold))
                        .frame(width: 30, height: 36)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L("Remove %@", label))
            }
        }
        .foregroundStyle(selected ? inks.paper : inks.ink)
        .background(selected ? inks.ink : Color.clear, in: Capsule())
        .overlay(Capsule().strokeBorder(selected ? Color.clear : inks.line.opacity(inks.inSky ? 1.6 : 1), lineWidth: 1))
        .accessibilityElement(children: .contain)
    }
}

private struct FadeEnd: View {
    static let width: CGFloat = 44

    var body: some View {
        HStack(spacing: 0) {
            Rectangle()
            LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing).frame(width: Self.width)
        }
    }
}

struct ElsewhereChip: View {
    let open: Bool
    let action: () -> Void
    @Environment(\.inks) private var inks

    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Image(systemName: "magnifyingglass").font(.footnote.weight(.semibold))
                Text(L("Elsewhere")).font(.subheadline.weight(.semibold)).lineLimit(1)
            }
            .padding(.leading, 10)
            .padding(.trailing, 14)
            .frame(minHeight: 36)
            .contentShape(Capsule())
        }
        .buttonStyle(ChipPress())
        .foregroundStyle(inks.ink)
        .overlay(Capsule().strokeBorder(open ? inks.ink : inks.line.opacity(inks.inSky ? 1.6 : 1), lineWidth: 1))
        .accessibilityAddTraits(open ? .isSelected : [])
        .accessibilityIdentifier("search")
    }
}

struct SkyNotice<Actions: View>: View {
    let text: String
    @ViewBuilder var actions: Actions
    @Environment(\.inks) private var inks

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(text).font(.subheadline)
            actions.font(.subheadline.weight(.semibold)).foregroundStyle(inks.accent)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(inks.pane, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(inks.line))
    }
}

private struct Room: View {
    let height: CGFloat
    let phase: SkyPhase
    let scrolled: CGFloat
    @Environment(\.accessibilityReduceMotion) private var still
    @Environment(\.headSettled) private var settled

    var body: some View {
        let room = HeadHeight.between(NowShows.checking.room, height, settled)
        PullRoom(base: height)
            .background {
                Canvas { g, size in
                    guard phase == .night else { return }
                    let depth = Parallax(still ? 0 : scrolled)
                    guard depth.fade > 0 else { return }
                    g.translateBy(x: 0, y: depth.sky)
                    SkyDraw.starsAndMoon(&g, width: size.width, room: size.height - height + room, alpha: depth.fade, moonRoom: room)
                }
                .accessibilityHidden(true)
            }
    }
}

enum NoticesAt {
    case sky, underCard

    static func of(short: Bool) -> NoticesAt { short ? .underCard : .sky }
}

private struct LowHorizon: View {
    let palette: SkyPalette
    let phase: SkyPhase
    @Environment(\.skyPull) private var pull

    static let height: CGFloat = 52
    static let gap: CGFloat = 8

    var body: some View {
        let m = pull?.picture()
        let pulling = m?.open ?? false
        let paint = pull?.paint
        Canvas { g, size in
            let top = size.height - 58
            SkyDraw.horizon(&g, size: size, top: top, page: .page, p: palette, phase: phase, road: Road(shuttle: false), withSun: false)
            if pulling, let m, let paint {
                PullDraw.hill(&g, m, paint: paint, p: palette, top: top, d: 1, width: size.width, lights: phase.lights)
            }
        }
        .frame(height: Self.height)
        .clipped()
        .accessibilityHidden(true)
    }
}

enum RoadDrive {
    typealias Place = AnimatablePair<Double, AnimatablePair<Double, AnimatablePair<Double, Double>>>

    static func place(due: Date?, color: UInt32, now: Date) -> Place {
        let farEnd = (now.timeIntervalSinceReferenceDate / 60).rounded(.up) * 60 + 900
        func part(_ shift: UInt32) -> Double { Double(color >> shift & 255) }
        return Place(
            min(farEnd, due?.timeIntervalSinceReferenceDate ?? 0), AnimatablePair(part(16), AnimatablePair(part(8), part(0))))
    }

    static func bus(at place: Place, live: Bool, now: Date) -> RoadBus {
        func part(_ v: Double) -> UInt32 { UInt32(min(255, max(0, v)).rounded()) }
        let paint = place.second
        return RoadBus(
            color: part(paint.first) << 16 | part(paint.second.first) << 8 | part(paint.second.second),
            far: max(0, place.first - now.timeIntervalSinceReferenceDate) / 900, live: live)
    }
}

extension EnvironmentValues {
    @Entry fileprivate var joined: CGFloat = 1
}

struct HeadHeight: Layout {
    let before: CGFloat?
    let settled: CGFloat

    static func between(_ before: CGFloat, _ own: CGFloat, _ settled: CGFloat) -> CGFloat { before + (own - before) * settled }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let own = subviews.first?.sizeThatFits(proposal) else { return .zero }
        return CGSize(width: own.width, height: before.map { Self.between($0, own.height, settled) } ?? own.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: proposal)
    }
}

private struct HeadSettles: ViewModifier, Animatable {
    let before: CGFloat?
    var settled: CGFloat

    nonisolated var animatableData: CGFloat {
        get { settled }
        set { settled = newValue }
    }

    func body(content: Content) -> some View {
        HeadHeight(before: before, settled: settled) { content }
            .environment(\.headSettled, settled)
    }
}

private struct Joins: ViewModifier, Animatable {
    var joined: CGFloat

    nonisolated var animatableData: CGFloat {
        get { joined }
        set { joined = newValue }
    }

    func body(content: Content) -> some View { content.environment(\.joined, joined) }
}

private struct DrivenHorizon: View, Animatable {
    var place: RoadDrive.Place
    let road: Road
    let palette: SkyPalette
    let phase: SkyPhase
    let scrolled: CGFloat
    let coming: CGFloat

    nonisolated var animatableData: RoadDrive.Place {
        get { place }
        set { place = newValue }
    }

    var body: some View {
        let bus = road.bus.map { RoadDrive.bus(at: place, live: $0.live, now: ServerClock.now) }
        Horizon(
            road: Road(stop: road.stop, bus: bus, shuttle: road.shuttle), palette: palette, phase: phase, scrolled: scrolled, coming: coming
        )
    }
}

private struct Horizon: View, Animatable {
    let road: Road
    let palette: SkyPalette
    let phase: SkyPhase
    let scrolled: CGFloat
    var coming: CGFloat = 0

    nonisolated var animatableData: CGFloat {
        get { coming }
        set { coming = newValue }
    }

    @Environment(\.accessibilityReduceMotion) private var still
    @Environment(\.skyPull) private var pull
    @Environment(\.joined) private var joined

    var body: some View {
        let m = pull?.picture()
        let pulling = m?.open ?? false
        let paint = pull?.paint
        Canvas { g, size in
            let shown = pulling ? Road(stop: false, bus: nil, shuttle: false) : road
            SkyDraw.horizon(
                &g, size: size, top: 10, page: .page, p: palette, phase: phase, road: shown, far: Parallax(still ? 0 : scrolled).far,
                scale: roadScale, busComing: coming,
                busTurn: coming > 0 ? -coming * Motion.busWheelTurns * 2 * .pi : nil, joined: joined)
            if pulling, let m, let paint {
                PullDraw.road(
                    &g, m, paint: paint, p: palette, top: 10, d: roadScale, sign: roadSign(size.width / roadScale), ownSign: road.stop,
                    live: road.bus?.live != false, lights: phase.lights)
            }
        }
        .frame(height: 10 + horizonHeight)
        .accessibilityHidden(true)
    }
}
