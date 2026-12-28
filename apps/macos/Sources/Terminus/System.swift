import CoreLocation
import Foundation
import Security

enum TokenStore {
    private static let account = "device-token"

    private enum Lookup {
        case found(String)
        case missing
        case failed
    }

    nonisolated(unsafe) static var folder: URL? = Bench.folder { didSet { keychainDone = false } }

    nonisolated(unsafe) private static var keychainDone = false

    private static var folderName: String { folderName(for: Api.base) }

    static func folderName(for base: String, own: String? = Servers.own, beta: Bool = Api.isBeta) -> String {
        base != own ? "terminus-dev" : beta ? "terminus-beta" : "terminus"
    }

    static var fileURL: URL {
        (folder ?? AppData.support.appendingPathComponent(folderName, isDirectory: true)).appendingPathComponent("device-token")
    }

    private static func lookup() -> Lookup {
        do {
            let t = try String(contentsOf: fileURL, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
            return t.isEmpty ? .missing : .found(t)
        } catch  where !isMissing(error) {
            return .failed
        } catch {}
        guard folderName == "terminus", !keychainDone else { return .missing }
        let r = migrateKeychain()
        if case .failed = r {} else { keychainDone = true }
        return r
    }

    static func isMissing(_ error: Error) -> Bool {
        let e = error as NSError
        if e.domain == NSCocoaErrorDomain, e.code == NSFileReadNoSuchFileError { return true }
        if e.domain == NSPOSIXErrorDomain, e.code == Int(ENOENT) { return true }
        return (e.userInfo[NSUnderlyingErrorKey] as? NSError).map(isMissing) ?? false
    }

    static var exists: Bool {
        if case .missing = lookup() { return false }
        return true
    }

    static func read() -> String? {
        if case .found(let t) = lookup() { return t }
        return nil
    }

    private static var questionURL: URL { fileURL.deletingLastPathComponent().appendingPathComponent("question-token") }

    static var inQuestion: String? {
        get {
            let kind = try? FileManager.default.attributesOfItem(atPath: questionURL.path)[.type] as? FileAttributeType
            guard kind == .typeRegular else { return nil }
            return (try? String(contentsOf: questionURL, encoding: .utf8)).flatMap { $0.isEmpty ? nil : $0 }
        }
        set {
            if let newValue {
                writePrivately(Data(newValue.utf8), to: questionURL)
            } else {
                try? FileManager.default.removeItem(at: questionURL)
            }
        }
    }

    static var inTheWay: Bool {
        guard let there = try? FileManager.default.attributesOfItem(atPath: fileURL.path) else { return false }
        return there[.immutable] as? Bool == true || !FileManager.default.isReadableFile(atPath: fileURL.path)
    }

    static func writeAgain(_ token: String) { writePrivately(Data(token.utf8), to: fileURL) }

    @discardableResult
    static func write(_ token: String?) -> Bool {
        Kept.clear()
        guard let token else {
            try? FileManager.default.removeItem(at: fileURL)
            deleteKeychainItem()
            return !FileManager.default.fileExists(atPath: fileURL.path)
        }
        return writePrivately(Data(token.utf8), to: fileURL)
    }

    @discardableResult
    static func writePrivately(_ data: Data, to file: URL) -> Bool {
        let fm = FileManager.default
        let dir = file.deletingLastPathComponent()
        do {
            try fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: dir.path)
            let tmp = dir.appendingPathComponent(".\(file.lastPathComponent)-\(UUID().uuidString)")
            defer { try? fm.removeItem(at: tmp) }
            guard fm.createFile(atPath: tmp.path, contents: data, attributes: [.posixPermissions: 0o600]) else { return false }
            if rename(tmp.path, file.path) == 0 { return true }
            _ = try fm.replaceItemAt(file, withItemAt: tmp)
            try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
            return true
        } catch {
            return false
        }
    }

    private static var keychainQuery: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: AppData.keychainService,
            kSecAttrAccount as String: account,
        ]
    }

    private static func migrateKeychain() -> Lookup {
        var query = keychainQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &out)
        switch status {
        case errSecSuccess:
            guard let data = out as? Data, let s = String(data: data, encoding: .utf8) else { return .missing }
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !t.isEmpty else { return .missing }
            if writePrivately(Data(t.utf8), to: fileURL) { deleteKeychainItem() }
            return .found(t)
        case errSecItemNotFound:
            return .missing
        default:
            return .failed
        }
    }

    private static func deleteKeychainItem() {
        SecItemDelete(keychainQuery as CFDictionary)
    }
}

func fixUncertaintyM(accuracy: Double, ageS: Double) -> Double? {
    guard accuracy >= 0 else { return nil }
    return accuracy + max(ageS, 0) * 1.3
}

struct Here {
    let fix: CLLocation?
    let acc: Double?

    init(_ fix: CLLocation?, now: Date = Date()) {
        acc = fix.flatMap { fixUncertaintyM(accuracy: $0.horizontalAccuracy, ageS: now.timeIntervalSince($0.timestamp)) }
        self.fix = acc == nil ? nil : fix
    }

    var lat: Double? { fix?.coordinate.latitude }
    var lon: Double? { fix?.coordinate.longitude }
    var rough: Bool { acc.map { $0 > Self.roughM } ?? true }

    static let knownS: TimeInterval = 10 * 60
    static let freshS: TimeInterval = 60
    static let roughM: Double = 200
    static let movedM: CLLocationDistance = 50

    static func known(_ fixes: [CLLocation?], now: Date = Date()) -> CLLocation? {
        fixes.compactMap { $0 }
            .filter { $0.horizontalAccuracy >= 0 && now.timeIntervalSince($0.timestamp) < knownS }
            .max { $0.timestamp < $1.timestamp }
    }

    static func needsNewFix(_ known: CLLocation?, now: Date = Date()) -> Bool {
        known.map { now.timeIntervalSince($0.timestamp) > freshS } ?? true
    }

    func isNear(_ other: Here) -> Bool {
        guard !rough, !other.rough, let fix, let there = other.fix else { return rough == other.rough }
        return there.distance(from: fix) <= Self.movedM
    }

    func isMoved(by new: CLLocation?) -> Bool {
        guard let new, new.horizontalAccuracy >= 0, new.horizontalAccuracy <= Self.roughM else { return false }
        guard let fix, !rough else { return true }
        return new.distance(from: fix) > Self.movedM
    }
}

@MainActor
protocol PlaceStandIn {
    var status: CLAuthorizationStatus { get }
    var held: CLLocation? { get }
    func next() async -> CLLocation?
}

@MainActor
final class Locator: NSObject, CLLocationManagerDelegate {
    private let longestS: TimeInterval
    let nearbyS: TimeInterval

    private lazy var manager = CLLocationManager()
    private let standIn: (any PlaceStandIn)?
    private var waiting: [UUID: CheckedContinuation<CLLocation?, Never>] = [:]
    private var last: CLLocation?

    init(standIn: (any PlaceStandIn)? = Bench.place, longestS: TimeInterval = 5, nearbyS: TimeInterval = 1.5) {
        self.standIn = standIn
        self.longestS = longestS
        self.nearbyS = nearbyS
        super.init()
        guard standIn == nil else { return }
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
    }

    private var status: CLAuthorizationStatus { standIn?.status ?? manager.authorizationStatus }

    var authorized: Bool { status == .authorizedAlways || status == .authorized }

    var undecided: Bool { status == .notDetermined }
    var denied: Bool { [.denied, .restricted].contains(status) }

    func ask() { if !Bench.on { manager.requestWhenInUseAuthorization() } }

    var known: CLLocation? {
        guard authorized else { return nil }
        return Here.known([last, standIn.map(\.held) ?? manager.location])
    }

    func useKnown() -> CLLocation? {
        guard let known else { return nil }
        last = known
        return known
    }

    func current(maxAge: TimeInterval = 120) async -> CLLocation? {
        guard authorized else { return nil }
        if let last, -last.timestamp.timeIntervalSinceNow < maxAge { return last }
        return await newFix() ?? Here.known([last])
    }

    func newFix(within limit: TimeInterval? = nil) async -> CLLocation? {
        guard authorized, !Task.isCancelled else { return nil }
        let id = UUID()
        let limit = limit ?? longestS
        let late = Task {
            try? await Task.sleep(for: .seconds(limit))
            resolve(id, nil)
        }
        defer { late.cancel() }
        return await withTaskCancellationHandler {
            await withCheckedContinuation { cont in
                waiting[id] = cont
                if waiting.count == 1 { request() }
            }
        } onCancel: {
            Task { @MainActor in self.resolve(id, nil) }
        }
    }

    private func request() {
        guard let standIn else { return manager.requestLocation() }
        Task { if let fix = await standIn.next() { finish(fix) } }
    }

    private func resolve(_ id: UUID, _ loc: CLLocation?) { waiting.removeValue(forKey: id)?.resume(returning: loc) }

    private func finish(_ loc: CLLocation?) {
        if let loc { last = loc }
        for id in Array(waiting.keys) { resolve(id, loc) }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        let loc = locations.last
        Task { @MainActor in self.finish(loc) }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        Task { @MainActor in self.finish(nil) }
    }
}
