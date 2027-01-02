import AppKit
import CoreLocation
import MapLibre
import SwiftUI

@MainActor @Observable
final class MapModel {
    enum Sheet: Equatable {
        struct Bus: Equatable {
            let id: String
            var stops = false
            var all = false
        }
        case stop(String, from: Bus? = nil)
        case bus(Bus)
    }
    enum BusStatus: Equatable {
        case finding
        case running(Int)
        case noneRunning, unavailable, offline, stale
    }
    struct Spot: Equatable {
        let lat: Double
        let lon: Double
    }

    var campus: CampusMap?
    var style: URL?
    var failed = false
    var selected: String?
    var buses: [LiveBus] = []
    var busAnswers = 0
    var busesStale = false
    private var heardAt: Date?
    var busStatus: BusStatus?
    var aside: CGSize?
    var saysOnlyACount: Bool { if case .running = busStatus { refused == nil && !downloading && !downloadFailed } else { false } }
    var wordsFade: Bool { aside != nil && saysOnlyACount }
    var wordsMove: CGSize { saysOnlyACount ? .zero : aside ?? .zero }
    var sheet: Sheet?
    var board: StopBoard?
    var boardFailed = false
    private var lastBoard: StopBoard?
    var boardAt: Date?
    var me: Spot?
    var downloading = false
    var downloadFailed = false
    private(set) var aim: MapAim? = .campus
    private(set) var aimTurn = 0
    private(set) var zoomSteps = 0
    @ObservationIgnored var drawnBy: CampusMapView.Coordinator?

    enum Refusal: Equatable { case signedOut, outdated }
    var refused: Refusal?
    private var refusedToken: String?
    private var look = (dark: false, zh: false)
    @ObservationIgnored private var opens = 0
    @ObservationIgnored private var draws = 0
    @ObservationIgnored private var opening = false

    func mayAsk() -> Bool {
        switch refused {
        case .signedOut where TokenStore.read() != refusedToken, .outdated where !Outdated.active: refused = nil
        default: break
        }
        return refused == nil
    }

    private func refuse(_ e: ApiError, token: String?, app: AppModel) {
        refused = e.status == 426 ? .outdated : .signedOut
        refusedToken = token
        app.mapRefused()
    }

    private static func refusal(_ error: Error) -> ApiError? {
        guard let e = error as? ApiError, e.status == 401 || e.status == 426 else { return nil }
        return e
    }

    var openStop: String? { if case .stop(let c, _) = sheet { c } else { nil } }
    var openBus: LiveBus? { if case .bus(let b) = sheet { buses.first { $0.id == b.id } } else { nil } }
    var openBusSheet: Sheet.Bus? { if case .bus(let b) = sheet { b } else { nil } }

    func open(dark: Bool, zh: Bool, app: AppModel) async {
        look = (dark, zh)
        await load(app, restyled: true)
    }

    func retry(app: AppModel) async {
        guard opens > 0, !opening, campus == nil || style == nil || downloadFailed else { return }
        await load(app, restyled: false)
    }

    private func load(_ app: AppModel, restyled: Bool) async {
        opens += 1
        opening = true
        let mine = opens
        defer { if mine == opens { (opening, downloading) = (false, false) } }
        if mayAsk(), campus == nil {
            let token = app.currentToken()
            do {
                campus = try await CampusStore.shared.load(
                    self, token: token, refused: { [weak self] e, token in self?.refuse(e, token: token, app: app) }
                ) { [weak self] in self?.campus = $0.map }.map
            } catch {
                if let e = Self.refusal(error) { refuse(e, token: token, app: app) }
            }
        }
        guard mine == opens else { return }
        if restyled || style == nil {
            await redraw()
            guard mine == opens else { return }
        }
        failed = campus == nil || style == nil
        guard !failed else { return }
        downloading = !MapFiles.hasTiles
        do {
            let fresh = try await MapFiles.keepTiles()
            guard mine == opens else { return }
            if fresh || (MapFiles.hasTiles && style.map(MapFiles.readsTiles) == false) {
                await redraw()
                guard mine == opens else { return }
            }
            downloadFailed = false
        } catch {
            guard mine == opens else { return }
            downloadFailed = !MapFiles.hasTiles
        }
    }

    private func redraw() async {
        draws += 1
        let mine = draws
        let drawn = await MapFiles.style(dark: look.dark, zh: look.zh)
        guard mine == draws else { return }
        style = drawn
        if let drawn { MapFiles.dropStyles(except: drawn) }
    }

    func tilesFailed(_ shown: URL) async {
        guard MapFiles.readsTiles(shown), let file = MapFiles.current, !MapFiles.looksLikeTiles(file) else { return }
        MapFiles.dropTiles()
        downloadFailed = true
        await redraw()
    }

    func choose(_ svc: String?) {
        selected = svc == selected ? nil : svc
        if selected == nil { Marks.gaveUp(.mapFirstBus) } else { Marks.began(.mapFirstBus) }
        buses = []
        busesStale = false
        heardAt = nil
        busStatus = selected == nil ? nil : .finding
        if case .bus = sheet { sheet = nil }
        if case .stop(let code, _?) = sheet { sheet = .stop(code) }
        if let selected { head(for: .line(selected)) } else { head(for: openStop.map { .stop($0) }) }
    }

    private func head(for aim: MapAim?) {
        self.aim = aim
        aimTurn += 1
    }

    func backToCampus() {
        Marks.mapMoved()
        head(for: .campus)
    }

    func movedByHand() {
        Marks.mapMoved()
        if aim != nil { aim = nil }
    }

    func zoom(by steps: Int) {
        zoomSteps += steps
        movedByHand()
    }

    func closeSheet() {
        sheet = nil
        if aim?.ofSheet == true { aim = nil }
    }

    nonisolated static func pollDelay(base: TimeInterval, failures: Int, quiet: TimeInterval) -> TimeInterval {
        max(min(base * pow(2, Double(min(failures, 6))), max(base, 60)), quiet)
    }

    @discardableResult
    func refreshBuses(app: AppModel) async -> Bool {
        guard let svc = selected, let q = svc.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed), mayAsk() else { return false }
        let online = app.online
        let token = app.currentToken()
        let list: BusList?
        do {
            list = BusList.parse(try await MapFiles.get("/api/buses?svc=\(q)", token: token))
        } catch {
            if let e = Self.refusal(error) {
                refuse(e, token: token, app: app)
                return false
            }
            if !Task.isCancelled, svc == selected {
                busStatus = online ? .unavailable : .offline
                if let heardAt, Date().timeIntervalSince(heardAt) > 15 { busesStale = true }
            }
            return true
        }
        guard svc == selected else { return false }
        guard let list else {
            busStatus = .unavailable
            return true
        }
        buses = list.buses
        busesStale = list.available && list.stale
        heardAt = Date()
        busAnswers += 1
        busStatus = !list.available ? .unavailable : list.stale ? .stale : list.buses.isEmpty ? .noneRunning : .running(list.buses.count)
        if case .bus(let b) = sheet, !buses.contains(where: { $0.id == b.id }) { closeSheet() }
        if buses.isEmpty { Marks.gaveUp(.mapFirstBus) }
        return false
    }

    func open(stop code: String, from: Sheet.Bus? = nil) {
        if openStop != code {
            board = nil
            lastBoard = nil
            boardFailed = false
        }
        sheet = .stop(code, from: from)
        head(for: .stop(code))
    }

    func open(bus id: String) {
        sheet = .bus(Sheet.Bus(id: id))
        head(for: buses.first { $0.id == id }.map { .spot(lat: $0.lat, lon: $0.lon) })
    }

    func pick(stop: MapStop, from: Sheet.Bus? = nil) {
        open(stop: stop.code, from: from)
        Marks.mapMoved()
        head(for: .stop(stop.code, close: true))
    }

    func back() {
        if case .stop(_, let from?) = sheet, let bus = buses.first(where: { $0.id == from.id }) {
            sheet = .bus(from)
            Marks.mapMoved()
            head(for: .spot(lat: bus.lat, lon: bus.lon, close: true))
        } else {
            closeSheet()
        }
        board = nil
        lastBoard = nil
        boardFailed = false
    }

    @discardableResult
    func refreshBoard(app: AppModel) async -> Bool {
        guard let code = openStop, let q = code.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed), mayAsk() else {
            return false
        }
        if let boardAt, Date().timeIntervalSince(boardAt) > 30 { board = nil }
        let token = app.currentToken()
        var b: StopBoard?
        do {
            b = StopBoard.parse(try await MapFiles.get("/api/arrivals?stop=\(q)&stopped=1", token: token))
        } catch {
            if let e = Self.refusal(error) {
                refuse(e, token: token, app: app)
                return false
            }
            if Task.isCancelled { return false }
        }
        guard code == openStop else { return false }
        if let b { lastBoard = b }
        board = lastBoard
        boardAt = Date()
        boardFailed = b == nil
        return b == nil
    }

    func note(online: Bool) -> String {
        if let refused { return refused.text }
        if boardFailed { return online ? L("Couldn't load the times. Trying again.") : L("Live times need a connection.") }
        guard let board else { return L("Refreshing") }
        return board.available ? L("No buses due") : L("No times right now")
    }

    func locate(_ app: AppModel) async {
        guard !app.needsLocation, !app.locationDenied, let at = await app.whereAmI() else { return }
        me = Spot(lat: at.coordinate.latitude, lon: at.coordinate.longitude)
    }
}

struct MapWindow: View {
    let app: AppModel
    @State private var map = MapModel()
    @State private var window: NSWindow?
    @State private var shown = 0
    @State private var closed = false
    @State private var reopened = 0
    @State private var cover = MapCover()
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack(alignment: .topLeading) {
            if Bundle.main.bundleIdentifier == nil {
                Text(L("The map needs the built app (./build.sh)."))
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if let campus = map.campus, let style = map.style {
                CampusMapView(
                    map: map, campus: campus, style: style, dark: scheme == .dark, still: reduceMotion,
                    cover: cover,
                    drawn: .init(
                        selected: map.selected, buses: map.buses, answers: map.busAnswers, stale: map.busesStale, sheet: map.sheet,
                        me: map.me, aimTurn: map.aimTurn, zoomSteps: map.zoomSteps)
                )
                .id(reopened)
            } else if map.failed {
                Text(map.refused?.text ?? L("The map needs a connection the first time."))
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            if let campus = map.campus {
                VStack(spacing: 8) {
                    Pills(campus: campus, selected: map.selected) { map.choose($0) }
                        .background { StatusChip(text: " ").hidden().onMap { cover.countLine = $0.height } }
                    if map.refused != nil || map.busStatus != nil || map.downloading || map.downloadFailed {
                        words
                            .opacity(map.wordsFade ? 0 : 1)
                            .offset(map.wordsMove)
                            .onMap { cover.words = $0 }
                            .onDisappear { cover.words = .zero }
                    }
                }
                .multilineTextAlignment(.center)
                .padding(.horizontal, 12)
                .padding(.top, 12)
                .frame(maxWidth: .infinity)
                .onMap { cover.top = $0.maxY }
            }
        }
        .overlay(alignment: .bottomLeading) {
            if let campus = map.campus, let sheet = map.sheet {
                Group {
                    switch sheet {
                    case .stop(let code, _): if let stop = campus.stop(code) { StopCard(stop: stop, map: map, campus: campus, app: app) }
                    case .bus:
                        if let bus = map.openBus {
                            let svc = map.selected ?? ""
                            let was = map.openBusSheet
                            BusCard(
                                bus: bus, svc: svc, hex: campus.color(svc), stop: BusCard.stop(for: bus, svc: svc, in: campus),
                                campus: campus, show: { map.pick(stop: $0, from: $1) }, close: { map.closeSheet() },
                                open: was?.stops ?? false, all: was?.all ?? false
                            )
                            .id(bus.id)
                        }
                    }
                }
                .frame(width: 320)
                .onMap { cover.card = $0 }
                .onDisappear { cover.card = .zero }
                .padding(16)
                .padding(.bottom, 12)
            }
        }
        .overlay(alignment: .bottomTrailing) {
            if let campus = map.campus {
                MapControls(map: map, campus: campus)
                    .onMap { cover.buttons = $0 }
                    .padding(.trailing, 14)
                    .padding(.bottom, 36)
            }
        }
        .coordinateSpace(.named(MapCover.space))
        .frame(minWidth: 560, minHeight: 440)
        .background(WindowReader { if window !== $0 { window = $0 } })
        .onExitCommand { map.back() }
        .onAppear {
            Bench.saw(map)
            Marks.mapMade()
        }
        .onReceive(NotificationCenter.default.publisher(for: NSWindow.didChangeOcclusionStateNotification)) { n in
            guard let w = n.object as? NSWindow, w === window else { return }
            if visible {
                shown += 1
                Task { await map.retry(app: app) }
            }
            if visible, closed {
                closed = false
                reopened += 1
                Marks.mapMade()
            } else {
                Marks.map(visible: visible)
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: NSWindow.willCloseNotification)) { n in
            if let w = n.object as? NSWindow, w === window { closed = true }
        }
        .onChange(of: app.stopOnMap, initial: true) { map.show(stopOf: app) }
        .onChange(of: map.campus == nil) { map.show(stopOf: app) }
        .onChange(of: app.online) { if app.online, visible { Task { await map.retry(app: app) } } }
        .task(id: "\(scheme)|\(app.paired)") { await map.open(dark: scheme == .dark, zh: Lang.zh, app: app) }
        .task(id: "\(map.selected ?? "")|\(shown)") {
            guard map.selected != nil else { return }
            var failures = 0
            while !Task.isCancelled {
                if visible { failures = await map.refreshBuses(app: app) ? failures + 1 : 0 }
                try? await Task.sleep(for: .seconds(MapModel.pollDelay(base: 5, failures: failures, quiet: Quiet.wait())))
            }
        }
        .task(id: "\(map.openStop ?? "")|\(shown)") {
            guard map.openStop != nil else { return }
            var failures = 0
            while !Task.isCancelled {
                if visible { failures = await map.refreshBoard(app: app) ? failures + 1 : 0 }
                try? await Task.sleep(for: .seconds(MapModel.pollDelay(base: 15, failures: failures, quiet: Quiet.wait())))
            }
        }
        .task {
            while !Task.isCancelled {
                if visible { await map.locate(app) }
                try? await Task.sleep(for: .seconds(20))
            }
        }
    }

    private var words: some View {
        VStack(spacing: 8) {
            if let refused = map.refused {
                StatusChip(text: refused.text).announced(refused.text)
            } else if let status = map.busStatus {
                StatusChip(text: status.text(map.selected ?? ""))
                    .announced(status.text(map.selected ?? ""), when: [map.selected ?? "", status.heard])
                    .onMap { cover.countShown = $0.height }
                    .onDisappear { cover.countShown = 0 }
            }
            if map.downloading {
                StatusChip(text: L("Downloading the street map (about 4 MB)…"), busy: true)
            } else if map.downloadFailed {
                StatusChip(text: L("The street map hasn’t downloaded yet. Routes and stops are still available."))
            }
        }
    }

    private var visible: Bool { window.map { $0.occlusionState.contains(.visible) && !$0.isMiniaturized } ?? true }
}

extension MapModel.Refusal {
    var text: String {
        switch self {
        case .signedOut: L("This Mac is no longer paired. Open terminus in the menu bar.")
        case .outdated: L("Update terminus to keep using it.")
        }
    }
}

extension MapModel.BusStatus {
    var heard: String {
        if case .running = self { return "running" }
        return "\(self)"
    }

    func text(_ svc: String) -> String {
        switch self {
        case .finding: L("Finding %@ buses…", svc)
        case .running(1): L("1 bus on %@", svc)
        case .running(let n): L("%1$@ buses on %2$@", String(n), svc)
        case .noneRunning: L("No %@ buses running right now.", svc)
        case .unavailable: L("Live buses aren’t available right now.")
        case .offline: L("Live buses need a connection.")
        case .stale: L("Bus positions may be out of date")
        }
    }
}

private struct Pills: View {
    let campus: CampusMap
    let selected: String?
    let choose: (String) -> Void

    var body: some View {
        ViewThatFits(in: .horizontal) {
            row.floatingBar()
            ScrollView(.horizontal, showsIndicators: false) { row }
                .clipShape(Capsule())
                .floatingBar()
        }
    }

    private var row: some View {
        HStack(spacing: 2) {
            ForEach(campus.services, id: \.self) { svc in
                let hex = campus.color(svc)
                let c = Color(hex: hex) ?? .gray
                let on = svc == selected
                Button {
                    choose(svc)
                } label: {
                    HStack(spacing: 5) {
                        Circle().fill(on ? inkOn(hex) : c).frame(width: 8, height: 8)
                        Text(svc).font(.system(size: 12, weight: .semibold))
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .foregroundStyle(on ? inkOn(hex) : .primary)
                    .background(on ? c : .clear, in: Capsule())
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("map.pill.\(svc)")
                .accessibilityLabel(L("%@: show its line and live buses", svc))
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .padding(3)
    }
}

extension View {
    @ViewBuilder fileprivate func floatingBar() -> some View {
        if #available(macOS 26, *) {
            glassEffect(.regular, in: Capsule())
        } else {
            background(.regularMaterial, in: Capsule())
                .shadow(color: .black.opacity(0.12), radius: 3, y: 1)
        }
    }
}

private struct MapControls: View {
    let map: MapModel
    let campus: CampusMap

    var body: some View {
        VStack(spacing: 8) {
            Menu {
                ForEach(campus.stops.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }, id: \.code) { stop in
                    Button(stop.name) { map.pick(stop: stop) }
                }
            } label: {
                Image(systemName: "list.bullet")
            }
            .control(L("Find a stop"))
            if let svc = map.selected, !map.buses.isEmpty {
                Menu {
                    ForEach(map.buses, id: \.id) { bus in
                        let place = bus.at.map { L("At %@", $0) } ?? bus.nextStop.map { L("Next stop: %@", $0) }
                        Button([bus.plate ?? L("%@ bus", svc), place].compactMap { $0 }.joined(separator: " · ")) { map.open(bus: bus.id) }
                    }
                } label: {
                    Image(systemName: "bus")
                }
                .control(L("Find a %@ bus", svc))
            }
            Button {
                map.zoom(by: 1)
            } label: {
                Image(systemName: "plus")
            }
            .keyboardShortcut("+")
            .control(L("Zoom in"))
            .background {
                Button("") { map.zoom(by: 1) }
                    .keyboardShortcut("=")
                    .opacity(0)
                    .focusable(false)
                    .accessibilityHidden(true)
            }
            Button {
                map.zoom(by: -1)
            } label: {
                Image(systemName: "minus")
            }
            .keyboardShortcut("-")
            .control(L("Zoom out"))
            Button {
                map.backToCampus()
            } label: {
                Image(systemName: "building.columns")
            }
            .control(L("Back to campus"))
        }
        .buttonStyle(.plain)
    }
}

extension View {
    fileprivate func control(_ name: String) -> some View {
        self
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .font(.system(size: 14, weight: .medium))
            .frame(width: 30, height: 30)
            .contentShape(Circle())
            .background(.regularMaterial, in: Circle())
            .shadow(color: .black.opacity(0.15), radius: 3, y: 1)
            .help(name)
            .accessibilityLabel(name)
    }
}

struct StatusChip: View {
    let text: String
    var busy = false

    var body: some View {
        HStack(spacing: 6) {
            if busy { ProgressView().controlSize(.small) }
            Text(text).font(.system(size: 12)).foregroundStyle(.secondary)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .floatingBar()
    }
}

private struct SvcTag: View {
    let svc: String
    let hex: String

    var body: some View {
        Text(svc)
            .font(.system(size: 11, weight: .bold))
            .foregroundStyle(inkOn(hex))
            .frame(minWidth: 24)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(Color(hex: hex) ?? .gray, in: RoundedRectangle(cornerRadius: 5, style: .continuous))
    }
}

private struct MapCardFrame<Lead: View, Content: View>: View {
    let title: String
    let sub: String?
    let announce: String
    let close: () -> Void
    var facts: AnyView? = nil
    var footer: AnyView? = nil
    @ViewBuilder let lead: () -> Lead
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ViewThatFits(in: .vertical) {
                scrolled
                ScrollView(.vertical) { scrolled }
            }
            if let footer {
                Divider()
                HStack(spacing: 8) { footer }
                    .controlSize(.small)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)
                    .layoutPriority(1)
            } else {
                Spacer().frame(height: 14)
            }
        }
        .background(.regularMaterial)
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .shadow(color: .black.opacity(0.18), radius: 8, y: 2)
        .announced(announce)
    }

    private var scrolled: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .center, spacing: 12) {
                lead()
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.system(size: 15, weight: .semibold)).accessibilityAddTraits(.isHeader)
                    if let sub { Text(sub).font(.system(size: 12)).foregroundStyle(.secondary) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                CloseButton(close: close)
            }
            .padding([.horizontal, .top], 14)
            if let facts { facts.padding(.horizontal, 14).padding(.top, 10) }
            content().padding(.top, 12)
        }
    }
}

private struct CardTile<Content: View>: View {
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
    var open = true
    var toggle: (() -> Void)? = nil

    var body: some View {
        if let toggle {
            Button(action: toggle) { band }
                .buttonStyle(.plain)
                .accessibilityValue(open ? L("Expanded") : L("Collapsed"))
        } else {
            band.accessibilityAddTraits(.isHeader)
        }
    }

    private var band: some View {
        HStack(spacing: 4) {
            Text(text)
            Spacer(minLength: 6)
            if toggle != nil {
                Image(systemName: "chevron.right")
                    .font(.system(size: 9, weight: .bold))
                    .rotationEffect(.degrees(open ? 90 : 0))
                    .accessibilityHidden(true)
            }
        }
        .font(.system(size: 12, weight: .medium))
        .foregroundStyle(.secondary)
        .padding(.horizontal, 14)
        .frame(maxWidth: .infinity, minHeight: 30)
        .background(Color.primary.opacity(0.06))
        .contentShape(Rectangle())
    }
}

private struct CloseButton: View {
    let close: () -> Void

    var body: some View {
        Button(action: close) { Image(systemName: "xmark").font(.system(size: 11, weight: .semibold)) }
            .buttonStyle(.plain)
            .foregroundStyle(.secondary)
            .help(L("Close"))
            .accessibilityLabel(L("Close"))
    }
}

struct BusCard: View {
    let bus: LiveBus
    let svc: String
    let hex: String
    var stop: MapStop? = nil
    var campus: CampusMap? = nil
    var show: (MapStop, MapModel.Sheet.Bus) -> Void = { _, _ in }
    let close: () -> Void
    @State var open = false
    @State var all = false

    static let shownAfterNext = 4

    static func stop(for bus: LiveBus, svc: String, in campus: CampusMap) -> MapStop? {
        (bus.at != nil ? bus.atCode : bus.nextStopCode).flatMap(campus.stop)
    }

    private var now: MapModel.Sheet.Bus { MapModel.Sheet.Bus(id: bus.id, stops: open, all: all) }

    var body: some View {
        let tint = Color(hex: hex) ?? .gray
        let where_ = bus.at.map { L("At %@", $0) } ?? bus.nextStop.map { L("Next: %@", $0) }
        let title = bus.towards.map { L("Towards %@", $0) } ?? where_ ?? L("%@ bus", svc)
        let sub = bus.towards != nil ? where_ : nil
        MapCardFrame(
            title: title,
            sub: sub,
            announce: L("%@: %@", svc, title),
            close: close,
            facts: AnyView(info),
            footer: stop.map { s in
                AnyView(
                    Button(L("Show %@", s.name)) { show(s, now) }
                        .buttonStyle(.bordered)
                )
            }
        ) {
            CardTile(fill: tint) {
                Text(svc)
                    .font(.system(size: 18, weight: .heavy))
                    .foregroundStyle(inkOn(hex))
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
                    .padding(.horizontal, 4)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(L("%@ bus", svc))
        } content: {
            if !stops.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    SectionBand(text: L("Stops ahead"), open: open) {
                        withAnimation(.easeInOut(duration: 0.2)) { open.toggle() }
                    }
                    if open {
                        VStack(alignment: .leading, spacing: 2) {
                            strip(tint)
                            if past > 1 {
                                Button(all ? L("Show fewer") : L("Show %@ more stops", "\(more)")) {
                                    withAnimation(.easeInOut(duration: 0.2)) { all.toggle() }
                                }
                                .buttonStyle(.link)
                                .font(.system(size: 12, weight: .medium))
                                .padding(.leading, 26)
                                .padding(.top, 2)
                            }
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 6)
                        .transition(.opacity.combined(with: .move(edge: .top)))
                    }
                }
                .clipped()
            }
        }
    }

    private var info: some View {
        HStack(spacing: 10) {
            if let plate = bus.plate {
                Text(plate)
                    .font(.system(size: 11, weight: .medium, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 5)
                    .padding(.vertical, 1)
                    .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(.secondary.opacity(0.5)))
            }
            HStack(spacing: 5) {
                Circle().fill(.secondary).frame(width: 6, height: 6).accessibilityHidden(true)
                Text(bus.moving ? L("Moving") : L("Stopped"))
            }
            if let (filled, color, word) = crowd {
                HStack(alignment: .bottom, spacing: 5) {
                    HStack(alignment: .bottom, spacing: 2) {
                        ForEach(0..<3, id: \.self) { i in
                            RoundedRectangle(cornerRadius: 1)
                                .fill(i < filled ? color : Color.secondary.opacity(0.3))
                                .frame(width: 4, height: [6, 10, 14][i])
                        }
                    }
                    .accessibilityHidden(true)
                    Text(word)
                }
            }
        }
        .font(.system(size: 12))
        .foregroundStyle(.secondary)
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

    private var stops: [String] { bus.upcoming }

    private var stopCodes: [String?] {
        bus.upcoming.indices.map { bus.upcomingCodes.indices.contains($0) ? bus.upcomingCodes[$0] : nil }
    }

    enum Kind { case passed, between, here, next, ahead }
    struct Row {
        let name: String
        let kind: Kind
        var code: String? = nil
    }

    private var past: Int { max(0, stops.count - (1 + Self.shownAfterNext)) }

    var more: Int { all || past <= 1 ? 0 : past }

    var rows: [Row] {
        var r: [Row] = []
        if let at = bus.at {
            r.append(Row(name: at, kind: .here, code: bus.atCode))
        } else if let last = bus.stretch?.last {
            r.append(Row(name: last, kind: .passed, code: bus.passedCode))
            r.append(Row(name: L("On its way"), kind: .between))
        }
        let shown = more == 0 ? stops[...] : stops.prefix(1 + Self.shownAfterNext)
        let codes = stopCodes
        for (i, s) in shown.enumerated() { r.append(Row(name: s, kind: i == 0 ? .next : .ahead, code: codes[i])) }
        return r
    }

    private func strip(_ tint: Color) -> some View {
        let rows = rows
        let more = more
        let grey = Color.secondary.opacity(0.4)
        return VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(rows.enumerated()), id: \.offset) { i, row in
                let above: Color? = i == 0 ? nil : (row.kind == .between || row.kind == .here ? grey : tint)
                let below: Color? = i == rows.count - 1 && more == 0 ? nil : (row.kind == .passed ? grey : tint)
                if row.kind != .between, let campus, let s = row.code.flatMap(campus.stop) {
                    Button {
                        show(s, now)
                    } label: {
                        line(row, tint, above: above, below: below, chevron: true)
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint(L("Show this stop"))
                } else {
                    line(row, tint, above: above, below: below, chevron: false)
                }
            }
            if more > 0 {
                LinearGradient(colors: [tint, tint.opacity(0)], startPoint: .top, endPoint: .bottom)
                    .frame(width: 3, height: 14)
                    .frame(width: 16)
                    .accessibilityHidden(true)
            }
        }
    }

    private func line(_ row: Row, _ tint: Color, above: Color?, below: Color?, chevron: Bool) -> some View {
        let bold = row.kind == .next || row.kind == .here
        return HStack(spacing: 10) {
            ZStack {
                VStack(spacing: 0) {
                    Rectangle().fill(above ?? .clear)
                    Rectangle().fill(below ?? .clear)
                }
                .frame(width: 3)
                marker(row.kind, tint)
            }
            .frame(width: 16)
            .accessibilityHidden(true)
            Text(row.name)
                .font(.system(size: bold ? 13 : 12, weight: bold ? .bold : .regular))
                .foregroundStyle(row.kind == .passed || row.kind == .between ? .secondary : .primary)
                .lineLimit(1)
            Spacer(minLength: 6)
            if chevron {
                Image(systemName: "chevron.right")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(.secondary)
                    .accessibilityHidden(true)
            }
        }
        .frame(height: row.kind == .between ? 20 : 24)
        .opacity(row.kind == .passed ? 0.6 : 1)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityValue(said(row.kind) ?? "")
    }

    private func said(_ kind: Kind) -> String? {
        switch kind {
        case .passed: L("passed")
        case .here: L("here")
        case .next: L("next")
        case .ahead, .between: nil
        }
    }

    @ViewBuilder private func marker(_ kind: Kind, _ tint: Color) -> some View {
        switch kind {
        case .between, .here:
            Circle().fill(tint).frame(width: 10, height: 10)
                .padding(2.5)
                .background(Circle().fill(.white))
                .shadow(color: .black.opacity(0.25), radius: 1)
        case .passed:
            Circle().strokeBorder(Color.secondary, lineWidth: 2).background(Circle().fill(.background)).frame(width: 9, height: 9)
        case .next:
            Circle().strokeBorder(tint, lineWidth: 3).background(Circle().fill(.background)).frame(width: 12, height: 12)
        case .ahead:
            Circle().strokeBorder(tint, lineWidth: 2).background(Circle().fill(.background)).frame(width: 8, height: 8)
        }
    }
}

struct StopCard: View {
    let stop: MapStop
    let map: MapModel
    let campus: CampusMap
    let app: AppModel
    @State var sent = false

    var body: some View {
        MapCardFrame(
            title: stop.name,
            sub: stop.longName.flatMap { $0 == stop.name ? nil : $0 },
            announce: stop.name,
            close: { map.closeSheet() },
            footer: AnyView(footer)
        ) {
            CardTile(fill: Color.secondary.opacity(0.18)) {
                Image(systemName: "mappin.and.ellipse")
                    .font(.system(size: 20, weight: .medium))
                    .foregroundStyle(.primary)
            }
            .accessibilityHidden(true)
        } content: {
            VStack(alignment: .leading, spacing: 0) {
                SectionBand(text: L("Buses here"))
                rows.font(.system(size: 12))
            }
        }
        .onChange(of: stop.code) { sent = false }
    }

    @ViewBuilder private var rows: some View {
        if let board = map.board, !board.rows.isEmpty, map.refused == nil, !map.boardFailed {
            Turning(starts: [board.starts]) { now in times(board, now) }
        } else if let board = map.board, map.refused == nil, map.boardFailed {
            Turning(starts: [board.starts]) { now in
                let stopped = board.rows.split(at: now).stopped
                let unlisted = stop.services.filter { svc in !stopped.contains { $0.svc == svc } }
                VStack(alignment: .leading, spacing: 0) {
                    noted(unlisted)
                    starts(board, stopped, now: now, alone: unlisted.isEmpty)
                }
            }
        } else {
            noted(stop.services)
        }
    }

    private func noted(_ services: [String]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(map.note(online: app.online)).foregroundStyle(.secondary)
            if !services.isEmpty, map.board != nil || map.boardFailed || map.refused != nil {
                HStack(spacing: 5) {
                    ForEach(services, id: \.self) { svc in
                        Button {
                            if map.selected != svc { map.choose(svc) }
                        } label: {
                            SvcTag(svc: svc, hex: campus.color(svc))
                        }
                        .buttonStyle(.plain)
                        .help(L("%@: show its line and live buses", svc))
                    }
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
    }

    private func starts(_ board: StopBoard, _ stopped: [BoardRow], now: Date, alone: Bool) -> some View {
        StartsList(
            starts: board.starts, rows: stopped, now: now, alone: alone, inset: 14, height: 30,
            ground: ground, pick: .init(svc: map.selected, help: help, choose: { map.choose($0.svc) })
        ) {
            SvcTag(svc: $0.svc, hex: campus.color($0.svc))
        }
        .id(stop.code)
    }

    private func times(_ board: StopBoard, _ now: Date) -> some View {
        let (running, stopped) = board.rows.split(at: now)
        return VStack(alignment: .leading, spacing: 0) {
            if running.isEmpty, !board.available {
                Text(map.note(online: app.online)).foregroundStyle(.secondary).padding(.horizontal, 14).padding(.vertical, 8)
            }
            ForEach(Array(running.enumerated()), id: \.offset) { i, r in
                if i > 0 { Divider().padding(.leading, 14) }
                let picked = map.selected == r.svc
                let ends = r.endsNow ? L("Ends here") : nil
                Button {
                    map.choose(r.svc)
                } label: {
                    HStack {
                        SvcTag(svc: r.svc, hex: campus.color(r.svc))
                        if let ends { Text(ends).foregroundStyle(.secondary) }
                        Spacer()
                        Text(Self.time(r)).font(.system(size: 12, weight: r.etaS == nil ? .regular : .semibold)).monospacedDigit()
                            .foregroundStyle(r.etaS == nil ? .secondary : .primary)
                    }
                    .padding(.horizontal, 14)
                    .frame(minHeight: 30)
                    .background(ground(r))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help(help(r))
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(
                    [spokenTimes(L("%@: %@", r.svc, Self.time(r))), ends].compactMap { $0 }.joined(separator: L(", "))
                )
                .accessibilityAddTraits(picked ? [.isButton, .isSelected] : .isButton)
            }
            starts(board, stopped, now: now, alone: running.isEmpty)
        }
        .padding(.top, 4)
    }

    static func time(_ r: BoardRow) -> String { r.etaS == nil ? NearbyBoard.noTime(r) : NearbyBoard.eta(r) }

    private func ground(_ r: BoardRow) -> Color {
        map.selected == r.svc ? (Color(hex: campus.color(r.svc)) ?? .gray).opacity(0.16) : .clear
    }

    private func help(_ r: BoardRow) -> String {
        map.selected == r.svc ? L("%@: hide its line", r.svc) : L("%@: show its line and live buses", r.svc)
    }

    @ViewBuilder private var footer: some View {
        if sent {
            Label(L("Added to terminus in the menu bar"), systemImage: "checkmark")
                .font(.system(size: 12))
                .foregroundStyle(.secondary)
        } else {
            Button(L("Go there")) {
                app.goSomewhere(code: stop.code, label: stop.name)
                sent = true
            }
            .buttonStyle(.borderedProminent)
            .tint(.brand)
        }
        Button(L("Walking directions")) {
            if let u = WalkTo(name: stop.name, lat: stop.lat, lon: stop.lon).mapsURL { NSWorkspace.shared.open(u) }
        }
    }
}

private let nearCampusDeg = 0.027

struct MapCover: Equatable {
    static let space = "map"

    var top: CGFloat = 0
    var countShown: CGFloat = 0
    var words = CGRect.zero
    var countLine: CGFloat = 0
    var card = CGRect.zero
    var buttons = CGRect.zero

    var left: CGFloat { card.maxX }

    var topRoom: CGFloat { countShown == 0 ? top : top - countShown + countLine }

    func area(_ size: CGSize, credit: CGRect) -> VisibleArea {
        let (w, h) = (size.width, size.height)
        var covers = [CGRect(x: 0, y: 0, width: w, height: topRoom)]
        if card != .zero { covers.append(CGRect(x: 0, y: card.minY, width: card.maxX, height: h - card.minY)) }
        if buttons != .zero { covers.append(CGRect(x: buttons.minX, y: buttons.minY, width: w - buttons.minX, height: h - buttons.minY)) }
        covers.append(CGRect(x: 0, y: credit.minY, width: credit.maxX, height: h - credit.minY))
        return VisibleArea(size: size, covers: covers.filter { $0.width > 0 && $0.height > 0 })
    }
}

extension View {
    fileprivate func onMap(_ placed: @escaping (CGRect) -> Void) -> some View {
        onGeometryChange(for: CGRect.self) {
            $0.frame(in: .named(MapCover.space))
        } action: {
            placed($0)
        }
    }
}

struct CampusMapView: NSViewRepresentable {
    let map: MapModel
    let campus: CampusMap
    let style: URL
    let dark: Bool
    let still: Bool
    var cover = MapCover()
    let drawn: Drawn

    struct Drawn: Equatable {
        let selected: String?
        let buses: [LiveBus]
        let answers: Int
        let stale: Bool
        let sheet: MapModel.Sheet?
        let me: MapModel.Spot?
        let aimTurn: Int
        let zoomSteps: Int
    }

    func makeCoordinator() -> Coordinator { Coordinator(map: map, campus: campus) }

    func makeNSView(context: Context) -> MLNMapView {
        let view = SizedMapView(frame: .zero, styleURL: style)
        view.sized = { [weak coordinator = context.coordinator] in
            coordinator?.resized()
        }
        view.delegate = context.coordinator
        view.compass.isHidden = true
        view.zoomControls.isHidden = true
        view.logoView.isHidden = true
        view.isRotateEnabled = false
        view.isPitchEnabled = false
        view.minimumZoomLevel = 13
        view.maximumZoomLevel = 19
        let click = NSClickGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.clicked(_:)))
        click.delaysPrimaryMouseButtonEvents = false
        view.addGestureRecognizer(click)
        context.coordinator.view = view
        context.coordinator.styleURL = style
        return view
    }

    func updateNSView(_ view: MLNMapView, context: Context) {
        let c = context.coordinator
        c.campus = campus
        c.dark = dark
        c.still = still
        c.cover = cover
        if c.styleURL != style {
            c.styleURL = style
            c.loaded = false
            view.styleURL = style
        }
        c.apply()
    }

    static func dismantleNSView(_ view: MLNMapView, coordinator: Coordinator) {
        coordinator.stopAnimating()
        view.delegate = nil
    }

    @MainActor final class Coordinator: NSObject, @preconcurrency MLNMapViewDelegate {
        let map: MapModel
        var campus: CampusMap
        weak var view: MLNMapView?
        var styleURL: URL?
        var dark = false
        var still = false
        var loaded = false
        var cover = MapCover()

        private var slides = Slides()
        private var slidesFor: String?
        private var lastAnswer = 0
        private var link: CADisplayLink?
        private var drawnCampus: CampusMap?
        private var drawnStretch: Data?
        private var drawnMe: Data?
        private var applied: (selected: String?, dark: Bool, stretch: Bool, bus: String?, stale: Bool, stop: String?)?
        private var zoomedSteps = 0
        private var framedMe = false
        private var framed = false
        private var followed: Followed?
        private var goal: MapCamera?
        private var flight = 0
        private var arrived: Int?
        private var streets = false
        private var busesDrawn = false
        private var cameraMoves = false
        private var left: (at: CLLocationCoordinate2D, zoom: Double)?

        private struct Followed: Equatable {
            let turn: Int
            let area: VisibleArea
        }

        init(map: MapModel, campus: CampusMap) {
            self.map = map
            self.campus = campus
            super.init()
            if let was = map.drawnBy { carryOn(from: was) }
            map.drawnBy = self
        }

        private func carryOn(from was: Coordinator) {
            zoomedSteps = was.zoomedSteps
            arrived = was.goal == nil ? was.arrived : nil
            framedMe = was.framedMe
            left = was.framed ? was.view.map { ($0.centerCoordinate, $0.zoomLevel) } : was.left
        }

        private var paper: NSColor { dark ? NSColor(rgb: 0x1A1816) : .white }
        private var ink: NSColor { NSColor(rgb: dark ? 0xF2EFEB : 0x1C1917) }
        private var color: String { campus.color(map.selected) }
        private var path: RoutePath? { map.selected.flatMap { campus.routes[$0]?.path } }

        func mapView(_ mapView: MLNMapView, didFinishLoading style: MLNStyle) {
            build(style)
            loaded = true
            applied = nil
            drawnStretch = nil
            drawnMe = nil
            apply()
            if let styleURL { MapFiles.styleLoaded(styleURL) }
        }

        func mapViewDidFinishRenderingFrame(_ mapView: MLNMapView, fullyRendered: Bool) {
            guard loaded else { return }
            if Marks.waiting(.mapFirstFrame), drawsRoutes(mapView) { Marks.mapDraws(.mapFirstFrame) }
            if Marks.waiting(.mapFirstBus), busesDrawn {
                if draws(map.selected, mapView) {
                    Marks.ended(.mapFirstBus)
                } else if !cameraMoves, !busesInView(mapView) {
                    Marks.gaveUp(.mapFirstBus)
                }
            }
        }

        func mapViewDidFinishRenderingMap(_ mapView: MLNMapView, fullyRendered: Bool) {
            if loaded, streets, fullyRendered { Marks.mapDraws(.mapStreets) }
        }

        private func drawsRoutes(_ view: MLNMapView) -> Bool {
            !view.visibleFeatures(in: view.bounds, styleLayerIdentifiers: ["routes"], predicate: nil).isEmpty
        }

        private func draws(_ svc: String?, _ view: MLNMapView) -> Bool {
            guard let svc else { return false }
            let chosen = NSPredicate(format: "svc == %@", svc)
            return !view.visibleFeatures(in: view.bounds, styleLayerIdentifiers: ["buses"], predicate: chosen).isEmpty
        }

        func mapViewDidFailLoadingMap(_ mapView: MLNMapView, withError error: any Error) {
            guard let failed = mapView.styleURL, failed == styleURL else { return }
            Task { await map.tilesFailed(failed) }
        }

        func mapView(_ mapView: MLNMapView, shouldChangeFrom oldCamera: MLNMapCamera, to newCamera: MLNMapCamera) -> Bool {
            let allowed = allows(mapView, from: oldCamera, to: newCamera)
            if allowed {
                flight += 1
                goal = nil
                map.movedByHand()
            }
            return allowed
        }

        private func allows(_ mapView: MLNMapView, from oldCamera: MLNMapCamera, to newCamera: MLNMapCamera) -> Bool {
            let zoom = mapView.zoomLevel + log2(oldCamera.altitude / newCamera.altitude)
            if abs(zoom - mapView.zoomLevel) > 0.001 { return true }
            let box = centreBox(mapView, zoom: zoom)
            let off = offBy(newCamera.centerCoordinate, box)
            return off == 0 || off < offBy(oldCamera.centerCoordinate, box)
        }

        func mapView(_ mapView: MLNMapView, cameraWillChangeAnimated animated: Bool) { cameraMoves = true }

        func mapView(_ mapView: MLNMapView, cameraDidChangeAnimated animated: Bool) {
            cameraMoves = false
            keepOnMap()
        }

        private func busesInView(_ view: MLNMapView) -> Bool {
            slides.at(Slides.clock).contains { bus in
                let at = view.convert(CLLocationCoordinate2D(latitude: bus.lat, longitude: bus.lon), toPointTo: view)
                let beside = hypot(bus.ox, bus.oy)
                return view.bounds.insetBy(dx: beside, dy: beside).contains(at)
            }
        }

        private var adjusting = false

        func keepOnMap() {
            guard !adjusting, goal == nil, let view, view.bounds.width > 0, view.bounds.height > 0 else { return }
            defer { giveWay() }
            limitZoom(view)
            let box = centreBox(view, zoom: view.zoomLevel)
            let c = view.centerCoordinate
            guard offBy(c, box) > 1e-9 else { return }
            let camera = view.camera
            camera.centerCoordinate = CLLocationCoordinate2D(
                latitude: min(max(c.latitude, box[1]), box[3]), longitude: min(max(c.longitude, box[0]), box[2]))
            adjusting = true
            defer { adjusting = false }
            view.setCamera(camera, withDuration: 0.3, animationTimingFunction: nil)
        }

        private func limitZoom(_ view: MLNMapView) {
            view.minimumZoomLevel = max(13, PanLimit.minZoom(width: view.bounds.width, height: view.bounds.height))
        }

        private func centreBox(_ view: MLNMapView, zoom: Double) -> [Double] {
            let under = cover.card == .zero ? 0 : view.bounds.height - cover.card.minY
            return PanLimit.centre(width: view.bounds.width, height: view.bounds.height, zoom: zoom, left: cover.left, bottom: under)
        }

        private func offBy(_ c: CLLocationCoordinate2D, _ box: [Double]) -> Double {
            max(box[0] - c.longitude, c.longitude - box[2], box[1] - c.latitude, c.latitude - box[3], 0)
        }

        private func build(_ style: MLNStyle) {
            streets = style.source(withIdentifier: "protomaps") != nil
            if style.source(withIdentifier: "protomaps") != nil,
                let bg = style.layer(withIdentifier: "background") as? MLNBackgroundStyleLayer
            {
                if let c = bg.backgroundColor.constantValue as? NSColor { view?.layer?.backgroundColor = c.cgColor }
                style.removeLayer(bg)
            }
            let look = MapLayers.Look(
                paper: paper, ink: ink, edge: paper, edgeAlpha: 1, brand: NSColor(rgb: dark ? 0xFB923C : 0xC2410C),
                ring: Self.ringImage(ink), heading: Self.headingImage())
            MapLayers.build(style, campus: campus, look: look, labelsOwnSource: false)
            drawnCampus = campus
        }

        private func drawCampus(_ style: MLNStyle) {
            guard drawnCampus != nil, drawnCampus != campus else { return }
            drawnCampus = campus
            applied = nil
            MapLayers.redraw(style, campus: campus)
        }

        func apply() {
            guard loaded, let style = view?.style else { return }
            drawCampus(style)
            let selected = map.selected
            let open = map.openBus
            let stretchData = MapGeoJson.stretch(color: color, path: path, open?.stretch)
            let stretchOn = stretchData != MapGeoJson.empty
            let stale = map.busesStale
            let now = (selected, dark, stretchOn, open?.id, stale, map.openStop)
            if applied == nil || applied! != now {
                applied = now
                MapLayers.mark(style, stop: map.openStop)
                (style.layer(withIdentifier: "route-casing") as? MLNLineStyleLayer)?.lineOpacity = NSExpression(
                    forConstantValue: selected == nil ? 0.9 : 0.3)
                (style.layer(withIdentifier: "routes") as? MLNLineStyleLayer)?.lineOpacity = NSExpression(
                    forConstantValue: selected == nil ? 0.9 : 0.18)
                if let on = style.layer(withIdentifier: "route-on") as? MLNLineStyleLayer {
                    on.predicate = NSPredicate(format: "svc == %@", selected ?? "")
                    on.lineOpacity = NSExpression(forConstantValue: stretchOn ? 0.2 : 1)
                }
                let onRoute: Any = selected.map { ["in", " \($0) ", ["get", "services"]] } ?? true
                let fade = MapLayers.E(["case", onRoute, 1, 0.35])
                if let dots = style.layer(withIdentifier: "stops") as? MLNCircleStyleLayer {
                    dots.circleOpacity = fade
                    dots.circleStrokeOpacity = fade
                }
                (style.layer(withIdentifier: "stop-names") as? MLNSymbolStyleLayer)?.textOpacity = MapLayers.E(["case", onRoute, 1, 0.4])
                (style.layer(withIdentifier: "bus-on") as? MLNSymbolStyleLayer)?.predicate = NSPredicate(format: "id == %@", open?.id ?? "")
                style.setImage(Self.busImage(fill: NSColor(hex: color), ring: paper), forName: "bus")
                for id in ["buses", "bus-heading", "bus-on"] {
                    (style.layer(withIdentifier: id) as? MLNSymbolStyleLayer)?.iconOpacity = NSExpression(forConstantValue: stale ? 0.4 : 1)
                }
            }
            if stretchData != drawnStretch {
                drawnStretch = stretchData
                (style.source(withIdentifier: "stretch") as? MLNShapeSource)?.shape = MapLayers.shape(stretchData)
            }
            let meData = map.me.map { MapGeoJson.me(lat: $0.lat, lon: $0.lon) } ?? MapGeoJson.empty
            if meData != drawnMe {
                drawnMe = meData
                (style.source(withIdentifier: "me") as? MLNShapeSource)?.shape = MapLayers.shape(meData)
            }

            if slidesFor != selected {
                slides = Slides()
                slidesFor = selected
                lastAnswer = map.busAnswers - 1
            }
            if map.busAnswers != lastAnswer {
                lastAnswer = map.busAnswers
                slides.update(map.buses, path: path, now: Slides.clock, still: still)
                animate()
            }
            drawBuses()
            camera()
        }

        private func drawBuses() {
            guard let src = view?.style?.source(withIdentifier: "buses") as? MLNShapeSource else { return }
            let svc = map.selected ?? ""
            let color = color
            let features = slides.at(Slides.clock).map { b in
                let f = MLNPointFeature()
                f.coordinate = CLLocationCoordinate2D(latitude: b.lat, longitude: b.lon)
                f.attributes = MapGeoJson.busProperties(svc: svc, color: color, b)
                return f
            }
            src.shape = MLNShapeCollectionFeature(shapes: features)
            busesDrawn = !features.isEmpty
        }

        private func animate() {
            guard link == nil, let view, isShown(view) else { return }
            let l = view.displayLink(target: LinkTarget(self), selector: #selector(LinkTarget.tick))
            l.preferredFrameRateRange = CAFrameRateRange(minimum: 15, maximum: 30, preferred: 30)
            l.add(to: .main, forMode: .common)
            link = l
        }

        func stopAnimating() {
            link?.invalidate()
            link = nil
        }

        private func isShown(_ view: NSView) -> Bool {
            guard let w = view.window else { return false }
            return w.isVisible && !w.isMiniaturized && w.occlusionState.contains(.visible)
        }

        func resized() {
            frameCampus()
            follow()
            keepOnMap()
        }

        func frameCampus() {
            guard !framed, let view, view.bounds.width > 100, view.bounds.height > 100 else { return }
            framed = true
            if let left {
                view.zoomLevel = left.zoom
                view.setCenter(left.at, animated: false)
                if arrived == map.aimTurn { map.movedByHand() }
            }
        }

        static func credit(of view: MLNMapView) -> CGRect {
            let r = view.attributionView.frame.insetBy(dx: -8, dy: -8)
            return view.isFlipped ? r : CGRect(x: r.minX, y: view.bounds.height - r.maxY, width: r.width, height: r.height)
        }

        private func follow() {
            guard let view, view.bounds.width > 100, view.bounds.height > 100, (map.sheet == nil) == (cover.card == .zero) else { return }
            guard let aim = map.aim else {
                followed = nil
                return giveWay()
            }
            let area = cover.area(view.bounds.size, credit: Self.credit(of: view))
            let now = Followed(turn: map.aimTurn, area: area)
            guard now != followed else { return giveWay() }
            let was = followed
            followed = now
            if was?.turn != now.turn, goal != nil { stop(view) }
            limitZoom(view)
            let from = goal ?? MapCamera(lat: view.centerCoordinate.latitude, lon: view.centerCoordinate.longitude, zoom: view.zoomLevel)
            let glide = was?.area.size == area.size || (was == nil && arrived != nil)
            let to = area.camera(
                for: aim, on: campus, open: map.openStop.flatMap(campus.stop), from: from, least: view.minimumZoomLevel,
                arriving: arrived != now.turn)
            arrived = now.turn
            guard let to else { return keepOnMap() }
            move(view, to: to, animated: glide && !still)
        }

        private func giveWay() {
            guard !cameraMoves, goal == nil, let view else { return }
            var aside: CGSize?
            if cover.words != .zero, let open = map.openStop.flatMap(campus.stop) {
                let p = view.convert(CLLocationCoordinate2D(latitude: open.lat, longitude: open.lon), toPointTo: view)
                let at = view.isFlipped ? p : CGPoint(x: p.x, y: view.bounds.height - p.y)
                let free = Free(left: cover.left, right: view.bounds.width, bottom: view.bounds.height)
                aside = Marked(open).keep.stepAside(cover.words, at: at, free: free)
            }
            Task { [map] in if map.aside != aside { map.aside = aside } }
        }

        private func move(_ view: MLNMapView, to: MapCamera, animated: Bool) {
            flight += 1
            let mine = flight
            let at = CLLocationCoordinate2D(latitude: to.lat, longitude: to.lon)
            goal = to
            guard animated else {
                view.zoomLevel = to.zoom
                view.setCenter(at, animated: false)
                goal = nil
                return keepOnMap()
            }
            let camera = MLNMapCamera(
                lookingAtCenter: at, altitude: MLNAltitudeForZoomLevel(to.zoom, 0, to.lat, view.bounds.size), pitch: 0, heading: 0)
            view.setCamera(camera, withDuration: 0.3, animationTimingFunction: CAMediaTimingFunction(name: .easeOut)) { [weak self] in
                guard let self, mine == flight else { return }
                goal = nil
                keepOnMap()
            }
        }

        private func stop(_ view: MLNMapView) {
            flight += 1
            goal = nil
            view.setCenter(view.centerCoordinate, animated: false)
        }

        fileprivate func frame() {
            guard let view, isShown(view) else { return stopAnimating() }
            drawBuses()
            if !slides.moving(Slides.clock) { stopAnimating() }
        }

        private func camera() {
            guard let view else { return }
            frameCampus()
            if map.zoomSteps != zoomedSteps {
                let to = view.zoomLevel + Double(map.zoomSteps - zoomedSteps)
                zoomedSteps = map.zoomSteps
                flight += 1
                goal = nil
                view.setZoomLevel(min(max(to, view.minimumZoomLevel), view.maximumZoomLevel), animated: !still)
            }
            follow()
            if !framedMe, let me = map.me {
                framedMe = true
                if map.aim == .campus,
                    let near = campus.stops.min(by: {
                        pow($0.lat - me.lat, 2) + pow($0.lon - me.lon, 2) < pow($1.lat - me.lat, 2) + pow($1.lon - me.lon, 2)
                    }),
                    abs(near.lat - me.lat) < nearCampusDeg, abs(near.lon - me.lon) < nearCampusDeg
                {
                    map.movedByHand()
                    view.zoomLevel = VisibleArea.closeZoom
                    view.setCenter(CLLocationCoordinate2D(latitude: near.lat, longitude: near.lon), animated: false)
                }
            }
        }

        @objc func clicked(_ g: NSClickGestureRecognizer) {
            guard let view, g.state == .ended else { return }
            let p = g.location(in: view)
            let near = NSRect(x: p.x - 8, y: p.y - 8, width: 16, height: 16)
            if let id = view.visibleFeatures(at: near, styleLayerIdentifiers: ["buses"]).first?.attribute(forKey: "id") as? String {
                map.open(bus: id)
                return
            }
            let codes = view.visibleFeatures(at: near.insetBy(dx: -4, dy: -4), styleLayerIdentifiers: MapLayers.tappedStops).compactMap {
                $0.attribute(forKey: "code") as? String
            }
            let at = view.convert(p, toCoordinateFrom: view)
            if let code = campus.nearest(codes, lat: at.latitude, lon: at.longitude) {
                map.open(stop: code)
            } else {
                map.closeSheet()
            }
        }

        static func busImage(fill: NSColor, ring: NSColor) -> NSImage {
            NSImage(size: NSSize(width: 27, height: 27), flipped: false) { r in
                ring.setFill()
                NSBezierPath(ovalIn: r).fill()
                fill.setFill()
                NSBezierPath(ovalIn: r.insetBy(dx: 2.5, dy: 2.5)).fill()
                return true
            }
        }

        static func ringImage(_ ink: NSColor) -> NSImage {
            NSImage(size: NSSize(width: 40, height: 40), flipped: false) { _ in
                ink.setStroke()
                let p = NSBezierPath(ovalIn: NSRect(x: 3.5, y: 3.5, width: 33, height: 33))
                p.lineWidth = 2.5
                p.stroke()
                return true
            }
        }

        static func headingImage() -> NSImage {
            NSImage(size: NSSize(width: 12, height: 12), flipped: true) { _ in
                let p = NSBezierPath()
                p.move(to: NSPoint(x: 6, y: 1.5))
                p.line(to: NSPoint(x: 9.5, y: 8.5))
                p.line(to: NSPoint(x: 6, y: 6.8))
                p.line(to: NSPoint(x: 2.5, y: 8.5))
                p.close()
                NSColor.white.setFill()
                p.fill()
                return true
            }
        }
    }
}

@MainActor private final class LinkTarget: NSObject {
    weak var coordinator: CampusMapView.Coordinator?

    init(_ coordinator: CampusMapView.Coordinator) { self.coordinator = coordinator }

    @objc func tick(_ link: CADisplayLink) {
        guard let coordinator else { return link.invalidate() }
        coordinator.frame()
    }
}

private final class SizedMapView: MLNMapView {
    var sized: (() -> Void)?

    override func layout() {
        super.layout()
        DispatchQueue.main.async { [weak self] in self?.sized?() }
    }
}

extension NSColor {
    fileprivate convenience init(hex: String) { self.init(rgb: hexRGB(hex) ?? 0x8A939C) }
}
