import CoreLocation
import Observation

@MainActor protocol PlaceSource {
    var known: CLLocation? { get }
    func now() async -> (known: CLLocation?, new: Task<CLLocation?, Never>?)
    func graceFix() async -> CLLocation?
    func soonFix() async -> CLLocation?
}

extension Locator: PlaceSource {}

@MainActor @Observable
final class PlacedAsk {
    enum Timing {
        case withoutLocation
        case atOnce
        case whenPlaced
        case afterTheFix
    }

    enum Turn: Equatable {
        case first(fixComing: Bool)
        case second
    }

    enum Settled: Equatable {
        case moved
        case stayed(fixWithinGrace: Bool)
    }

    struct Load: Equatable {
        fileprivate let id: Int
    }

    typealias Ask = @MainActor (CLLocation?, Turn) async -> Void
    typealias Settle = @MainActor (Settled) -> Void

    private(set) var finding = false
    var loading: Bool { inFlight > 0 }
    var following: Bool { second != nil }
    var inProgress: Load? { first == nil ? nil : Load(id: loadID) }

    private var inFlight = 0
    @ObservationIgnored private var first: Task<Void, Never>?
    @ObservationIgnored private var second: Task<Void, Never>?
    @ObservationIgnored private var loadID = 0
    @ObservationIgnored private var waitingForFix = false
    @ObservationIgnored private let source: @MainActor () -> any PlaceSource
    @ObservationIgnored private let clock: () -> Date

    init(source: @escaping @MainActor () -> any PlaceSource = { Locator.shared }, clock: @escaping () -> Date = { Date() }) {
        self.source = source
        self.clock = clock
    }

    func load(restart: Bool = false, _ timing: Timing, ask: @escaping Ask, settled: @escaping Settle = { _ in }) async {
        if let first {
            if !restart, timing == .afterTheFix || !waitingForFix {
                await first.value
                return
            }
            first.cancel()
        }
        stopFollowing()
        loadID += 1
        waitingForFix = false
        let id = loadID
        let task = Task { await run(id, timing, ask: ask, settled: settled) }
        first = task
        await task.value
        if loadID == id { first = nil }
    }

    func nothingNewer(than load: Load) -> Bool { inProgress == nil || inProgress == load }

    func stopFollowing() {
        second?.cancel()
        second = nil
        finding = false
    }

    func drop() {
        first?.cancel()
        first = nil
        loadID += 1
        waitingForFix = false
        stopFollowing()
    }

    private func run(_ id: Int, _ timing: Timing, ask: @escaping Ask, settled: @escaping Settle) async {
        guard id == loadID else { return }
        inFlight += 1
        defer { inFlight -= 1 }
        if timing == .withoutLocation {
            await ask(nil, .first(fixComing: false))
            return
        }
        let places = source()
        var place: CLLocation?
        var new: Task<CLLocation?, Never>?
        if timing == .afterTheFix {
            waitingForFix = true
            place = await places.soonFix()
            if id == loadID { waitingForFix = false }
        } else {
            (place, new) = await places.now()
            if timing == .whenPlaced, place == nil, new != nil {
                finding = true
                place = await places.graceFix()
                if id == loadID { finding = false }
                if place != nil { new = nil } else { place = places.known }
            }
        }
        guard id == loadID, !Task.isCancelled else { return }
        if let new { follow(new, after: place, quietly: timing == .whenPlaced, ask: ask, settled: settled) }
        await ask(place, .first(fixComing: new != nil))
    }

    private func follow(
        _ new: Task<CLLocation?, Never>, after place: CLLocation?, quietly: Bool, ask: @escaping Ask,
        settled: @escaping Settle
    ) {
        let sentAt = clock()
        if !quietly { finding = Locator.unplaced(place, at: sentAt) }
        second = Task {
            let fix = await new.value
            guard !Task.isCancelled else { return }
            let moved = Locator.refreshAgain(sent: place, new: fix, sentAt: sentAt)
            if moved {
                inFlight += 1
                await ask(fix, .second)
                inFlight -= 1
                guard !Task.isCancelled else { return }
            }
            finding = false
            second = nil
            settled(moved ? .moved : .stayed(fixWithinGrace: fix != nil && clock().timeIntervalSince(sentAt) < Locator.graceS))
        }
    }
}
