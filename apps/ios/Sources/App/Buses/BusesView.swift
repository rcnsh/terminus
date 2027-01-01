import SwiftUI
import UIKit

struct BusesView: View {
    @State private var model = BusesModel.shared
    @Environment(AppModel.self) private var app
    @Environment(\.windowWidth) private var width

    var body: some View {
        @Bindable var model = model
        Group {
            if width.panes {
                ListDetail {
                    NavigationStack { BusesHome().listPaneRoot().keyboardRoom() }
                } detail: {
                    NavigationStack(path: pagesOver) {
                        Group {
                            if let first = model.path.first {
                                page(first).environment(\.paneRoot, true)
                            } else {
                                PaneEmpty(text: L("Choose a stop or a service."))
                            }
                        }
                        .id(model.path.first)
                        .keyboardRoom()
                        .navigationDestination(for: BusRoute.self) { page($0).keyboardRoom() }
                    }
                }
            } else {
                NavigationStack(path: $model.path) {
                    BusesHome()
                        .keyboardRoom()
                        .navigationDestination(for: BusRoute.self) { page($0).keyboardRoom() }
                }
            }
        }
        .onChange(of: width.panes, initial: true) { _, panes in model.split = panes }
        .environment(model)
        .overlay(alignment: .top) { NoteView(text: model.note) }
        .task(id: app.session) {
            model.sync()
            await model.loadCampus()
        }
        .onAppear {
            Task { await model.loadProfile() }
        }
        .timed(.tab(.buses)) { model.timesShown }
    }

    private var pagesOver: Binding<[BusRoute]> {
        Binding(get: { Array(model.path.dropFirst()) }, set: { model.path = Array(model.path.prefix(1)) + $0 })
    }

    @ViewBuilder private func page(_ route: BusRoute) -> some View {
        switch route {
        case .stop(let code): BusStopPage(code: code)
        case .line(let svc, let from): BusLinePage(svc: svc, from: from)
        }
    }

    #if DEBUG
        init() {
            guard let code = ProcessInfo.processInfo.environment["TERMINUS_OPEN_STOP"], !BusesView.debugOpened else { return }
            BusesView.debugOpened = true
            DispatchQueue.main.async { AppModel.shared.showInBuses([.stop(code)]) }
        }

        @MainActor private static var debugOpened = false
    #endif
}

struct NoteView: View {
    let text: String?
    var speaks = true

    var body: some View {
        Group {
            if let text {
                Text(text)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Color.page)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .background(Color.ink.opacity(0.92), in: RoundedRectangle(cornerRadius: 22, style: .continuous))
                    .shadow(color: .black.opacity(0.18), radius: 8, y: 2)
                    .padding(.top, 6)
                    .padding(.horizontal, 16)
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .accessibilityIdentifier("buses-note")
                    .announced(speaks ? text : nil)
            }
        }
        .animation(.snappy, value: text)
    }
}

struct BusRefreshing: ViewModifier {
    let id: String?
    let action: () async -> Void
    private let front = InFront.shared
    @Environment(BusesModel.self) private var model

    func body(content: Content) -> some View {
        content.task(id: "\(id ?? "")|\(front.open)") {
            guard front.open, let id else { return }
            while !Task.isCancelled {
                await action()
                let wait = max(BusTimes.refreshS, Quiet.wait())
                let next = Date().addingTimeInterval(wait)
                if id.hasPrefix("pins:") { model.nextPinsAt = next } else { model.nextTimedAt = next }
                try? await Task.sleep(for: .seconds(wait))
            }
        }
    }
}

extension View {
    func busRefreshing(_ id: String?, _ action: @escaping () async -> Void) -> some View {
        modifier(BusRefreshing(id: id, action: action))
    }
}

struct BusesHome: View {
    @Environment(BusesModel.self) private var model
    private let front = InFront.shared
    @State private var handledHomeID = 0
    @State private var query = ""
    @Environment(AppModel.self) private var app
    private let nearby = NearbyTabModel.shared
    @FocusState private var focused: Bool
    @State private var pull = SkyPull()

    private var livery: UInt32? {
        if model.section != .nearby { return model.livery(nil) }
        return nearby.stops?.lazy.compactMap { $0.board.first(where: \.running)?.color }.first.flatMap(hexRGB)
    }

    private var searching: Bool { focused || !query.trimmingCharacters(in: .whitespaces).isEmpty }

    var body: some View {
        let active = app.tab == .buses && !searching && (model.split || model.path.isEmpty)
        let pins = active && model.section == .pinned
        let lines = active && model.section == .services
        ScrollViewReader { proxy in
            ScrollView {
                VStack(spacing: 0) {
                    TabBand(title: L("Buses")).busBandEnd().id("buses-top")
                    BusSearchField(query: $query, focused: $focused)
                        .column()
                        .padding(.top, 16)
                    if searching {
                        BusSearchResults(query: query) { hit in
                            query = ""
                            focused = false
                            switch hit {
                            case .service(let s): model.open(.line(svc: s, from: nil))
                            case .stop(let code, _, _, _): model.open(.stop(code))
                            }
                        }
                    } else {
                        VStack(alignment: .leading, spacing: 0) {
                            Sides(options: [L("Nearby"), L("Pinned"), L("Services")], selected: model.section.rawValue, prefix: "buses") {
                                Timings.drop(.tab(.buses))
                                model.section = BusSection.allCases[$0]
                            }
                            .padding(.vertical, 12)
                            switch model.section {
                            case .nearby: NearbyView()
                            case .pinned: PinnedStops()
                            case .services: ServiceList()
                            }
                        }
                        .column()
                        .padding(.bottom, 24)
                    }
                }
            }
            .onChange(of: model.homeID, initial: true) { _, id in
                guard handledHomeID != id else { return }
                handledHomeID = id
                query = ""
                focused = false
                proxy.scrollTo("buses-top", anchor: .top)
            }
            .scrollDismissesKeyboard(.immediately)
        }
        .background(Color.page)
        .skyPull(pull, enabled: active && !lines, livery: livery, scene: { .hill($0) }) {
            if model.section == .nearby { return await nearby.pull() }
            return await model.pullPins()
        }
        .navigationTitle(L("Buses"))
        .toolbar(.hidden, for: .navigationBar)
        .busSkyChrome(strip: true)
        .busRefreshing(!pins ? nil : "pins:\(model.shownPins):\(model.pinFocus ?? ""):\(model.stopBeside ?? "")") {
            await model.refreshPinned()
        }
        .task(id: "\(front.open)|\(lines)") {
            guard front.open, lines else { return }
            while !Task.isCancelled {
                let wait = max(BusLines.wait(last: model.linesAskedAt, now: Date()), Quiet.wait())
                if wait > 0 {
                    model.noLinesToWaitFor()
                    try? await Task.sleep(for: .seconds(wait))
                }
                if Task.isCancelled { return }
                await model.refreshLines()
            }
        }
    }
}

private struct PinnedStops: View {
    @Environment(BusesModel.self) private var model

    var body: some View {
        switch model.pinsState {
        case .loading:
            StopSignSkeleton().shimmering().skeletonSpoken().padding(.top, 4)
        case .failed:
            VStack(alignment: .leading, spacing: 8) {
                Text(L("Couldn't reach terminus. Check your connection and try again.")).foregroundStyle(Color.muted)
                Button(L("Try again")) { Task { await model.loadProfile() } }
                    .buttonStyle(ChipButtonStyle())
            }
            .padding(.vertical, 8)
        case .ready:
            let pins = model.shownPins
            if pins.isEmpty {
                NoPins()
            } else {
                PinnedPager(pins: pins)
            }
        }
    }
}

private struct PinnedPager: View {
    let pins: [String]
    @Environment(BusesModel.self) private var model
    @State private var heights: [String: CGFloat] = [:]

    private static let gutter: CGFloat = 16

    var body: some View {
        @Bindable var model = model
        let page = BusPinned.page(pins, selected: model.pinSelected)
        VStack(alignment: .leading, spacing: 10) {
            PinSegments(codes: pins, names: pins.map(model.pinName), selected: page) { code in
                withAnimation(.snappy) { model.pinSelected = code }
            }
            NearbySigns(inset: 2 * Self.gutter) { cols in
                ScrollView(.horizontal) {
                    HStack(alignment: .top, spacing: 0) {
                        ForEach(pins, id: \.self) { code in
                            sign(code, cols)
                                .fixedSize(horizontal: false, vertical: true)
                                .onGeometryChange(for: CGFloat.self) {
                                    $0.size.height
                                } action: {
                                    heights[code] = $0
                                }
                                .padding(.horizontal, Self.gutter)
                                .containerRelativeFrame(.horizontal)
                                .id(code)
                        }
                        AddPin()
                            .fixedSize(horizontal: false, vertical: true)
                            .onGeometryChange(for: CGFloat.self) {
                                $0.size.height
                            } action: {
                                heights[BusPinned.addPage] = $0
                            }
                            .padding(.horizontal, Self.gutter)
                            .containerRelativeFrame(.horizontal)
                            .id(BusPinned.addPage)
                    }
                    .frame(height: page.flatMap { heights[$0] }, alignment: .top)
                    .animation(.snappy, value: page)
                    .scrollTargetLayout()
                }
                .scrollTargetBehavior(.paging)
                .scrollIndicators(.hidden)
                .scrollPosition(id: $model.pinSelected)
            }
            .padding(.horizontal, -Self.gutter)
        }
        .onChange(of: model.chosen, initial: true) { showOpenPin() }
        .onChange(of: pins) { showOpenPin() }
    }

    private func showOpenPin() {
        if case .stop(let code) = model.chosen, pins.contains(code), model.pinSelected != code { model.pinSelected = code }
    }

    private func sign(_ code: String, _ cols: NearbyColumns) -> some View {
        TimelineView(.periodic(from: .now, by: 1)) { _ in
            let answered = model.pinnedStop(code, now: ServerClock.now)
            let stop = answered ?? NearbyStop(placeholder: code, name: model.pinName(code))
            let cells = stop.board.filter(\.running).map(NearbyCells.cells)
            let note =
                answered != nil
                ? L("No buses are running here now")
                : model.pinnedMissing.contains(code)
                    ? L("No live data")
                    : model.pinnedFailed.contains(code)
                        ? L("Couldn't reach terminus. Check your connection and try again.") : nil
            let pending = note == nil ? model.campus?.stop(code)?.services ?? [] : nil
            VStack(alignment: .leading, spacing: 8) {
                StopSign(
                    stop: stop, cells: cells, cols: cols, note: note, pending: pending, listsStopped: answered != nil,
                    onStop: { model.open(.stop(code)) }
                ) {
                    svc in
                    model.open(.line(svc: svc, from: code))
                }
                .chosenCard(model.chosen == .stop(code), radius: 14)
                if cells.joined().contains(where: { $0.mark == "~" }) {
                    Text(L("~ is an estimate, not a live time."))
                        .font(.footnote)
                        .foregroundStyle(Color.muted)
                        .padding(.horizontal, 6)
                }
            }
        }
    }
}

private struct PinSegments: View {
    let codes: [String]
    let names: [String]
    let selected: String?
    let onSelect: (String) -> Void
    @Namespace private var even
    @Namespace private var rolling

    var body: some View {
        ScrollViewReader { proxy in
            ViewThatFits(in: .horizontal) {
                EvenRow(spacing: 4) { segments(fill: true, in: even) }
                    .segmentTrack(codes.first { $0 == selected }, in: even)
                ScrollView(.horizontal) {
                    HStack(spacing: 4) { segments(fill: false, in: rolling) }
                        .segmentTrack(codes.first { $0 == selected }, in: rolling)
                }
                .scrollIndicators(.hidden)
            }
            .onChange(of: selected) {
                guard let selected else { return }
                withAnimation(.snappy) { proxy.scrollTo(selected, anchor: .center) }
            }
            .onAppear { if let selected { proxy.scrollTo(selected, anchor: .center) } }
        }
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isTabBar)
    }

    private func segments(fill: Bool, in track: Namespace.ID) -> some View {
        ForEach(Array(codes.enumerated()), id: \.element) { i, code in
            Segment(text: names[i], on: code == selected, lines: 1, wide: fill) { onSelect(code) }
                .matchedGeometryEffect(id: code, in: track)
                .id(code)
                .accessibilityIdentifier("pinned-\(code)")
        }
    }
}

private struct EvenRow: Layout {
    var spacing: CGFloat

    private func width(_ proposal: ProposedViewSize, _ subviews: Subviews) -> CGFloat {
        let gaps = spacing * CGFloat(max(0, subviews.count - 1))
        let need = (subviews.map { $0.sizeThatFits(.unspecified).width }.max() ?? 0) * CGFloat(subviews.count) + gaps
        guard let w = proposal.width, w.isFinite else { return need }
        return max(need, w)
    }

    private func column(_ width: CGFloat, _ count: Int) -> CGFloat {
        count == 0 ? 0 : (width - spacing * CGFloat(count - 1)) / CGFloat(count)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let w = width(proposal, subviews)
        let col = column(w, subviews.count)
        let h = subviews.map { $0.sizeThatFits(ProposedViewSize(width: col, height: nil)).height }.max() ?? 0
        return CGSize(width: w, height: h)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let col = column(bounds.width, subviews.count)
        for (i, v) in subviews.enumerated() {
            v.place(
                at: CGPoint(x: bounds.minX + CGFloat(i) * (col + spacing), y: bounds.minY), anchor: .topLeading,
                proposal: ProposedViewSize(width: col, height: bounds.height))
        }
    }
}

private struct AddPin: View {
    var body: some View {
        VStack(spacing: 8) {
            Pushpin().foregroundStyle(Color.muted).accessibilityHidden(true)
            Text(L("Pin another stop")).font(.headline).foregroundStyle(Color.ink)
        }
        .multilineTextAlignment(.center)
        .padding(.horizontal, 18)
        .padding(.vertical, 22)
        .frame(maxWidth: .infinity, minHeight: 180)
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(
                Color.line, style: StrokeStyle(lineWidth: 1.5, dash: [6, 4]))
        )
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("pinned-add")
    }
}

private struct NoPins: View {
    var body: some View {
        HStack(spacing: 12) {
            Pushpin().foregroundStyle(Color.muted).accessibilityHidden(true)
            Text(L("Pin a stop to see its arrivals here."))
                .foregroundStyle(Color.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(
                Color.line, style: StrokeStyle(lineWidth: 1.5, dash: [6, 4]))
        )
        .padding(.top, 4)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("pinned-none")
    }
}

private struct ServiceList: View {
    @Environment(BusesModel.self) private var model
    @Environment(\.listPane) private var listPane
    @State private var badge: CGFloat = 0

    var body: some View {
        if let campus = model.campus {
            VStack(spacing: 0) {
                ForEach(Array(campus.services.enumerated()), id: \.element) { i, svc in
                    if i > 0 { Divider().overlay(Color.line) }
                    let route = campus.routes[svc]
                    let name = route?.name
                    let count = model.lineCounts[svc]
                    Button {
                        model.open(.line(svc: svc, from: nil))
                    } label: {
                        row(svc, color: campus.color(svc), name: name, via: route?.via, count: count)
                    }
                    .buttonStyle(BusRowPress())
                    .chosenRow(model.chosen.map { if case .line(svc, _) = $0 { true } else { false } } ?? false)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(BusLines.spoken(svc: svc, name: name, via: route?.via, count: count))
                    .accessibilityAddTraits(.isButton)
                    .accessibilityHint(L("See the %@ line", svc))
                    .accessibilityIdentifier("service-\(svc)")
                }
            }
            .cardStyle(padding: 0)
            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        } else {
            skeleton
        }
    }

    private var skeleton: some View {
        VStack(spacing: 0) {
            ForEach(0..<6, id: \.self) { i in
                if i > 0 { Divider().overlay(Color.line) }
                HStack(spacing: 12) {
                    SkeletonBar(width: 46, height: 32, radius: 9)
                    VStack(alignment: .leading, spacing: 2) {
                        SkeletonLine(font: .body.weight(.semibold), fraction: SkeletonWidths.name(i))
                        SkeletonLine(font: .subheadline, fraction: SkeletonWidths.sub(i))
                    }
                    Spacer(minLength: 8)
                    SkeletonBar(width: 44, height: 12)
                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Color.line)
                }
                .padding(.leading, 14)
                .padding(.trailing, 10)
                .padding(.vertical, 10)
                .frame(minHeight: 56)
            }
        }
        .shimmering()
        .cardStyle(padding: 0)
        .skeletonSpoken()
    }

    @ViewBuilder private func row(_ svc: String, color: String?, name: String?, via: String?, count: LineCount?) -> some View {
        if listPane {
            paneRow(svc, color: color, name: name, via: via, count: count)
        } else {
            phoneRow(svc, color: color, name: name, via: via, count: count)
        }
    }

    private func badge(_ svc: String, _ color: String?) -> some View {
        BusChip(svc: svc, color: color, width: badge)
            .onGeometryChange(for: CGFloat.self) {
                $0.size.width
            } action: {
                badge = max(badge, $0)
            }
    }

    @ViewBuilder private func out(_ count: LineCount?) -> some View {
        if let count {
            HStack(spacing: 6) {
                if BusLines.showsDot(count) { BusLiveDot() }
                Text(verbatim: count.outText).font(.subheadline).foregroundStyle(Color.muted)
            }
            .fixedSize()
        }
    }

    private var chevron: some View {
        Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Color.faint)
    }

    private func phoneRow(_ svc: String, color: String?, name: String?, via: String?, count: LineCount?) -> some View {
        HStack(spacing: 12) {
            badge(svc, color)
            VStack(alignment: .leading, spacing: 2) {
                if let name { Text(verbatim: name).font(.body.weight(.semibold)).foregroundStyle(Color.ink) }
                if let via { Text(verbatim: via).font(.subheadline).foregroundStyle(Color.muted) }
            }
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 8)
            out(count)
            chevron
        }
        .padding(.leading, 14)
        .padding(.trailing, 10)
        .padding(.vertical, 10)
        .frame(minHeight: 56)
        .contentShape(Rectangle())
    }

    private func paneRow(_ svc: String, color: String?, name: String?, via: String?, count: LineCount?) -> some View {
        HStack(spacing: 10) {
            badge(svc, color)
            VStack(alignment: .leading, spacing: 2) {
                if let name { Text(verbatim: name).font(.body.weight(.semibold)).foregroundStyle(Color.ink) }
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    if let via { Text(verbatim: via).font(.subheadline).foregroundStyle(Color.muted) }
                    Spacer(minLength: 0)
                    out(count)
                }
            }
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            chevron
        }
        .padding(.leading, 12)
        .padding(.trailing, 10)
        .padding(.vertical, 10)
        .frame(minHeight: 56)
        .contentShape(Rectangle())
    }
}

private struct Pushpin: View {
    var filled = false
    @ScaledMetric(relativeTo: .body) private var scaledSize: CGFloat = 22

    var body: some View {
        let size = min(scaledSize, 40)
        let scale = size / 24
        let pin = Path { path in
            path.addLines([
                CGPoint(x: 7.5, y: 3.5), CGPoint(x: 16.5, y: 3.5), CGPoint(x: 16, y: 10), CGPoint(x: 18.5, y: 13),
                CGPoint(x: 18.5, y: 15), CGPoint(x: 5.5, y: 15), CGPoint(x: 5.5, y: 13), CGPoint(x: 8, y: 10),
            ])
            path.closeSubpath()
            path.move(to: CGPoint(x: 12, y: 15))
            path.addLine(to: CGPoint(x: 12, y: 22))
        }.applying(CGAffineTransform(scaleX: scale, y: scale))
        ZStack {
            if filled { pin.fill() }
            pin.stroke(style: StrokeStyle(lineWidth: 1.8 * scale, lineCap: .round, lineJoin: .round))
        }
        .frame(width: size, height: size)
        .rotationEffect(.degrees(42))
    }
}

private struct PinMark: View {
    let on: Bool
    let off: Color
    @Environment(\.inks) private var inks
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        ZStack {
            Pushpin(filled: on)
                .foregroundStyle(on ? inks.accent : off)
                .id(on)
                .transition(AsymmetricTransition(insertion: Drift(grows: 0.7), removal: OpacityTransition()))
        }
        .animation(still ? nil : Motion.out(220), value: on)
    }
}

struct BusPinButton: View {
    let code: String
    let name: String
    private let model = BusesModel.shared
    @Environment(\.inks) private var inks

    var body: some View {
        let pinned = model.pins.contains(code)
        Button {
            model.togglePin(code)
        } label: {
            PinMark(on: pinned, off: Color.muted)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(pinned ? L("Unpin %@", name) : L("Pin %@", name))
        .accessibilityAddTraits(pinned ? .isSelected : [])
        .accessibilityIdentifier("pin-\(code)")
    }
}

private struct BusSearchField: View {
    @Binding var query: String
    var focused: FocusState<Bool>.Binding

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(Color.muted).accessibilityHidden(true)
            TextField("", text: $query, prompt: Text(L("Search a stop or service")).foregroundStyle(Color.muted))
                .focused(focused)
                .submitLabel(.search)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
                .foregroundStyle(Color.ink)
                .accessibilityLabel(L("Search a stop or service"))
                .accessibilityIdentifier("buses-search")
            if !query.isEmpty || focused.wrappedValue {
                Button {
                    query = ""
                    focused.wrappedValue = false
                } label: {
                    Image(systemName: "xmark.circle.fill").foregroundStyle(Color.muted)
                }
                .accessibilityLabel(L("Close"))
                .accessibilityIdentifier("buses-search-close")
            }
        }
        .padding(.horizontal, 12)
        .frame(minHeight: 48)
        .background(Color.surface2, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Color.line))
    }
}

private struct BusSearchResults: View {
    let query: String
    let onPick: (BusHit) -> Void
    @Environment(BusesModel.self) private var model
    @Environment(\.listPane) private var listPane

    var body: some View {
        let campus = model.campus
        let index = campus.map(BusSearch.index) ?? []
        let hits = BusSearch.search(query, in: index)
        VStack(alignment: .leading, spacing: 0) {
            if hits.isEmpty && campus != nil {
                Text(L("No stop or service by that name")).foregroundStyle(Color.muted).padding(.vertical, 12)
                    .padding(.horizontal, listPane ? 12 : 0)
            }
            ForEach(Array(hits.enumerated()), id: \.element.id) { i, hit in
                if i == 0 || hits[i - 1].isService != hit.isService {
                    SectionLabel(hit.isService ? L("Services") : L("Stops")).padding(.top, 16).padding(.bottom, 4)
                        .padding(.horizontal, listPane ? 12 : 0)
                }
                Button {
                    onPick(hit)
                } label: {
                    row(hit, campus)
                }
                .buttonStyle(BusRowPress())
                .chosenRow(chosen(hit))
                .accessibilityIdentifier("hit-\(hit.id)")
                Divider().overlay(Color.line)
            }
        }
        .column(gutter: listPane ? 4 : 16)
        .padding(.bottom, 24)
    }

    private func chosen(_ hit: BusHit) -> Bool {
        switch (hit, model.chosen) {
        case (.service(let svc), .line(let open, _)?): svc == open
        case (.stop(let code, _, _, _), .stop(let open)?): code == open
        default: false
        }
    }

    @ViewBuilder private func row(_ hit: BusHit, _ campus: BusCampus?) -> some View {
        HStack(spacing: 12) {
            switch hit {
            case .service(let svc):
                BusChip(svc: svc, color: campus?.color(svc))
                let n = campus?.stops.filter { $0.services.contains(svc) }.count ?? 0
                if n > 0 { Text(L("%@ stops", "\(n)")).foregroundStyle(Color.muted) }
            case .stop(let code, let name, let services, _):
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: name).font(.body.weight(.semibold)).foregroundStyle(Color.ink)
                    HStack(spacing: 6) {
                        Text(verbatim: code).font(.caption.weight(.medium)).foregroundStyle(Color.muted)
                        ForEach(services, id: \.self) { BusBadge(svc: $0, color: campus?.color($0), size: 11, even: true) }
                    }
                }
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Color.faint).accessibilityHidden(true)
        }
        .padding(.vertical, 10)
        .padding(.horizontal, listPane ? 12 : 0)
        .contentShape(Rectangle())
    }
}

struct BusStopHeader: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let code: String
    @Environment(BusesModel.self) private var model
    @Environment(\.inks) private var inks

    var body: some View {
        let shown = model.pageBoard(code)
        let pinned = model.pins.contains(shown)
        HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: model.stopName(shown))
                    .font(.title.weight(.heavy))
                    .foregroundStyle(inks.ink)
                    .lineLimit(typeSize.isAccessibilitySize ? 4 : 2)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("stop-name")
                HStack(spacing: 8) {
                    Text(verbatim: shown).font(.caption.weight(.semibold)).tracking(0.8)
                    Text(L("Pinned")).font(.caption)
                        .opacity(pinned ? 1 : 0)
                        .animation(Motion.ease(180), value: pinned)
                        .accessibilityHidden(!pinned)
                }
                .id(shown)
                .foregroundStyle(inks.muted)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if model.pinsState == .ready {
                Button {
                    model.togglePin(shown)
                } label: {
                    PinMark(on: pinned, off: inks.muted)
                        .frame(width: 44, height: 44)
                        .background(inks.raised, in: Circle())
                        .overlay(Circle().strokeBorder(inks.line))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(pinned ? L("Unpin this stop") : L("Pin this stop"))
                .accessibilityIdentifier("buses-pin")
            }
        }
        .padding(.top, 8)
    }
}

struct BusStopBody: View {
    let code: String
    @Environment(BusesModel.self) private var model

    var body: some View {
        let own = model.boards[code]
        let opposite = own?.opposite
        let across = opposite != nil && model.across.contains(code)
        let shown = across ? opposite! : code
        let board = model.boards[shown]
        VStack(alignment: .leading, spacing: 12) {
            if let own, let opposite {
                Sides(
                    options: own.oppositeAcross
                        ? [L("This side"), L("Across the road")] : [own.name, own.oppositeName ?? model.stopName(opposite)],
                    selected: across ? 1 : 0
                ) {
                    model.setAcross(code, $0 == 1)
                }
            }
            BusBoardCard(
                board: board, failed: model.failed.contains(shown), colors: model.campus?.colors ?? [:],
                services: model.campus?.stop(shown)?.services ?? []
            ) { row in
                model.path.append(.line(svc: row.svc, from: shown))
            }
            if let board { BusBoardFoot(board: board) }
        }
        .padding(.top, 12)
    }
}

private struct Sides: View {
    let options: [String]
    let selected: Int
    var prefix = "side"
    let onSelect: (Int) -> Void
    @Namespace private var track

    var body: some View {
        HStack(spacing: 4) {
            ForEach(Array(options.enumerated()), id: \.offset) { i, text in
                Segment(text: text, on: i == selected) { onSelect(i) }
                    .matchedGeometryEffect(id: i, in: track)
                    .accessibilityIdentifier("\(prefix)-\(i)")
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .segmentTrack(selected, in: track)
    }
}

private struct Segment: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let text: String
    let on: Bool
    var lines = 2
    var wide = true
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(verbatim: text)
                .font(.subheadline.weight(on ? .bold : .medium))
                .foregroundStyle(on ? Color.ink : Color.muted)
                .multilineTextAlignment(.center)
                .lineLimit(typeSize.isAccessibilitySize ? lines * 2 : lines)
                .padding(.vertical, 9)
                .padding(.horizontal, wide ? 8 : 14)
                .frame(maxWidth: wide ? .infinity : nil, maxHeight: .infinity)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? [.isSelected] : [])
    }
}

private struct SegmentPill<ID: Hashable>: View {
    let selected: ID?
    let track: Namespace.ID
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        ZStack {
            if let selected {
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(Color.surface)
                    .shadow(color: .black.opacity(0.08), radius: 2, y: 1)
                    .matchedGeometryEffect(id: selected, in: track, isSource: false)
            }
        }
        .animation(still ? nil : Motion.inOut(180), value: selected)
    }
}

extension View {
    fileprivate func segmentTrack<ID: Hashable>(_ selected: ID?, in track: Namespace.ID) -> some View {
        background { SegmentPill(selected: selected, track: track) }
            .padding(4)
            .background(Color.surface2, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Color.line))
    }
}

struct BusStopPage: View {
    let code: String
    @Environment(BusesModel.self) private var model
    @State private var pull = SkyPull()

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                SkyBand(moonLow: true) {
                    VStack(alignment: .leading, spacing: 0) {
                        PullRoom(below: 8)
                        BusStopHeader(code: code).column()
                    }
                }
                .busBandEnd()
                BusStopBody(code: code).column().padding(.bottom, 24)
            }
        }
        .background(Color.page)
        .skyPull(pull, livery: model.livery(code), scene: { .hill($0) }) { await model.pullPage(code) }
        .busRefreshing("stop:\(code):\(model.across.contains(code))") { await model.refreshPage(code) }
        .skyPage(title: model.stopName(code))
    }
}

extension View {
    func skyPage(title: String) -> some View { modifier(SkyPage(title: title)) }
}

private struct SkyPage: ViewModifier {
    let title: String
    @Environment(\.colorScheme) private var scheme
    private let sky = SkyClock.shared

    func body(content: Content) -> some View {
        let light = SkyPalette.of(sky.phase, dark: scheme == .dark).lightInk
        let page =
            content
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .principal) { Color.clear.frame(width: 1, height: 1) } }
            .busSkyChrome(strip: false)
        if #available(iOS 26, *) {
            page
        } else {
            page.toolbarColorScheme(light ? .dark : nil, for: .navigationBar).tint(Inks.sky(light: light).ink)
        }
    }
}

@MainActor @Observable
final class BandTracker {
    private(set) var moved = false
    private(set) var past = false
    @ObservationIgnored private var rest: CGFloat?

    func saw(top: CGFloat, bottom: CGFloat) {
        let r = rest ?? top
        if rest == nil { rest = r }
        let m = top < r - 1
        let p = bottom < r + 8
        if m != moved { moved = m }
        if p != past { past = p }
    }
}

extension View {
    func busBandEnd() -> some View { modifier(BandMark()) }

    func busSkyChrome(strip: Bool) -> some View { modifier(BusSkyChrome(strip: strip)) }
}

private struct BandMark: ViewModifier {
    @Environment(BandTracker.self) private var tracker: BandTracker?

    func body(content: Content) -> some View {
        content.background(
            GeometryReader { g in
                let f = g.frame(in: .global)
                Color.clear
                    .onAppear { tracker?.saw(top: f.minY, bottom: f.maxY) }
                    .onChange(of: f.minY) { _, _ in tracker?.saw(top: f.minY, bottom: f.maxY) }
            })
    }
}

private struct BusSkyChrome: ViewModifier {
    let strip: Bool
    @Environment(\.colorScheme) private var scheme
    @State private var band = BandTracker()
    private let sky = SkyClock.shared

    private var inset: CGFloat {
        (UIApplication.shared.connectedScenes.first as? UIWindowScene)?.keyWindow?.safeAreaInsets.top ?? 0
    }

    func body(content: Content) -> some View {
        let lightSky = SkyPalette.of(sky.phase, dark: scheme == .dark).lightInk
        content
            .environment(band)
            .overlay(alignment: .top) {
                if strip && band.moved {
                    Rectangle().fill(.bar)
                        .environment(\.colorScheme, band.past ? scheme : (lightSky ? .dark : .light))
                        .frame(height: inset)
                        .ignoresSafeArea(edges: .top)
                }
            }
            .statusBar(light: band.past ? scheme == .dark : (lightSky || scheme == .dark))
    }
}
