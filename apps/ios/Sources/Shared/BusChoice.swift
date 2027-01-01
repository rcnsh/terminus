import SwiftUI

struct BusChoice: Equatable, Sendable {
    enum State: Equatable, Sendable {
        case saving
        case checking(since: CardOrder.Place)
        case failed(String?)
        case unsure(since: CardOrder.Place)
    }

    let target: Target
    let trip: String
    let to: StepTarget?
    var asked = CardOrder.next()
    var was: StepTarget?
    var state = State.saving

    var isChecking: Bool { if case .checking = state { true } else { false } }
    var isSending: Bool { state == .saving || isChecking }
    var isLost: Bool { !isSending }
    var isUnsure: Bool { if case .unsure = state { true } else { false } }
    var isPending: Bool { isSending || isUnsure }

    private func turned(_ state: State) -> BusChoice {
        var turned = self
        turned.state = state
        return turned
    }

    private func list(in a: NextAnswer?) -> Compare? { a?.card?.compare.flatMap { $0.trip == trip ? $0 : nil } }

    private func lost(_ state: State, over shown: NextAnswer?) -> BusChoice? { list(in: shown) == nil ? nil : turned(state) }

    func judged(by a: NextAnswer) -> BusChoice? { isShown(on: a) ? nil : lost(.failed(nil), over: a) }

    func heard(_ a: NextAnswer, on target: Target, asked: CardOrder.Place) -> BusChoice? {
        guard state != .saving, target == self.target else { return self }
        guard let list = list(in: a) else {
            if case .checking(let since) = state, asked <= since { return self }
            return nil
        }
        if StepTarget.isSame(list.chosen, to) { return nil }
        switch state {
        case .saving: return self
        case .checking(let since), .unsure(let since): return asked > since ? turned(.failed(nil)) : self
        case .failed(let why): return why == nil || StepTarget.isSame(list.chosen, was) ? self : nil
        }
    }

    func isStillSent(as now: BusChoice?) -> Bool { now?.asked == asked && now?.isSending == true }

    var lostAt: CardOrder.Place? {
        switch state {
        case .checking(let since), .unsure(let since): since
        case .saving, .failed: nil
        }
    }

    func isShown(on a: NextAnswer?) -> Bool {
        list(in: a).map { StepTarget.isSame($0.chosen, to) } ?? false
    }

    @MainActor func settled(
        by step: () async throws -> NextAnswer?, readBack: () async throws -> NextAnswer?, shown: () -> NextAnswer?,
        checking: (BusChoice) -> Void
    ) async throws -> BusChoice? {
        do {
            if let a = try await step() { return judged(by: a) }
            if isShown(on: shown()) { return nil }
        } catch let e as ApiError where e.status < 500 {
            guard e.status != 401 else { throw e }
            return isShown(on: shown()) ? nil : lost(.failed(e.message), over: shown())
        } catch {}
        let since = CardOrder.next()
        checking(turned(.checking(since: since)))
        do {
            if let a = try await readBack() { return judged(by: a) }
        } catch let e as ApiError where e.status == 401 {
            throw e
        } catch {}
        return lost(.unsure(since: since), over: shown())
    }

    private static let sameBusS: TimeInterval = 180

    func row(in rows: [BusRow]) -> BusRow? {
        let others = rows.filter { !$0.selected }
        guard let to else { return others.first(where: \.recommended) }
        func off(_ row: BusRow) -> TimeInterval {
            guard let row = row.to, row.svc == to.svc, row.stop == to.stop, let a = row.board, let b = to.board else { return .infinity }
            return abs(a.timeIntervalSince(b))
        }
        return others.filter { off($0) <= Self.sameBusS }.min { off($0) < off($1) }
    }

    func said(over list: Compare?) -> String {
        switch state {
        case .saving: L("Saving…")
        case .checking: L("Checking…")
        case .unsure: L("Not confirmed yet. Checking again when the times refresh.")
        case .failed(let why): Self.withSelected(why ?? L("Couldn't change buses."), over: list)
        }
    }

    static func withSelected(_ said: String, over list: Compare?) -> String {
        guard let bus = list?.rows.first(where: \.selected)?.bus else { return said }
        return L("%@ %@ at %@ is selected.", said, bus.svc, bus.board)
    }
}

enum Wire: Equatable, Sendable {
    case up, down, back

    var fresh: Wire { self == .down ? .down : .up }
    func heard(up: Bool) -> Wire { up ? (self == .down ? .back : self) : .down }
}

enum SavedTimes: Equatable, Sendable {
    case offline, old

    static func of(_ link: Wire, _ answer: NextAnswer?, choice: BusChoice?, on target: Target?) -> SavedTimes? {
        if link == .down { return .offline }
        let isUnsure = choice?.isUnsure == true && choice?.target == target && choice?.trip == answer?.card?.compare?.trip
        return link == .back || answer?.refreshFailed == true || isUnsure ? .old : nil
    }

    var title: String { self == .offline ? L("Offline · saved times") : L("Saved times") }

    func said(over list: Compare, choice: BusChoice?) -> String {
        choice?.isPending == true ? L("Can't change buses.") : BusChoice.withSelected(L("Can't change buses."), over: list)
    }
}

extension EnvironmentValues {
    @Entry var speak: @MainActor @Sendable (String) -> Void = { AccessibilityNotification.Announcement($0).post() }
}

struct SavedTimesNote: View {
    let saved: SavedTimes
    let compare: Compare
    let choice: BusChoice?
    var titleOnly = false

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(saved.title).font(.subheadline.weight(.semibold))
            if !titleOnly { Text(saved.said(over: compare, choice: choice)).font(.footnote) }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 10)
        .padding(.vertical, titleOnly ? 6 : 10)
        .background(Color.brand.opacity(0.14), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(saved.title + ". " + saved.said(over: compare, choice: choice))
        .accessibilityIdentifier("savedTimes")
    }
}

struct ChoiceNote: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(Color.bad)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier("choiceNote")
    }
}
