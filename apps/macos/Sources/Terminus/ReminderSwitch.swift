import Foundation
import Observation
import UserNotifications

enum NotifyAccess: Equatable {
    case allowed, ask, blocked

    init(_ status: UNAuthorizationStatus) {
        switch status {
        case .authorized, .provisional: self = .allowed
        case .denied: self = .blocked
        default: self = .ask
        }
    }
}

@MainActor @Observable final class ReminderSwitch {
    struct Centre {
        var access: () async -> NotifyAccess
        var request: () async -> Void
        var openSettings: () -> Void
    }

    private(set) var wanted: Bool
    private(set) var access: NotifyAccess
    private(set) var justAllowed = false
    private var refused = false
    @ObservationIgnored private var sent = false
    @ObservationIgnored private var saying: Task<Void, Never>?
    @ObservationIgnored private let centre: Centre
    @ObservationIgnored var saysFor: Duration = .seconds(5)
    @ObservationIgnored var changed: (Bool) -> Void = { _ in }

    init(wanted: Bool, access: NotifyAccess = .ask, centre: Centre) {
        self.wanted = wanted
        self.access = access
        self.centre = centre
    }

    var works: Bool { wanted && !blocked }
    var blocked: Bool { access == .blocked }
    var warns: Bool { blocked && (wanted || refused) }

    func turn(_ on: Bool) async {
        guard on else {
            sent = false
            return save(false)
        }
        access = await centre.access()
        if access == .ask {
            await centre.request()
            access = await centre.access()
        }
        switch access {
        case .allowed: save(true)
        case .blocked: refused = true
        case .ask: break
        }
    }

    func cameBack() async {
        let before = access
        access = await centre.access()
        let turnsOn = sent && !wanted
        sent = false
        guard access != .blocked else { return }
        refused = false
        guard access == .allowed, before == .blocked else { return }
        say()
        if wanted || turnsOn { save(true) }
    }

    func left() {
        (sent, refused) = (false, false)
    }

    func openSettings() {
        refused = true
        sent = true
        centre.openSettings()
    }

    private func save(_ on: Bool) {
        wanted = on
        refused = false
        changed(on)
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
