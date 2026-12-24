import Observation
import UIKit

@MainActor @Observable
final class InFront {
    static let shared = InFront()

    private(set) var open = UIApplication.shared.applicationState == .active
    @ObservationIgnored private var away = false

    private init() {
        on(UIApplication.willEnterForegroundNotification) { if $0.away { $0.open = true } }
        on(UIApplication.didBecomeActiveNotification) {
            $0.away = false
            $0.open = true
        }
        on(UIApplication.willResignActiveNotification) { $0.open = false }
        on(UIApplication.didEnterBackgroundNotification) {
            $0.away = true
            $0.open = false
        }
    }

    func start() {}

    private func on(_ name: Notification.Name, _ act: @escaping @MainActor (InFront) -> Void) {
        NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { if let self { act(self) } }
        }
    }
}
