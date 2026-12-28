import Foundation
import os

enum AppData {
    private static let id = "sh.rcn.terminus"
    private static let apart = "\(id).apart-\(UUID().uuidString)"

    static func isTheApp(bundle: String?, executable: String?) -> Bool {
        bundle == id || bundle?.hasPrefix(id + ".") == true || executable == "Terminus"
    }

    private static let ours = isTheApp(bundle: Bundle.main.bundleIdentifier, executable: Bundle.main.executableURL?.lastPathComponent)

    static let support =
        ours
        ? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        : FileManager.default.temporaryDirectory.appendingPathComponent(apart, isDirectory: true)

    static let keychainService = Bench.keychainService ?? (ours ? id : apart)

    static func settings(forTheApp: Bool) -> UserDefaults { forTheApp ? .standard : SettingsInMemory() }

    nonisolated(unsafe) static let settings = settings(forTheApp: ours)

    static var ownSettings: [String: Any]? { settings.persistentDomain(forName: Bundle.main.bundleIdentifier ?? "") }
}

final class SettingsInMemory: UserDefaults, @unchecked Sendable {
    private let values = OSAllocatedUnfairLock<[String: Any]>(uncheckedState: [:])

    init() { super.init(suiteName: nil)! }

    override func object(forKey key: String) -> Any? { values.withLockUnchecked { $0[key] } }

    override func set(_ value: Any?, forKey key: String) {
        willChangeValue(forKey: key)
        values.withLockUnchecked { $0[key] = value }
        didChangeValue(forKey: key)
    }

    override func set(_ value: Bool, forKey key: String) { set(value as Any?, forKey: key) }
    override func set(_ value: Int, forKey key: String) { set(value as Any?, forKey: key) }
    override func set(_ value: Double, forKey key: String) { set(value as Any?, forKey: key) }
    override func removeObject(forKey key: String) { set(nil as Any?, forKey: key) }
    override func persistentDomain(forName name: String) -> [String: Any]? { values.withLockUnchecked { $0 } }
}
