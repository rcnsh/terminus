import Foundation

@MainActor final class MapAhead {
    static let shared = MapAhead()
    static let afterCardS: TimeInterval = 10
    static let busyRetryS: TimeInterval = 1

    struct Conditions {
        var signedIn: Bool
        var setUp: Bool
        var freshCardShown: Bool
        var asking: Bool
        var lowPower: Bool
        var mapDue: Bool

        @MainActor static var now: Conditions {
            let app = AppModel.shared
            return Conditions(
                signedIn: app.paired, setUp: !app.inSetup, freshCardShown: app.freshCardShown, asking: Api.inFlight.withLock { $0 } > 0,
                lowPower: ProcessInfo.processInfo.isLowPowerModeEnabled, mapDue: MapFiles.tilesDue)
        }

        enum Answer { case go, no, soon }

        var answer: Answer {
            guard signedIn, setUp, freshCardShown, !lowPower, mapDue else { return .no }
            return asking ? .soon : .go
        }
    }

    var dark = false
    private let conditions: @MainActor () -> Conditions
    private let fetch: @MainActor (_ dark: Bool, _ zh: Bool) async -> Void
    private let afterCard: Duration
    private let busyRetry: Duration
    private var timer: Task<Void, Never>?
    private(set) var went = false

    init(
        afterCard: Duration = .seconds(afterCardS), busyRetry: Duration = .seconds(busyRetryS),
        conditions: @escaping @MainActor () -> Conditions = { .now },
        fetch: @escaping @MainActor (Bool, Bool) async -> Void = MapAhead.keepMap
    ) {
        self.afterCard = afterCard
        self.busyRetry = busyRetry
        self.conditions = conditions
        self.fetch = fetch
    }

    func freshCard(shown: Bool) {
        guard shown else {
            timer?.cancel()
            timer = nil
            return
        }
        guard !went, timer == nil else { return }
        timer = Task {
            try? await Task.sleep(for: afterCard)
            while !Task.isCancelled {
                switch conditions().answer {
                case .no: return
                case .soon: try? await Task.sleep(for: busyRetry)
                case .go:
                    went = true
                    let (dark, zh) = (dark, Lang.zh)
                    Task { await fetch(dark, zh) }
                    return
                }
            }
        }
    }

    static func keepMap(dark: Bool, zh: Bool) async {
        await MapFiles.keepStyle(dark: dark, zh: zh)
        _ = try? await MapFiles.keepTiles(ahead: true)
    }
}
