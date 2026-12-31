import CoreLocation
import Observation

@MainActor @Observable
final class Locator: NSObject, CLLocationManagerDelegate {
    #if DEBUG
        static var shared = Locator()
    #else
        static let shared = Locator()
    #endif

    private let manager: CLLocationManager
    private let grace: Duration
    private let longest: Duration
    private(set) var status: CLAuthorizationStatus
    private(set) var reduced: Bool
    private var waiting: [UUID: CheckedContinuation<CLLocation?, Never>] = [:]
    private var deciding: [CheckedContinuation<Void, Never>] = []

    init(manager: CLLocationManager = CLLocationManager(), grace: Duration = .seconds(Locator.graceS), longest: Duration = .seconds(6)) {
        self.manager = manager
        self.grace = grace
        self.longest = longest
        status = manager.authorizationStatus
        reduced = manager.accuracyAuthorization == .reducedAccuracy
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyNearestTenMeters
    }

    var undecided: Bool { status == .notDetermined }
    var denied: Bool { status == .denied || status == .restricted }
    var allowed: Bool { status == .authorizedWhenInUse || status == .authorizedAlways }
    var approximate: Bool { allowed && reduced }

    func ask() {
        #if TERMINUS_APP
            Timings.dropAll()
        #endif
        manager.requestWhenInUseAuthorization()
    }

    func decide() async {
        guard undecided else { return }
        await withCheckedContinuation { c in
            deciding.append(c)
            ask()
        }
    }

    func settle(_ s: CLAuthorizationStatus) {
        status = s
        guard s != .notDetermined else { return }
        let d = deciding
        deciding = []
        for c in d { c.resume() }
    }

    func fix(maxAge: TimeInterval = 60, wait: Duration = .seconds(6)) async -> CLLocation? {
        guard allowed else { return nil }
        if let last = manager.location, Self.fresh(last.timestamp, maxAge: maxAge) { return last }
        let id = UUID()
        return await withCheckedContinuation { c in
            waiting[id] = c
            if waiting.count == 1 { manager.requestLocation() }
            Task { @MainActor in
                try? await Task.sleep(for: wait)
                guard let c = self.waiting.removeValue(forKey: id) else { return }
                c.resume(returning: self.manager.location.flatMap { Self.fresh($0.timestamp, maxAge: maxAge) ? $0 : nil })
            }
        }
    }

    func soonFix() async -> CLLocation? {
        await logged { await graceFix() ?? known }
    }

    func graceFix() async -> CLLocation? { await fix(wait: grace) }

    var known: CLLocation? { allowed ? Self.toSend(nil, last: manager.location) : nil }

    #if TERMINUS_APP
        var forNearby: any PlaceSource {
            guard let known, !Api.takesPlace(acc: known.acc) else { return self }
            return BetterFix(locator: self)
        }

        private struct BetterFix: PlaceSource {
            let locator: Locator

            var known: CLLocation? { locator.known }

            func now() async -> (known: CLLocation?, new: Task<CLLocation?, Never>?) {
                (nil, Task { await locator.fix(maxAge: 0, wait: locator.longest) })
            }

            func graceFix() async -> CLLocation? { await locator.fix(maxAge: 0, wait: locator.grace) }

            func soonFix() async -> CLLocation? { await graceFix() ?? known }
        }

        func now() async -> (known: CLLocation?, new: Task<CLLocation?, Never>?) {
            let known = await logged { self.known }
            if !allowed || known.map({ Self.fresh($0.timestamp, maxAge: Self.freshS) }) == true { return (known, nil) }
            return (known, Task { await self.fix(wait: longest) })
        }
    #endif

    private func logged(_ find: () async -> CLLocation?) async -> CLLocation? {
        let asked = Date()
        let got = await find()
        PerfLog.write("location_wait", ms: Date().timeIntervalSince(asked) * 1000, start: .warm, [("fix", got == nil ? "no" : "yes")])
        return got
    }

    nonisolated static let graceS: TimeInterval = 1.5
    nonisolated static let freshS: TimeInterval = 60
    nonisolated static let lastMaxAgeS: TimeInterval = 10 * 60
    nonisolated static let maxAccM = Api.maxAccM
    nonisolated static let movedM: CLLocationDistance = 50

    nonisolated static func toSend(_ new: CLLocation?, last: CLLocation?, now: Date = Date()) -> CLLocation? {
        new ?? last.flatMap { fresh($0.timestamp, maxAge: lastMaxAgeS, now: now) ? $0 : nil }
    }

    nonisolated static func refreshAgain(sent: CLLocation?, new: CLLocation?, sentAt: Date = Date()) -> Bool {
        guard let new, new !== sent, (new.accAt(new.timestamp) ?? 0) <= maxAccM else { return false }
        guard let sent, !unplaced(sent, at: sentAt) else { return true }
        return new.distance(from: sent) > movedM
    }

    nonisolated static func apart(_ a: CLLocation?, _ b: CLLocation?) -> Bool {
        guard let a, let b else { return false }
        return a.distance(from: b) > movedM
    }

    nonisolated static func unplaced(_ sent: CLLocation?, at: Date) -> Bool { sent.map { ($0.accAt(at) ?? 0) > maxAccM } ?? true }

    nonisolated static func fresh(_ at: Date, maxAge: TimeInterval, now: Date = Date()) -> Bool {
        now.timeIntervalSince(at) < maxAge
    }

    var last: CLLocation? { allowed ? manager.location : nil }

    private func finish(_ loc: CLLocation?) {
        let w = waiting
        waiting = [:]
        for c in w.values { c.resume(returning: loc) }
    }

    nonisolated func locationManagerDidChangeAuthorization(_ m: CLLocationManager) {
        let s = m.authorizationStatus
        let reduced = m.accuracyAuthorization == .reducedAccuracy
        Task { @MainActor in
            self.reduced = reduced
            self.settle(s)
            #if TERMINUS_APP
                WidgetStore.hasOnlyApproximate = self.approximate
            #endif
        }
    }

    nonisolated func locationManager(_ m: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        let l = locations.last
        Task { @MainActor in self.finish(l) }
    }

    nonisolated func locationManager(_ m: CLLocationManager, didFailWithError error: Error) {
        Task { @MainActor in self.finish(nil) }
    }
}

extension CLLocation {
    var acc: Double? { accAt(Date()) }

    func accAt(_ now: Date) -> Double? {
        horizontalAccuracy >= 0 ? horizontalAccuracy + max(0, now.timeIntervalSince(timestamp)) * 1.3 : nil
    }

    var isWornOut: Bool { Api.takesPlace(acc: accAt(timestamp)) && !Api.takesPlace(acc: acc) }
}
