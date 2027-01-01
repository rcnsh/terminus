import SwiftUI

struct SetupHomeStep: View {
    let model: OnboardingModel

    var body: some View {
        ScrollViewReader { reader in
            SetupPage(
                title: L("Where do you live?"),
                sub: L("Your residence and bus stops are saved."), model: model
            ) {
                if let campus = model.campus {
                    SetupHomePicker(model: model, campus: campus)
                        .timed(.getStarted)
                } else if model.message != nil {
                    Button(L("Try again")) { Task { await model.loadCampus() } }
                        .buttonStyle(ChipButtonStyle(filled: true))
                        .arrives(2)
                } else {
                    SetupTilesSkeleton().shimmering().arrives(2)
                }
            }
            .onChange(of: model.locating) { _, said in
                if said != nil { reader.scrollTo(NearestStopButton.answer, anchor: .bottom) }
            }
        }
    }
}

private struct SetupHomePicker: View {
    let model: OnboardingModel
    let campus: Campus
    @State private var all = false
    @State private var seen = false
    @State private var searching = false
    @State private var room: CGFloat = 0
    @Environment(\.dynamicTypeSize) private var type
    @Environment(\.legibilityWeight) private var legibility
    @Environment(\.accessibilityReduceMotion) private var still
    private let locator = Locator.shared

    private static let few = 4

    private enum Cell: Hashable {
        case residence(Campus.Residence)
        case more, off
    }

    var body: some View {
        let stops = model.homeStops
        let residence = model.residence
        let off = model.offCampus ?? (!stops.isEmpty && residence == nil)
        let common = campus.residences.filter { $0.common == true }
        let columns = TileFit.residenceColumns(campus, room: room, size: type, bold: legibility == .bold)
        let (shown, collapsed) = others(chosen: residence, columns: columns)
        let cells = shown.map(Cell.residence) + (collapsed ? [.more] : []) + [.off]

        VStack(alignment: .leading, spacing: 0) {
            if !common.isEmpty {
                SectionLabel(L("Most common")).padding(.bottom, 8).arrives(2)
                SetupTwoColumns(items: common.map(Cell.residence), columns: columns) { cell($0, residence: residence, off: off) }.arrives(3)
                SectionLabel(L("Elsewhere")).padding(.top, 18).padding(.bottom, 8).arrives(4)
            }
            SetupTwoColumns(items: cells, columns: columns) { c in
                let turn = max(0, (cells.firstIndex(of: c) ?? 0) - Self.few)
                cell(c, residence: residence, off: off)
                    .transition(Drift(y: 8).animation(still ? Motion.calm : Motion.out(220, after: 30 * Double(turn))))
            }
            .arrives(5)

            VStack(alignment: .leading, spacing: 0) {
                if off {
                    homeStop(stops)
                        .padding(.top, 16)
                        .transition(Drift(y: 10))
                }
                if !stops.isEmpty {
                    VStack(alignment: .leading, spacing: 0) {
                        SectionLabel(L("Your stops")).padding(.top, 22).padding(.bottom, 8).arrives(0)
                        SetupTwoColumns(
                            items: stops, gap: TileFit.signGap,
                            columns: TileFit.signColumns(stops.map(campus.stopName), room: room, size: type, bold: legibility == .bold)
                        ) { code in
                            let s = campus.stop(code)
                            SetupStopSign(name: s?.name ?? code, services: s?.services ?? [], campus: campus)
                        }
                        .arrives(1)
                        walk.padding(.top, 18).arrives(2)
                    }
                    .pieces(from: CGSize(width: 0, height: 10), lasts: 260, starts: 0, gap: 45)
                    .stages(arriving: seen)
                    .id(stops)
                    .transition(.identity)
                }
            }
            .animation(Motion.out(260), value: off)
            .arrives(6)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onGeometryChange(for: CGFloat.self) {
            $0.size.width
        } action: {
            room = $0
        }
        .onAppear { seen = true }
    }

    private func others(chosen: Campus.Residence?, columns: Int) -> ([Campus.Residence], Bool) {
        let others = campus.residences.filter { $0.common != true }
        guard others.count > Self.few + 1 && !all else { return (others, false) }
        if columns == 1 { return (others.filter { $0 == chosen }, true) }
        var shown = Array(others.prefix(Self.few))
        if let r = chosen, r.common != true, !shown.contains(r) { shown = shown.dropLast() + [r] }
        return (shown, true)
    }

    @ViewBuilder private func cell(_ c: Cell, residence: Campus.Residence?, off: Bool) -> some View {
        switch c {
        case .residence(let r):
            SetupChoiceTile(selected: residence == r && !off, id: "home.\(r.code)") {
                model.offCampus = false
                model.setResidence(r)
            } content: {
                Text(r.name)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Color.ink)
                    .fixedSize(horizontal: false, vertical: true)
                Text(TileFit.walk(to: r, in: campus))
                    .font(.footnote)
                    .foregroundStyle(Color.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityLabel(TileFit.walk(to: r, in: campus, spoken: true))
            }
        case .more:
            SetupChoiceTile(selected: false, id: "home.more") {
                withAnimation(Motion.out(220)) { all = true }
            } content: {
                Text(TileFit.more(campus))
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Color.brand)
                    .fixedSize(horizontal: false, vertical: true)
            }
        case .off:
            SetupChoiceTile(selected: off, id: "home.off") {
                model.offCampus = true
            } content: {
                Text(L("Off campus, or I'll pick a stop"))
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Color.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    @ViewBuilder private func homeStop(_ stops: [String]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            let stop = campus.homeStop(stops.first)
            Button {
                searching = true
            } label: {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(L("Home stop")).font(.caption.weight(.medium)).foregroundStyle(Color.muted)
                        Text(stop?.name ?? stops.first ?? L("Choose a stop"))
                            .font(.body)
                            .foregroundStyle(stops.isEmpty ? Color.faint : Color.ink)
                        if let short = stop?.short { Text(short).font(.footnote).foregroundStyle(Color.muted) }
                    }
                    .multilineTextAlignment(.leading)
                    Spacer()
                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Color.muted)
                }
                .cardStyle(padding: 12, radius: 12)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("home.stop")
            .sheet(isPresented: $searching) {
                HomeStopPicker(groups: campus.homeStops, chosen: stops.first) {
                    model.offCampus = true
                    model.setFirstHomeStop($0)
                }
            }
            NearestStopButton(text: model.locating, stuck: model.isStuck) {
                model.offCampus = true
                await model.pickNearest()
            } search: {
                searching = true
            }
        }
    }

    private var walk: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 12) {
                Text(L("Walk from home to your stop"))
                    .font(.body)
                    .foregroundStyle(Color.ink)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                Text(L("%@ min", "\(model.homeWalkMin)"))
                    .font(.body.weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(Color.ink)
                    .accessibilityHidden(true)
                Stepper(
                    L("Walk from home to your stop"), value: Binding(get: { model.homeWalkMin }, set: { model.setHomeWalk($0) }),
                    in: model.walkRange
                )
                .labelsHidden()
                .accessibilityValue(L("%@ min", "\(model.homeWalkMin)"))
                .accessibilityIdentifier("home.walk")
            }
            SettingsHint(
                L("Used when your location isn't available, and as the shortest walk to your stop when you're in your residence."))
        }
    }
}

struct SetupStopSign: View {
    let name: String
    let services: [String]
    let campus: Campus

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: "bus.fill").font(.footnote).foregroundStyle(Color.brand)
                Text(name)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(Color.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .frame(maxWidth: .infinity, minHeight: 38, alignment: .leading)
            .background(Color.surface2)
            .overlay(alignment: .bottom) { Rectangle().fill(Color.line).frame(height: 1) }
            BusFlow(spacing: 5) {
                ForEach(services, id: \.self) { BusBadge(svc: $0, color: campus.color($0), size: 12) }
            }
            .padding(.horizontal, 11)
            .padding(.vertical, 10)
        }
        .frame(maxHeight: .infinity, alignment: .top)
        .background(Color.surface, in: shape)
        .clipShape(shape)
        .overlay(shape.strokeBorder(Color.line))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(L("%@: %@", name, services.joined(separator: ", ")))
    }
}
