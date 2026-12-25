import Foundation

enum Servers {
    static let defaultBase = Bundle.main.object(forInfoDictionaryKey: "TerminusAPI") as? String ?? "https://terminus.run"
    static let backupBase = (Bundle.main.object(forInfoDictionaryKey: "TerminusBackup") as? String).flatMap { $0.isEmpty ? nil : $0 }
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

    static func all(default base: String, backup: String?, debug: Bool) -> [String] {
        var out: [String] = []
        for s in [base] + (backup.map { [$0] } ?? []) + (debug ? [stub] : []) where !out.contains(s) { out.append(s) }
        return out
    }

    static let own = own(default: defaultBase, backup: backupBase)

    static func own(default base: String, backup: String?) -> [String] {
        all(default: base, backup: backup, debug: false).filter { !isLocal($0) }
    }

    static func backup(of base: String, in own: [String]) -> String? {
        own.contains(base) ? own.first { $0 != base } : nil
    }

    static func order(_ base: String, in own: [String], detour: String?) -> [String] {
        guard let other = backup(of: base, in: own) else { return [base] }
        return detour == other ? [other, base] : [base, other]
    }

    static func unreached(_ error: Error, method: String) -> Bool {
        guard let e = error as? URLError else { return false }
        switch e.code {
        case .cannotFindHost, .dnsLookupFailed, .cannotConnectToHost, .secureConnectionFailed: return true
        case .networkConnectionLost: return method == "GET"
        default: return false
        }
    }

    static let detourS: TimeInterval = 600
    private static let lock = NSLock()
    nonisolated(unsafe) private static var detour: (base: String, until: Date)?

    static func tries(_ base: String, now: Date = Date()) -> [String] {
        let d = lock.withLock { detour }
        return order(base, in: own, detour: d.flatMap { now < $0.until ? $0.base : nil })
    }

    static func answered(_ at: String, base: String, now: Date = Date()) {
        lock.withLock {
            if at == base {
                detour = nil
            } else if let d = detour, d.base == at, now < d.until {
            } else {
                detour = (at, now.addingTimeInterval(detourS))
            }
        }
    }

    static func first<T>(
        _ tries: [String], method: String, _ attempt: (String) async throws -> T
    ) async throws -> (at: String, result: T) {
        for (i, base) in tries.enumerated() {
            do { return (base, try await attempt(base)) } catch {
                if i == tries.count - 1 || !unreached(error, method: method) { throw error }
            }
        }
        throw URLError(.cannotConnectToHost)
    }

    static func reach<T>(_ base: String = Api.base, method: String, _ attempt: (String) async throws -> T) async throws -> T {
        let (at, result) = try await first(tries(base), method: method, attempt)
        answered(at, base: base)
        return result
    }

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

    static var choices: [String] { all(default: defaultBase, backup: backupBase, debug: isDebug) }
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
