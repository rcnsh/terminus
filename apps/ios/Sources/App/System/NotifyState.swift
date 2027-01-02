import Observation
import UserNotifications

enum NotifyKind: Hashable { case leave, live }

enum NotifyAccess: Equatable {
    case allowed, ask, blocked

    init(_ status: UNAuthorizationStatus) {
        switch status {
        case .authorized, .provisional, .ephemeral: self = .allowed
        case .denied: self = .blocked
        default: self = .ask
        }
    }
}

@MainActor @Observable final class NotifyState {
    static let shared = NotifyState()

    var reminders = NotifyAccess.ask
    var live = NotifyAccess.allowed

    func access(_ kind: NotifyKind) -> NotifyAccess { kind == .leave ? reminders : live }

    func isOn(_ kind: NotifyKind) -> Bool {
        access(kind) == .allowed && (kind == .leave ? TripPrefs.leaveAlerts : TripPrefs.liveActivity)
    }
}

@MainActor @Observable final class NotifyModel {
    private(set) var justAllowed = false
    private var wants: Set<NotifyKind> = []
    private var refused: Set<NotifyKind> = []
    @ObservationIgnored private var sent: NotifyKind?
    @ObservationIgnored private var seen = NotifyState.shared.reminders
    @ObservationIgnored private var saying: Task<Void, Never>?
    @ObservationIgnored var saysFor: Duration = .seconds(5)

    init() { readPrefs() }

    func access(_ kind: NotifyKind) -> NotifyAccess { NotifyState.shared.access(kind) }
    func isOn(_ kind: NotifyKind) -> Bool { wants.contains(kind) }
    func warns(_ kind: NotifyKind) -> Bool { access(kind) != .allowed && (wants.contains(kind) || refused.contains(kind)) }

    func opened() async {
        await Push.checkPermission()
        seen = access(.leave)
        readPrefs()
    }

    func cameBack() async {
        await Push.checkPermission()
        readPrefs()
        if seen == .blocked, access(.leave) == .allowed { say() }
        seen = access(.leave)
        if let sent, access(sent) == .allowed, !wants.contains(sent) { save(sent, true) }
        sent = nil
        refused = refused.filter { access($0) == .blocked }
    }

    func left() {
        (sent, refused) = (nil, [])
    }

    func turn(_ kind: NotifyKind, _ on: Bool) async {
        guard on else {
            refused.remove(kind)
            if sent == kind { sent = nil }
            return save(kind, false)
        }
        await Push.checkPermission()
        if access(kind) == .ask { _ = await Push.askPermission() }
        if kind == .leave { seen = access(kind) }
        switch access(kind) {
        case .allowed: save(kind, true)
        case .blocked: refused.insert(kind)
        case .ask: break
        }
    }

    func openSettings(_ kind: NotifyKind) {
        sent = refused.contains(kind) ? kind : nil
        Push.openSettings(kind)
    }

    private func readPrefs() {
        wants = []
        if TripPrefs.leaveAlerts { wants.insert(.leave) }
        if TripPrefs.liveActivity { wants.insert(.live) }
    }

    private func save(_ kind: NotifyKind, _ on: Bool) {
        switch kind {
        case .leave:
            TripPrefs.leaveAlerts = on
        case .live:
            TripPrefs.liveActivity = on
            if on {
                EndedTrips.forget()
                Timings.begin(.liveTrip)
            } else {
                Timings.drop(.liveTrip)
            }
        }
        readPrefs()
        TripSync.prefsChanged()
    }

    private func say() {
        justAllowed = true
        saying?.cancel()
        saying = Task {
            try? await Task.sleep(for: saysFor)
            if !Task.isCancelled { justAllowed = false }
        }
    }
}
