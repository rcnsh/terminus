import SwiftUI

struct StepTarget: Decodable, Hashable, Sendable {
    let fields: [String: String]

    private struct Key: CodingKey {
        let stringValue: String
        var intValue: Int? { nil }
        init(stringValue: String) { self.stringValue = stringValue }
        init?(intValue: Int) { nil }
    }

    init(svc: String, stop: String, board: String) { fields = ["svc": svc, "stop": stop, "board": board] }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: Key.self)
        var fields: [String: String] = [:]
        for k in c.allKeys { if let v = c.string(k) { fields[k.stringValue] = v } }
        guard ["svc", "stop", "board"].allSatisfy({ fields[$0] != nil }) else {
            throw DecodingError.dataCorrupted(
                .init(codingPath: d.codingPath, debugDescription: "a bus to choose needs svc, stop and board"))
        }
        self.fields = fields
    }

    var svc: String? { fields["svc"] }
    var stop: String? { fields["stop"] }
    var board: Date? { fields["board"].flatMap(parseISODate) }

    static func isSame(_ a: StepTarget?, _ b: StepTarget?) -> Bool { a?.svc == b?.svc && a?.stop == b?.stop && a?.board == b?.board }

    func at(_ board: String?) -> StepTarget? {
        guard let svc, let stop, let board else { return nil }
        return StepTarget(svc: svc, stop: stop, board: board)
    }

    func apart(from other: StepTarget?) -> TimeInterval {
        guard let other, svc == other.svc, stop == other.stop, let a = board, let b = other.board else { return .infinity }
        return abs(a.timeIntervalSince(b))
    }
}

struct BusRow: Decodable, Hashable, Identifiable, Sendable {
    struct Bus: Decodable, Hashable, Sendable {
        let svc: String
        let color: String?
        let stop: String
        let board: String
        let paid: Bool

        enum CodingKeys: String, CodingKey { case svc, color, stop, board, paid }

        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            svc = try c.decode(String.self, forKey: .svc)
            color = c.string(.color)
            stop = c.string(.stop) ?? ""
            board = c.string(.board) ?? ""
            paid = c.bool(.paid) ?? false
        }
    }

    let label: String
    let to: StepTarget?
    let selected: Bool
    let recommended: Bool
    let leaveAt: Date?
    let keptUntil: Date?
    let late: Bool
    let bus: Bus
    let boardAt: String?
    let leave: String?
    let arrive: String?
    let slack: String?
    let walkText: String?
    let onward: String?

    var id: String { [bus.svc, bus.stop, boardAt ?? bus.board].joined(separator: " ") }

    enum CodingKeys: String, CodingKey { case label, to, selected, recommended, leaveAt, keptUntil, late, onward, journey }
    private enum JourneyKeys: String, CodingKey { case bus, boardAt, leave, arrive, slack, walkText }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        label = try c.decode(String.self, forKey: .label)
        to = try c.decodeIfPresent(StepTarget.self, forKey: .to)
        selected = c.bool(.selected) ?? false
        recommended = c.bool(.recommended) ?? false
        leaveAt = c.string(.leaveAt).flatMap(parseISODate)
        keptUntil = c.string(.keptUntil).flatMap(parseISODate)
        late = c.bool(.late) ?? false
        let j = try c.nestedContainer(keyedBy: JourneyKeys.self, forKey: .journey)
        bus = try j.decode(Bus.self, forKey: .bus)
        boardAt = j.string(.boardAt)
        leave = j.string(.leave)
        arrive = j.string(.arrive)
        slack = j.string(.slack)
        walkText = j.string(.walkText)
        onward = c.string(.onward)
        if to == nil && !selected && !recommended {
            throw DecodingError.dataCorruptedError(forKey: .to, in: c, debugDescription: "a bus that cannot be chosen")
        }
    }

    func isLike(_ other: BusRow) -> Bool { bus.svc == other.bus.svc && bus.stop == other.bus.stop }

    func isOpen(at now: Date) -> Bool { selected || (leaveAt.map { $0 > now } ?? false) }

    func leaveText(at now: Date) -> String { leave.flatMap { (leaveAt.map { $0 > now } ?? true) ? $0 : nil } ?? L("Now") }
}

struct Compare: Decodable, Hashable, Sendable {
    let trip: String?
    private(set) var rows: [BusRow]
    let chosen: StepTarget?
    let choice: String?
    let reset: String?

    enum CodingKeys: String, CodingKey { case trip, rows, chosen, choice, reset }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        trip = c.string(.trip)
        rows = c.lenientList(BusRow.self, forKey: .rows) ?? []
        chosen = try? c.decodeIfPresent(StepTarget.self, forKey: .chosen)
        choice = c.string(.choice)
        reset = c.string(.reset)
        guard rows.filter(\.selected).count == 1 else {
            throw DecodingError.dataCorruptedError(forKey: .rows, in: c, debugDescription: "one bus is the one shown")
        }
    }

    func left(at now: Date) -> Compare {
        var left = self
        left.rows = rows.filter { $0.isOpen(at: now) }
        return left
    }

    func open(at now: Date) -> Compare? {
        let left = left(at: now)
        return left.rows.count > 1 || reset != nil ? left : nil
    }

    func bus(of row: BusRow) -> StepTarget? { row.to ?? rows.first { $0.to != nil && $0.isLike(row) }?.to?.at(row.boardAt) }
    func buses(but isLeftOut: (BusRow) -> Bool = { _ in false }) -> [StepTarget] { rows.filter { !isLeftOut($0) }.compactMap(bus) }

    func keptUntil(of to: StepTarget?) -> Date? { to == nil ? nil : rows.first { StepTarget.isSame($0.to, to) }?.keptUntil }
    var offeredReset: String? { rows.contains { $0.recommended && !$0.selected } ? nil : reset }

    var stop: String? {
        let stops = Set(rows.map(\.bus.stop))
        return stops.count == 1 ? stops.first : nil
    }

    var walk: String? {
        let walks = Set(rows.map(\.walkText))
        return stop != nil && walks.count == 1 ? walks.first ?? nil : nil
    }

    func nextChange(after now: Date) -> Date? { rows.compactMap(\.leaveAt).filter { $0 > now }.min() }
}

struct HeldBuses: Equatable, Sendable {
    let compare: Compare
    let at: Date

    func list(under answer: NextAnswer?, _ choice: BusChoice?) -> Compare? {
        if let own = answer?.card?.compare, own.trip == compare.trip { return own.left(at: at) }
        return choice?.isPending == false ? nil : compare
    }
}

extension NextAnswer {
    var busToCatch: StepTarget? {
        guard card?.journey?.bus != nil else { return nil }
        let (svc, stop, board) =
            leave?.svc == nil
            ? (bus?.route ?? bus?.svc, bus?.stopCode, bus?.board) : (leave?.route ?? leave?.svc, leave?.stopCode, leave?.board)
        guard let svc, let stop, let board else { return nil }
        return StepTarget(svc: svc, stop: stop, board: board)
    }

    func leftUnsaid(_ choice: BusChoice?, at now: Date) -> String? {
        guard let choice, choice.isLost, choice.trip == comparisonKey, card?.compare?.open(at: now) == nil else { return nil }
        return choice.said(over: card?.compare)
    }
    var comparisonKey: String { card?.compare?.trip ?? dest?.label ?? "" }
    var choseBus: Bool { card?.compare?.rows.contains { $0.selected && !$0.recommended } ?? false }
}

struct CompareButton: View {
    let compare: Compare
    let busy: Bool
    let choice: BusChoice?
    var expanded: Bool?
    let action: () -> Void
    @Environment(\.speak) private var speak

    private var mine: BusChoice? { choice?.trip == compare.trip ? choice : nil }
    private var isSending: Bool { mine?.isSending == true }
    private var lost: String? { mine?.isLost == true && expanded != true ? mine?.said(over: compare) : nil }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            button.disabled(busy && !isSending && expanded == nil)
            if let lost { ChoiceNote(text: lost) }
        }
        .padding(.top, 8)
        .onChange(of: mine?.state) { if expanded == false, let lost { speak(lost) } }
    }

    private var button: some View {
        Button(action: action) {
            HStack {
                ViewThatFits(in: .horizontal) {
                    HStack {
                        Text(L("Compare buses")).lineLimit(1)
                        Spacer()
                        chosen.lineLimit(1)
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        Text(L("Compare buses"))
                        chosen
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                Image(systemName: expanded.map { $0 ? "chevron.up" : "chevron.down" } ?? "chevron.right").accessibilityHidden(true)
            }
            .frame(maxWidth: .infinity)
            #if os(iOS)
                .frame(minHeight: 32)
            #endif
        }
        .buttonStyle(.bordered)
        .accessibilityIdentifier("compareBuses")
    }

    @ViewBuilder private var chosen: some View {
        if let said = isSending && expanded != true ? mine?.said(over: compare) : compare.choice {
            Text(said).font(.footnote).foregroundStyle(Color.secondary)
        }
    }
}

private struct BusRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { configuration.label.opacity(configuration.isPressed ? 0.6 : 1) }
}

struct BusRows: View {
    let compare: Compare
    let now: Date
    let busy: Bool
    var choice: BusChoice? = nil
    var saved: SavedTimes? = nil
    let choose: (StepTarget?) -> Void
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.speak) private var speak

    static let topNote = "choiceNote.top"

    private var tried: BusRow? { choice?.row(in: compare) }
    private var pending: String? { choice?.isSending == true ? choice?.said(over: compare) : nil }
    private var lost: String? { choice?.isLost == true ? choice?.said(over: compare) : nil }
    private var resets: Bool { choice != nil && choice?.to == nil && compare.offeredReset != nil }
    private var isLocked: Bool { busy || saved != nil }

    static func noteID(_ choice: BusChoice, in compare: Compare) -> String {
        if let row = choice.row(in: compare) { return "choiceNote.\(row.id)" }
        return choice.to == nil && compare.offeredReset != nil ? "choiceNote.reset" : topNote
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let lost, tried == nil, !resets { ChoiceNote(text: lost).padding(.horizontal, 10).padding(.vertical, 6).id(Self.topNote) }
            heads
            ForEach(compare.rows) { row in
                let isTried = row.id == tried?.id
                Button {
                    if !row.selected, row.isOpen(at: ServerClock.now) { choose(row.to) }
                } label: {
                    cells(row, saying: isTried ? pending : nil)
                        .monospacedDigit()
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 10)
                        .background(
                            row.selected ? Color.brand.opacity(0.14) : .clear, in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                        )
                        .overlay {
                            if isTried, pending != nil {
                                RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.brand, lineWidth: 2)
                            }
                        }
                        .contentShape(RoundedRectangle(cornerRadius: 12))
                }
                .buttonStyle(BusRowStyle())
                .disabled(isLocked)
                .accessibilityLabel(spoken(row, saying: isTried ? pending : nil))
                .accessibilityAddTraits(row.selected ? .isSelected : [])
                .accessibilityIdentifier("busRow")
                .id(row.id)
                if isTried, let lost {
                    ChoiceNote(text: lost).padding(.horizontal, 10).padding(.bottom, 8).id("choiceNote.\(row.id)")
                }
            }
            if let reset = compare.offeredReset {
                Button(resets ? pending ?? reset : reset) { choose(nil) }
                    .buttonStyle(.bordered)
                    .disabled(isLocked)
                    .padding(.top, 6)
                    .accessibilityIdentifier("recommendedBus")
                if resets, let lost { ChoiceNote(text: lost).padding(.horizontal, 10).padding(.top, 4).id("choiceNote.reset") }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onChange(of: choice?.state) { if let said = pending ?? lost { speak(said) } }
    }

    private var stacked: Bool {
        #if os(watchOS)
            true
        #else
            typeSize.isAccessibilitySize
        #endif
    }

    private func spoken(_ row: BusRow, saying label: String?) -> String {
        let bus = row.bus.paid ? L("Public bus %@, fare applies", row.bus.svc) : L("Bus %@", row.bus.svc)
        let parts = [
            label ?? row.label, "\(L("Leave")) \(row.leaveText(at: now))", "\(bus) \(row.bus.board)", row.bus.stop,
            row.arrive.map { "\(L("Arrive")) \($0)" }, row.slack, row.walkText, row.onward,
        ]
        return spokenTimes(parts.compactMap { $0 }.joined(separator: ", "))
    }

    private var heads: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let walk = compare.walk { Text(walk).font(.footnote) }
            if !stacked {
                HStack(alignment: .bottom, spacing: 8) {
                    column(.leading) { Text(L("Leave")) }
                    column(.leading) { Text(compare.stop ?? "") }
                    column(.trailing) { Text(L("Arrive")) }
                }
                .font(.caption)
                .accessibilityHidden(true)
            }
        }
        .foregroundStyle(.secondary)
        .padding(.horizontal, 10)
        .padding(.top, 4)
    }

    private func details(_ row: BusRow) -> String {
        let stop = stacked || compare.stop != nil ? nil : row.bus.stop
        return [stop, compare.walk == nil ? row.walkText : nil, row.onward].compactMap { $0 }.joined(separator: " · ")
    }

    @ViewBuilder private func cells(_ row: BusRow, saying pending: String?) -> some View {
        let leaves = row.leaveText(at: now)
        VStack(alignment: .leading, spacing: 4) {
            if stacked {
                label(row, saying: pending)
                Text("\(L("Leave")) \(leaves)").font(.headline)
                HStack(spacing: 6) {
                    BusBadge(svc: row.bus.svc, color: row.bus.color, paid: row.bus.paid)
                    Text(row.bus.board).fontWeight(.semibold)
                }
                Text(row.bus.stop).font(.footnote).foregroundStyle(.secondary)
                Text([row.arrive.map { "\(L("Arrive")) \($0)" }, row.slack].compactMap { $0 }.joined(separator: " · "))
                    .font(.footnote)
                    .foregroundStyle(row.late ? Color.bad : .primary)
            } else {
                HStack(alignment: .top, spacing: 8) {
                    column(.leading) {
                        Text(leaves).font(.headline)
                        label(row, saying: pending)
                    }
                    column(.leading) {
                        HStack(spacing: 6) {
                            BusBadge(svc: row.bus.svc, color: row.bus.color, paid: row.bus.paid)
                            Text(row.bus.board).font(.headline)
                        }
                    }
                    column(.trailing) {
                        Text(row.arrive ?? "").font(.headline)
                        if let slack = row.slack { Text(slack).font(.caption).foregroundStyle(row.late ? Color.bad : .secondary) }
                    }
                }
            }
            if !details(row).isEmpty { Text(details(row)).font(.footnote).foregroundStyle(.secondary) }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private func label(_ row: BusRow, saying pending: String?) -> some View {
        let strong = row.selected || pending != nil
        return Text(pending ?? row.label).font(.caption.weight(strong ? .semibold : .regular))
            .foregroundStyle(strong ? AnyShapeStyle(Color.brand) : AnyShapeStyle(.secondary))
    }

    private func column(_ side: HorizontalAlignment, @ViewBuilder _ content: () -> some View) -> some View {
        VStack(alignment: side, spacing: 2) {
            content()
        }
        .multilineTextAlignment(side == .trailing ? .trailing : .leading)
        .frame(maxWidth: .infinity, alignment: Alignment(horizontal: side, vertical: .top))
    }
}

#if !os(macOS)
    struct CompareSheet: View {
        let key: String
        let answer: NextAnswer?
        let busy: Bool
        let choice: BusChoice?
        let saved: SavedTimes?
        let choose: (StepTarget?, String) -> Void
        @State private var held: HeldBuses?
        @Environment(\.dismiss) private var dismiss
        @Environment(\.dynamicTypeSize) private var typeSize
        #if os(iOS)
            @Environment(\.verticalSizeClass) private var height
        #endif

        private func current(at now: Date) -> Compare? {
            guard let answer, answer.comparisonKey == key, !answer.isPast(at: now) else { return nil }
            return answer.card?.compare?.open(at: now)
        }

        private var isShort: Bool {
            #if os(iOS)
                typeSize.isAccessibilitySize || height == .compact
            #else
                true
            #endif
        }

        var body: some View {
            NavigationStack {
                TimelineView(.periodic(from: .now, by: 1)) { _ in
                    let now = ServerClock.now
                    let live = current(at: now)
                    let mine = choice?.trip == key ? choice : nil
                    let compare = live ?? held?.list(under: answer, mine)
                    let isOver = live == nil && (mine == nil || compare == nil)
                    ScrollViewReader { scroller in
                        if let compare {
                            VStack(spacing: 0) {
                                if let saved {
                                    SavedTimesNote(saved: saved, compare: compare, choice: mine, titleOnly: isShort)
                                        .padding(.horizontal, Self.side)
                                        .padding(.bottom, 6)
                                }
                                ScrollView {
                                    if let saved, isShort {
                                        Text(saved.said(over: compare, choice: mine)).font(.footnote)
                                            .frame(maxWidth: .infinity, alignment: .leading)
                                            .padding(.horizontal, Self.side + 10)
                                            .accessibilityHidden(true)
                                    }
                                    BusRows(compare: compare, now: now, busy: busy || live == nil, choice: mine, saved: saved) { to in
                                        if let trip = compare.trip { choose(to, trip) }
                                    }
                                    #if os(iOS)
                                        .padding(.horizontal, Self.side)
                                        .padding(.bottom, 20)
                                    #endif
                                    .onAppear {
                                        if let shown = compare.rows.first(where: \.selected) {
                                            scroller.scrollTo(shown.id, anchor: .center)
                                        }
                                    }
                                }
                            }
                            .onChange(of: mine) { _, mine in
                                if let mine, mine.isLost { scroller.scrollTo(BusRows.noteID(mine, in: compare)) }
                            }
                        }
                    }
                    .onChange(of: live, initial: true) { _, live in
                        if let live { held = HeldBuses(compare: live, at: ServerClock.now) }
                    }
                    .onChange(of: isOver, initial: true) { _, isOver in if isOver { dismiss() } }
                    .onChange(of: choice) { was, choice in
                        if choice == nil, let was, was.isSending, was.isShown(on: answer) { dismiss() }
                    }
                }
                .navigationTitle(L("Compare buses"))
                .navigationBarTitleDisplayMode(.inline)
                #if os(iOS)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button(L("Close")) { dismiss() }.accessibilityIdentifier("compareClose")
                        }
                    }
                #endif
            }
        }

        private static var side: CGFloat {
            #if os(iOS)
                10
            #else
                0
            #endif
        }
    }

    extension View {
        func compareSheet(
            _ key: Binding<String?>, onDismiss: @escaping () -> Void = {}, @ViewBuilder content: @escaping (String) -> some View
        )
            -> some View
        {
            sheet(isPresented: Binding(get: { key.wrappedValue != nil }, set: { if !$0 { key.wrappedValue = nil } }), onDismiss: onDismiss)
            {
                if let key = key.wrappedValue { content(key) }
            }
        }
    }
#endif
