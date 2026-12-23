import Foundation

enum TimingMetric: String, CaseIterable, Sendable {
    case launchFirstFrame = "launch_first_frame"
    case launchFirstCard = "launch_first_card"
    case launchFreshCard = "launch_fresh_card"
    case startTapNextScreen = "start_tap_next_screen"
    case onboardingFirstCard = "onboarding_first_card"
    case tabSwitch = "tab_switch"
    case mapFirstFrame = "map_first_frame"
    case mapFirstBus = "map_first_bus"
    case profileSave = "profile_save"
    case requestTotal = "request_total"
}

enum TimedPath: Hashable, Sendable {
    case firstFrame, oldCard, firstCard, freshCard, settledCard
    case getStarted, setupQuestion, accountReady
    case setupStep(Int)
    case setupCard
    case tab(MainTabs.Tab)
    case mapFrame, mapStreets, mapBus
    case profileSave, profileShown
    case placeCard, liveTrip

    var metric: TimingMetric? {
        switch self {
        case .firstFrame: .launchFirstFrame
        case .firstCard: .launchFirstCard
        case .freshCard: .launchFreshCard
        case .getStarted: .startTapNextScreen
        case .setupCard: .onboardingFirstCard
        case .tab: .tabSwitch
        case .mapFrame: .mapFirstFrame
        case .mapBus: .mapFirstBus
        case .profileSave: .profileSave
        case .oldCard, .settledCard, .setupQuestion, .accountReady, .setupStep, .mapStreets, .profileShown, .placeCard, .liveTrip: nil
        }
    }

    var name: String {
        switch self {
        case .oldCard: "launch_old_card"
        case .settledCard: "card_settled"
        case .setupQuestion: "setup_question"
        case .accountReady: "start_account_ready"
        case .setupStep(let n): "setup_step_\(n)"
        case .tab(let tab): "tab_switch_\(tab)"
        case .mapStreets: "map_streets"
        case .profileShown: "profile_shown"
        case .placeCard: "place_card"
        case .liveTrip: "live_trip"
        default: metric?.rawValue ?? ""
        }
    }
}

struct PathClock {
    enum Cards: Equatable {
        case any
        case notYet
        case askedSince(Date)

        func counts(_ asked: Date?) -> Bool {
            switch self {
            case .any: true
            case .notYet: false
            case .askedSince(let from): asked.map { $0 >= from } ?? false
            }
        }
    }

    struct Wait: Equatable {
        let id: Int
        let at: TimeInterval
        let start: TimingStart
        var cards: Cards
    }

    struct Timing: Equatable {
        let path: TimedPath
        let ms: Double
        let start: TimingStart
    }

    static let longestMs = 120_000.0

    private var waits: [TimedPath: Wait] = [:]
    private var finished: Set<TimedPath> = []
    private var ids = 0

    mutating func begin(_ path: TimedPath, at: TimeInterval, start: TimingStart? = nil, cards: Cards = .any) {
        ids += 1
        waits[path] = Wait(id: ids, at: at, start: start ?? (finished.contains(path) ? .warm : .cold), cards: cards)
    }

    mutating func counts(_ cards: Cards, for path: TimedPath) { waits[path]?.cards = cards }

    func waiting(_ path: TimedPath, asked: Date? = nil) -> Wait? {
        waits[path].flatMap { $0.cards.counts(asked) ? $0 : nil }
    }

    mutating func end(_ path: TimedPath, id: Int, at: TimeInterval) -> Timing? {
        guard let wait = waits[path], wait.id == id else { return nil }
        waits[path] = nil
        finished.insert(path)
        let ms = (at - wait.at) * 1000
        guard ms >= 0, ms <= Self.longestMs else { return nil }
        return Timing(path: path, ms: ms, start: wait.start)
    }

    mutating func seen(_ path: TimedPath) {
        if waits[path] == nil { finished.insert(path) }
    }

    mutating func drop(_ path: TimedPath) { waits[path] = nil }

    mutating func dropAll() { waits = [:] }

    var opening: Bool { [TimedPath.firstFrame, .firstCard, .freshCard].contains { waits[$0] != nil } }
}

extension TimedPath {
    static let cards: [TimedPath] = [.firstCard, .freshCard, .setupCard, .placeCard, .tab(.now)]

    static func on(_ tab: MainTabs.Tab) -> [TimedPath] {
        switch tab {
        case .now: cards + [.oldCard, .settledCard]
        case .map: [.mapFrame, .mapStreets, .mapBus]
        default: [.tab(tab)]
        }
    }
}

enum FirstBus: Equatable {
    static let longestOutOfViewS: TimeInterval = 1

    case drawn, notYet, outOfView

    static func of(drawn: Set<String>, chosen: String?, givenFor s: TimeInterval) -> FirstBus {
        if let chosen, drawn.contains(chosen) { return .drawn }
        return s < longestOutOfViewS ? .notYet : .outOfView
    }
}

struct Launch: Equatable {
    static let longestToForegroundS: TimeInterval = 3

    let process: TimeInterval
    let finished: TimeInterval
    let prewarmed: Bool

    var began: TimeInterval? { prewarmed ? nil : process }

    func opened(at: TimeInterval) -> Bool { at - finished <= Self.longestToForegroundS }
}
