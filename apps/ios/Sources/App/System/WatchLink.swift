import Foundation
import Observation
import WatchConnectivity

@MainActor @Observable
final class WatchLink: NSObject, WCSessionDelegate {
    static let shared = WatchLink()

    private(set) var paired = false
    private(set) var installed = false
    private(set) var watch: WatchHandoff.State?
    var sending: Bool { sendingAs != nil }
    private var sendingAs: String?
    private(set) var result: String?

    func start() {
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    func setUp(token: String) {
        guard sendingAs != token else { return }
        sendingAs = token
        result = nil
        Task {
            defer { if sendingAs == token { sendingAs = nil } }
            var wanted: Bool { sendingAs == token && AppModel.shared.token == token }
            do {
                let code = try await Api(token: token).pairCode()
                guard wanted else { return }
                guard WCSession.default.activationState == .activated else {
                    result = L("Couldn't reach your watch. Try again in a moment.")
                    return
                }
                let m = WatchHandoff.message(WatchHandoff.Code(code: code, lang: Lang.pref, clock: Clock.pref, sentAt: Date()))
                try WCSession.default.updateApplicationContext(m)
                if WCSession.default.isReachable { WCSession.default.sendMessage(m, replyHandler: nil) }
                result = L("Sent. Open terminus on your watch.")
            } catch {
                guard wanted else { return }
                result = failureMessage(error)
            }
        }
    }

    func accountChanged(token: String) {
        guard paired, installed, let w = watch, w.signedIn || w.out == .server else { return }
        setUp(token: token)
    }

    func restored(token: String) {
        guard watch?.out == .server else { return }
        accountChanged(token: token)
    }

    func closed() { result = nil }

    private func update(_ s: WCSession) {
        saw(paired: s.isPaired, installed: s.isWatchAppInstalled, watch: WatchHandoff.state(in: s.receivedApplicationContext))
    }

    func saw(paired: Bool, installed: Bool, watch: WatchHandoff.State?) {
        (self.paired, self.installed, self.watch) = (paired, installed, watch)
    }

    nonisolated func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
        Task { @MainActor in self.update(WCSession.default) }
    }

    nonisolated func sessionWatchStateDidChange(_ session: WCSession) {
        Task { @MainActor in self.update(WCSession.default) }
    }

    nonisolated func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        Task { @MainActor in self.update(WCSession.default) }
    }

    nonisolated func sessionDidBecomeInactive(_ session: WCSession) {}

    nonisolated func sessionDidDeactivate(_ session: WCSession) {
        session.activate()
    }
}
