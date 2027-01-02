import CoreLocation
import Foundation
import os

enum TokenStore {
    private enum Lookup {
        case found(String)
        case missing
        case failed
    }

    private static let folderNow = OSAllocatedUnfairLock<URL?>(initialState: Bench.folder)

    static var folder: URL? {
        get { folderNow.withLock { $0 } }
        set { folderNow.withLock { $0 = newValue } }
    }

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
        } catch {
            return isMissing(error) ? .missing : .failed
        }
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
        if case .found(let t) = lookup(), !kept.contains(Ended(token: t, reason: .leaving)) { return t }
        return nil
    }

    private static var endedURL: URL { fileURL.deletingLastPathComponent().appendingPathComponent("ended-tokens") }

    enum EndReason: String {
        case discarded = ""
        case leaving = " leaving"
        case replaced = " replaced"
    }

    struct Ended: Equatable {
        let token: String
        let reason: EndReason
        var line: String { token + reason.rawValue }
    }

    private static func readEnded(_ line: Substring) -> Ended? {
        let token = line.prefix { $0 != " " }
        guard !token.isEmpty, let reason = EndReason(rawValue: String(line.dropFirst(token.count))) else { return nil }
        return Ended(token: String(token), reason: reason)
    }

    static var kept: [Ended] {
        let kind = try? FileManager.default.attributesOfItem(atPath: endedURL.path)[.type] as? FileAttributeType
        guard kind == .typeRegular else { return [] }
        return (try? String(contentsOf: endedURL, encoding: .utf8))?.split(separator: "\n").compactMap(readEnded) ?? []
    }

    static var ended: [String] { kept.map(\.token) }

    private static func keep(_ all: [Ended]) -> Bool {
        guard all.isEmpty else { return writePrivately(Data(all.map(\.line).joined(separator: "\n").utf8), to: endedURL) }
        try? FileManager.default.removeItem(at: endedURL)
        return true
    }

    @discardableResult
    static func keepEnded(_ token: String, reason: EndReason = .discarded) -> Bool {
        let all = kept
        let had = all.first { $0.token == token }
        if let had, had.reason == .leaving || had.reason == reason { return true }
        return keep(all.filter { $0.token != token } + [Ended(token: token, reason: reason)])
    }

    static func dropEnded(_ token: String) {
        let all = kept
        guard let had = all.first(where: { $0.token == token }) else { return }
        if had.reason == .leaving, case .found(token) = lookup() {
            write(nil)
            if case .found(token) = lookup() { return }
        }
        _ = keep(all.filter { $0.token != token })
    }

    static var inTheWay: Bool {
        guard let there = try? FileManager.default.attributesOfItem(atPath: fileURL.path) else { return false }
        return there[.immutable] as? Bool == true || !FileManager.default.isReadableFile(atPath: fileURL.path)
    }

    static func writeAgain(_ token: String) { writePrivately(Data(token.utf8), to: fileURL) }

    static func adopt(_ token: String, replacing previous: String?) -> Bool {
        if let previous, !keepEnded(previous, reason: .replaced) { return false }
        guard write(token) else {
            if let previous { dropEnded(previous) }
            return false
        }
        dropEnded(token)
        return true
    }

    @discardableResult
    static func write(_ token: String?) -> Bool {
        guard let token else {
            Kept.clear()
            try? FileManager.default.removeItem(at: fileURL)
            return !FileManager.default.fileExists(atPath: fileURL.path)
        }
        guard writePrivately(Data(token.utf8), to: fileURL) else { return false }
        Kept.clear()
        return true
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
    var isWornOut: Bool { rough && fix.map { $0.horizontalAccuracy <= Self.roughM } ?? false }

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

    func current(maxAge: TimeInterval = 120, notRough: Bool = false) async -> CLLocation? {
        guard authorized else { return nil }
        if let last, -last.timestamp.timeIntervalSinceNow < maxAge, !notRough || !Here(last).rough { return last }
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
