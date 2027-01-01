import SwiftUI

struct BusChoice: Equatable, Sendable {
    enum State: Equatable, Sendable {
        case saving
        case checking(since: CardOrder.Place)
        case failed(String?)
        case unsure(since: CardOrder.Place)
    }

    struct Ending {
        var choice: BusChoice?
        var notice: String?
    }

    let target: Target
    let trip: String
    let to: StepTarget?
    var leaveAt: Date?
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

    private var isByPlace: Bool { trip.hasPrefix("place:") || trip.hasPrefix("to:") }

    private func hasEnded(at a: NextAnswer) -> Bool {
        guard let to, let ends = isByPlace ? leaveAt : to.board, let made = a.saidAt else { return false }
        return ends <= made
    }

    private func isSameTrip(as a: NextAnswer) -> Bool {
        if let list = a.card?.compare { return list.trip == trip }
        return isByPlace || a.card?.tripId?.hasSuffix("/\(trip)") == true
    }

    private func canTell(from a: NextAnswer) -> Bool {
        !hasEnded(at: a) && isSameTrip(as: a) && (to != nil || was?.apart(from: a.busToCatch) != nil)
    }

    func judged(by a: NextAnswer?, refused why: String? = nil) -> Ending {
        if isShown(on: a) { return Ending() }
        if let a, let list = list(in: a) {
            let isOver = state != .saving && why == nil && list.chosen == nil && hasEnded(at: a)
            return Ending(choice: isOver ? nil : turned(.failed(why)))
        }
        if to?.apart(from: a?.busToCatch) != nil { return Ending() }
        return Ending(notice: why ?? (a.map(canTell) == true ? L("Couldn't change buses.") : nil))
    }

    func heard(_ a: NextAnswer, on target: Target, asked: CardOrder.Place) -> Ending {
        guard state != .saving, target == self.target else { return Ending(choice: self) }
        if isShown(on: a) { return Ending() }
        switch state {
        case .saving: return Ending(choice: self)
        case .checking(let since), .unsure(let since): return asked > since ? judged(by: a) : Ending(choice: self)
        case .failed(let why):
            guard let list = list(in: a), why == nil || StepTarget.isSame(list.chosen, was) else { return Ending() }
            return Ending(choice: self)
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
    ) async throws -> Ending {
        do {
            if let a = try await step() { return judged(by: a) }
            if isShown(on: shown()) { return Ending() }
        } catch let e as ApiError where e.status < 500 {
            guard e.status != 401 else { throw e }
            return judged(by: shown(), refused: e.message)
        } catch {}
        let since = CardOrder.next()
        let lost = turned(.checking(since: since))
        checking(lost)
        do {
            if let a = try await readBack() { return lost.judged(by: a) }
        } catch let e as ApiError where e.status == 401 {
            throw e
        } catch {}
        return Ending(choice: turned(.unsure(since: since)))
    }

    func row(in rows: [BusRow]) -> BusRow? {
        let others = rows.filter { !$0.selected }
        guard let to else { return others.first(where: \.recommended) }
        func off(_ row: BusRow) -> TimeInterval { row.to?.apart(from: to) ?? .infinity }
        return others.filter { off($0) < .infinity }.min { off($0) < off($1) }
    }

    func isToBeConfirmed(under a: NextAnswer) -> Bool { isUnsure && a.card?.compare?.trip != trip }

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
