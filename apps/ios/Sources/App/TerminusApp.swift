import SwiftUI
import UIKit
import WidgetKit

@main
struct TerminusApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate

    init() {
        Timings.codeStarted()
        #if DEBUG && TERMINUS_BENCH
            BenchServer.check(Api.devOverride("TERMINUS_API_BASE"))
        #endif
        #if DEBUG
            DevLaunch.apply()
        #endif
    }

    var body: some Scene {
        WindowGroup {
            RootView()
        }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        Timings.launched()
        Backup.leaveOut()
        InFront.shared.start()
        CrashReporter.shared.start()
        WatchLink.shared.start()
        Push.launched(application)
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Push.registered(deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {}

    func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
        guard UIDevice.current.userInterfaceIdiom == .phone, let screen = window?.windowScene?.screen else { return .all }
        let b = screen.bounds
        return WindowWidth.phoneTurns(shortSide: min(b.width, b.height)) ? .allButUpsideDown : .portrait
    }

    func application(_ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any]) async
        -> UIBackgroundFetchResult
    {
        await Push.received(userInfo)
    }
}

#if DEBUG
    @MainActor enum DevLaunch {
        nonisolated(unsafe) static var langPinned = false

        static func openedPairLink(_ url: URL) -> Bool {
            guard url.scheme == "terminus", url.host == "pair" else { return false }
            if let code = PairCode.scanned(Servers.stub + "/pair?" + (url.query ?? "")) {
                WelcomeModel.shared.check(code)
            }
            return true
        }

        static func apply() {
            let env = ProcessInfo.processInfo.environment
            if env["TERMINUS_RESET"] == "1" {
                TokenStore.clear()
                RestoreTicket.forget()
                for k in Shared.defaults.dictionaryRepresentation().keys { Shared.defaults.removeObject(forKey: k) }
                Shared.lastAnswer = nil
                Shared.lastDay = nil
                Shared.lastNearby = nil
            }
            if env["TERMINUS_OPENED"] == "1" { FirstLaunch.markOver(in: Shared.defaults) }
            if env["TERMINUS_API_BASE"] == Servers.stub { Servers.choose(Servers.stub) }
            if let t = env["TERMINUS_TOKEN"], !t.isEmpty {
                TokenStore.save(t)
                Shared.defaults.set(false, forKey: "needsSetup")
            }
            if let t = env["TERMINUS_TICKET"], !t.isEmpty { RestoreTicket.leave(t) }
            if let l = env["TERMINUS_LANG"] {
                Lang.pref = l
                langPinned = true
            }
            if let t = env["TERMINUS_THEME"] { Shared.defaults.set(t, forKey: "theme") }
            if let n = env["TERMINUS_NEW_TO_NUS"] { NewToNus.on = n == "1" }
            if env["TERMINUS_VIEW"] == "nearby" { AppModel.shared.showInBuses([], section: .nearby) }
            if env["TERMINUS_BENCH"] == "1" { DevBench.listen() }
        }
    }

    @MainActor enum DevBench {
        private static let signals: [String: @MainActor () -> Void] = [
            "sign-out": { AppModel.shared.signOut() },
            "tab-now": { open(.now) },
            "tab-nearby": { buses(.nearby) },
            "tab-buses": { buses(.nearby) },
            "tab-settings": { open(.settings) },
            "reload-widgets": {
                Shared.lastAnswer = nil
                WidgetStore.answerAt = nil
                NearbyShared.forget()
                PerfLog.write("widgets_asked", ms: 0, start: .warm)
                WidgetCenter.shared.reloadAllTimelines()
            },
        ]

        private static func buses(_ section: BusSection) {
            Timings.tapped(.buses, from: AppModel.shared.tab)
            AppModel.shared.showInBuses([], section: section)
        }

        private static func open(_ tab: MainTabs.Tab) {
            Timings.tapped(tab, from: AppModel.shared.tab)
            AppModel.shared.tab = tab
        }

        static func listen() {
            let centre = CFNotificationCenterGetDarwinNotifyCenter()
            for name in signals.keys {
                CFNotificationCenterAddObserver(
                    centre, nil,
                    { _, _, name, _, _ in
                        guard let name = name?.rawValue as String? else { return }
                        Task { @MainActor in DevBench.heard(name) }
                    }, "sh.rcn.terminus.bench.\(name)" as CFString, nil, .deliverImmediately)
            }
        }

        private static func heard(_ name: String) {
            signals[String(name.dropFirst("sh.rcn.terminus.bench.".count))]?()
        }
    }
#endif
