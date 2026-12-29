import Foundation

enum Lang {
    private static let key = "lang"

    static var pref: String {
        get { Shared.defaults.string(forKey: key) ?? "auto" }
        set {
            let v = ["en", "zh"].contains(newValue) ? newValue : "auto"
            Shared.defaults.set(v, forKey: key)
            cache.withLock { $0 = nil }
        }
    }

    static var zh: Bool {
        switch pref {
        case "zh": true
        case "en": false
        default: systemZh
        }
    }

    private static var systemZh: Bool { Locale.preferredLanguages.first?.hasPrefix("zh") == true }

    static var header: String { header(zh: zh) }

    static func header(zh: Bool) -> String { zh ? "zh-Hans" : "en" }

    static func header(signedIn: Bool) -> String {
        #if os(watchOS)
            if signedIn { return systemZh ? "zh-Hans" : "en" }
        #endif
        return header
    }

    static var locale: Locale { locale(on: .current) }

    static func locale(on phone: Locale) -> Locale {
        if zh { return Locale(identifier: "zh_Hans_SG") }
        return phone.language.languageCode == .english ? phone : Locale(identifier: "en_SG")
    }

    private static let cache = Mutex<[String: String]?>(nil)

    static func table() -> [String: String] {
        if let t = cache.withLock({ $0 }) { return t }
        var t: [String: String] = [:]
        for url in Bundle.main.urls(forResourcesWithExtension: "strings", subdirectory: nil, localization: "zh-Hans") ?? []
        where url.lastPathComponent != "InfoPlist.strings" {
            t.merge((NSDictionary(contentsOf: url) as? [String: String]) ?? [:]) { a, _ in a }
        }
        cache.withLock { $0 = t }
        return t
    }

    static func word(_ en: String) -> String { zh ? (table()[en] ?? en) : en }
}

func L(_ en: String, _ args: String...) -> String {
    let s = Lang.word(en)
    return args.isEmpty ? s : String(format: s, locale: Lang.locale, arguments: args)
}

func machineIdentifier() -> String {
    var info = utsname()
    uname(&info)
    return withUnsafeBytes(of: &info.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
}

let onIPad = (ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] ?? machineIdentifier()).hasPrefix("iPad")

var signedOutHere: String {
    #if os(watchOS)
        return L("This watch is no longer paired with your iPhone.")
    #else
        return signedOutPhone
    #endif
}

private var signedOutPhone: String {
    onIPad
        ? L("This iPad is no longer paired. It was removed on another device, or not used for 150 days.")
        : L("This phone is no longer paired. It was removed on another device, or not used for 150 days.")
}

func spokenTimes(_ s: String) -> String {
    s.replacingOccurrences(of: "~", with: L("about") + " ")
}

final class Mutex<Value>: @unchecked Sendable {
    private var value: Value
    private let lock = NSLock()
    init(_ value: Value) { self.value = value }
    func withLock<R>(_ body: (inout Value) throws -> R) rethrows -> R {
        lock.lock()
        defer { lock.unlock() }
        return try body(&value)
    }
}
