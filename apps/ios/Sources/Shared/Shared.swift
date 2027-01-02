import CryptoKit
import Foundation
import Security

enum Shared {
    static let group: String = {
        let built = Bundle.main.object(forInfoDictionaryKey: "TerminusGroup") as? String ?? "group.sh.rcn.terminus"
        return chooseGroup(built: built, renamed: renamedGroups()) {
            FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: $0) != nil
        }
    }()

    static func chooseGroup(built: String, renamed: [String], opens: (String) -> Bool) -> String {
        if opens(built) { return built }
        return renamed.first { $0.hasPrefix(built + ".") && opens($0) } ?? built
    }

    private static func renamedGroups() -> [String] {
        let here = Bundle.main.object(forInfoDictionaryKey: "ALTAppGroups") as? [String] ?? []
        let app = Bundle(url: Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent())
        return here + (app?.object(forInfoDictionaryKey: "ALTAppGroups") as? [String] ?? [])
    }

    nonisolated(unsafe) static let defaults: UserDefaults = UserDefaults(suiteName: group) ?? .standard

    static var folder: URL {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
            ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    }

    static var lastAnswer: Data? {
        get { read("next.json") }
        set { write(newValue, to: "next.json") }
    }

    static var lastNearby: Data? {
        get { read("nearby.json") }
        set { write(newValue, to: "nearby.json") }
    }

    static var lastDay: Data? {
        get { read("day.json") }
        set {
            write(newValue, to: "day.json")
            lastDayAt = newValue == nil ? nil : ServerClock.now
            if newValue == nil { (outOfLastDay, backInLastDay, wordsOnLastDay) = ([], [:], TodayWords()) }
        }
    }

    static var backInLastDay: [String: Data] {
        get { read("day-back.json").flatMap { try? JSONDecoder().decode([String: Data].self, from: $0) } ?? [:] }
        set { write(newValue.isEmpty ? nil : try? JSONEncoder().encode(newValue), to: "day-back.json") }
    }

    static var wordsOnLastDay: TodayWords {
        get { defaults.data(forKey: "day.words").flatMap { try? JSONDecoder().decode(TodayWords.self, from: $0) } ?? TodayWords() }
        set { defaults.set(newValue == TodayWords() ? nil : try? JSONEncoder().encode(newValue), forKey: "day.words") }
    }

    static var outOfLastDay: Set<String> {
        get { Set(defaults.stringArray(forKey: "day.out") ?? []) }
        set { defaults.set(newValue.isEmpty ? nil : newValue.sorted(), forKey: "day.out") }
    }

    static var lastDayAt: Date? {
        get {
            guard Kept.isMine, let at = defaults.object(forKey: "day.at") as? Date else { return nil }
            guard TodayAge.isAhead(at, of: Date().addingTimeInterval(lastDaySkew)) else { return at }
            defaults.removeObject(forKey: "day.at")
            return nil
        }
        set {
            defaults.set(newValue, forKey: "day.at")
            defaults.set(ServerClock.skew, forKey: "day.skew")
        }
    }

    static var lastDaySkew: TimeInterval { defaults.double(forKey: "day.skew") }

    private static func read(_ name: String) -> Data? {
        Kept.isMine ? try? Data(contentsOf: folder.appendingPathComponent(name)) : nil
    }

    private static func write(_ data: Data?, to name: String) {
        let url = folder.appendingPathComponent(name)
        if let data {
            Kept.claim()
            try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        } else {
            try? FileManager.default.removeItem(at: url)
        }
    }
}

enum TokenStore {
    private static let homes = Mutex<[String: String]>([:])

    static func home(of token: String) -> String? { homes.withLock { $0[token] } }

    static func came(_ token: String, from base: String) { homes.withLock { $0[token] = base } }

    private static let service = "sh.rcn.terminus.token"

    static func account(for base: String, own: String? = Servers.own) -> String { base == own ? "site" : base }

    private static func query(_ extra: [CFString: Any] = [:], at base: String = Api.base) -> [CFString: Any] {
        var q: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: service,
            kSecAttrAccount: account(for: base),
        ]
        if accessGroupWorks { q[kSecAttrAccessGroup] = Shared.group }
        return q.merging(extra) { _, b in b }
    }

    private static var accessGroupWorks: Bool {
        if let known = probed.withLock({ $0 }) { return known }
        let probe: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword, kSecAttrService: service + ".probe", kSecAttrAccount: "probe",
            kSecAttrAccessGroup: Shared.group, kSecValueData: Data("1".utf8),
            kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let status = SecItemAdd(probe as CFDictionary, nil)
        SecItemDelete(
            [kSecClass: kSecClassGenericPassword, kSecAttrService: service + ".probe", kSecAttrAccessGroup: Shared.group] as CFDictionary)
        guard let works = probeAnswer(status) else { return true }
        probed.withLock { $0 = works }
        return works
    }
    private static let probed = Mutex<Bool?>(nil)

    static func probeAnswer(_ status: OSStatus) -> Bool? {
        if status == errSecInteractionNotAllowed { return nil }
        return status == errSecSuccess || status == errSecDuplicateItem
    }

    static func read() -> String? {
        if case .found(let token) = lookup() { return token }
        return nil
    }

    enum Lookup: Equatable {
        case found(String)
        case none
        case locked
    }

    static var gone: Bool { SecItemCopyMatching(query() as CFDictionary, nil) == errSecItemNotFound }

    static func lookup(at base: String = Api.base) -> Lookup {
        var out: CFTypeRef?
        let one = query([kSecReturnData: true, kSecMatchLimit: kSecMatchLimitOne], at: base)
        let answer = lookupAnswer(SecItemCopyMatching(one as CFDictionary, &out), data: out as? Data)
        if case .found(let token) = answer { came(token, from: base) }
        return answer
    }

    static func lookupAnswer(_ status: OSStatus, data: Data?) -> Lookup {
        if status == errSecInteractionNotAllowed { return .locked }
        guard status == errSecSuccess, let token = data.flatMap({ String(data: $0, encoding: .utf8) }) else { return .none }
        return .found(token)
    }

    struct Keychain {
        var update: (CFDictionary, CFDictionary) -> OSStatus = SecItemUpdate
        var add: (CFDictionary) -> OSStatus = { SecItemAdd($0, nil) }
    }

    nonisolated(unsafe) static var keychain = Keychain()

    @discardableResult
    static func save(_ token: String) -> Bool {
        let data = Data(token.utf8)
        let base = Api.base
        came(token, from: base)
        let found = keychain.update(query(at: base) as CFDictionary, [kSecValueData: data] as CFDictionary)
        guard found == errSecItemNotFound else { return found == errSecSuccess }
        return keychain.add(
            query([kSecValueData: data, kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly], at: base)
                as CFDictionary)
            == errSecSuccess
    }

    static func clear() {
        SecItemDelete(query() as CFDictionary)
    }

    private struct Ended: Codable {
        let token: String
        let base: String
        let replaced: Bool?
    }

    private static func endedQuery(_ extra: [CFString: Any]) -> CFDictionary {
        var q: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: "sh.rcn.terminus.ended"]
        if accessGroupWorks { q[kSecAttrAccessGroup] = Shared.group }
        return q.merging(extra) { _, b in b } as CFDictionary
    }

    private static func endedName(_ token: String) -> String {
        SHA256.hash(data: Data(token.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    @discardableResult
    static func keepEnded(_ token: String, replaced: Bool = false) -> Bool {
        let item = Ended(token: token, base: home(of: token) ?? Api.base, replaced: replaced)
        guard let data = try? JSONEncoder().encode(item) else { return false }
        return keychain.add(
            endedQuery([
                kSecAttrAccount: endedName(token), kSecValueData: data,
                kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            ])) == errSecSuccess
    }

    static var ended: [String] { Array(endedSessions.keys) }

    static var endedSessions: [String: Bool] {
        var out: CFTypeRef?
        guard SecItemCopyMatching(endedQuery([kSecReturnData: true, kSecMatchLimit: kSecMatchLimitAll]), &out) == errSecSuccess else {
            return [:]
        }
        return (out as? [Data] ?? []).reduce(into: [:]) { sessions, data in
            guard let kept = try? JSONDecoder().decode(Ended.self, from: data) else { return }
            came(kept.token, from: kept.base)
            sessions[kept.token] = kept.replaced == true
        }
    }

    static func dropEnded(_ token: String) {
        SecItemDelete(endedQuery([kSecAttrAccount: endedName(token)]))
    }
}
