import Foundation

enum Servers {
    static let defaultBase = Bundle.main.object(forInfoDictionaryKey: "TerminusAPI") as? String ?? "https://terminus.run"
    static let stub = "http://localhost:8787"
    private static let key = "server"
    private static let menuKey = "developerMenu"

    #if os(macOS)
        private static var settings: UserDefaults { AppData.settings }
        static let unlockClicks = 7
    #else
        private static var settings: UserDefaults { Shared.defaults }
        static let unlockTaps = 7
    #endif

    static func all(default base: String, debug: Bool) -> [String] { debug && base != stub ? [base, stub] : [base] }

    static let own = own(default: defaultBase)

    static func own(default base: String) -> String? { isLocal(base) ? nil : base }

    static func pick(_ saved: String?, from all: [String]) -> String {
        if let saved, all.contains(saved) { return saved }
        return all[0]
    }

    static func isLocal(_ base: String) -> Bool {
        guard let u = URL(string: base), u.scheme == "http", let host = u.host?.lowercased() else { return false }
        return host == "localhost" || host == "127.0.0.1"
    }

    static func menuAlways(debug: Bool, beta: Bool) -> Bool { debug || beta }

    static var isDebug: Bool {
        #if DEBUG
            return true
        #else
            return false
        #endif
    }

    static var choices: [String] { all(default: defaultBase, debug: isDebug) }
    static var current: String { pick(settings.string(forKey: key), from: choices) }
    static var menuShown: Bool { menuAlways(debug: isDebug, beta: Api.isBeta) || settings.bool(forKey: menuKey) }
    static func unlockMenu() { settings.set(true, forKey: menuKey) }
    static func keep(_ base: String) { settings.set(base, forKey: key) }

    #if !os(macOS)
        static func choose(_ base: String) {
            guard choices.contains(base) else { return }
            keep(base)
        }
    #endif
}
