import Foundation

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

    private static let settingsName = ours ? Bundle.main.bundleIdentifier ?? "" : support.appendingPathComponent("settings").path

    static func settings(forTheApp: Bool, named name: String) -> UserDefaults {
        forTheApp ? .standard : UserDefaults(suiteName: name) ?? .standard
    }

    nonisolated(unsafe) static let settings = settings(forTheApp: ours, named: settingsName)

    static var ownSettings: [String: Any]? { settings.persistentDomain(forName: settingsName) }
}
