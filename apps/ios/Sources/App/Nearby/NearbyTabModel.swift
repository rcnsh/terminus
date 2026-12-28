import CoreLocation
import Observation

@MainActor @Observable
final class NearbyTabModel {
    static let shared = NearbyTabModel()

    private(set) var stops: [NearbyStop]?
    private var inFlight = 0
    var loading: Bool { inFlight > 0 }
    private(set) var finding = false
    private(set) var error: String?
    private(set) var fetchedAt: Date?
    private var answeredAt: Date?
    var clock: () -> Date = { Date() }
    var onScreen = false { didSet { if oldValue, !onScreen { dropSecond() } } }

    private var loadTask: Task<Void, Never>?
    private var loadID = 0
    private var waitingForFix = false
    private var second: Task<Void, Never>?
    private var asks = 0
    private var newestShown = 0

    func reset() {
        loadTask?.cancel()
        loadTask = nil
        loadID += 1
        dropSecond()
        stops = nil
        error = nil
        fetchedAt = nil
        answeredAt = nil
    }

    func languageChanged() {
        answeredAt = nil
        if onScreen { Task { await load(restart: true, waiting: false) } }
    }

    func locationChanged() { answeredAt = nil }

    func load(restart: Bool = false, waiting: Bool = true) async {
        AppModel.shared.checkToken()
        guard let token = AppModel.shared.token else { return }
        if loadTask != nil {
            if !restart, !(waiting && waitingForFix) {
                await loadTask?.value
                return
            }
            loadTask?.cancel()
        }
        dropSecond()
        loadID += 1
        waitingForFix = false
        let id = loadID
        let task = Task { await fetch(token: token, waiting: waiting) }
        loadTask = task
        await task.value
        if loadID == id { loadTask = nil }
    }

    private func fetch(token: String, waiting: Bool) async {
        inFlight += 1
        defer { inFlight -= 1 }
        let mine = loadID
        var place: CLLocation?
        var new: Task<CLLocation?, Never>?
        if waiting {
            (place, new) = await Locator.shared.now()
            if place == nil, new != nil {
                finding = true
                place = await Locator.shared.graceFix()
                if mine == loadID { finding = false }
                if place != nil { new = nil }
            }
        } else {
            waitingForFix = true
            place = await Locator.shared.soonFix()
            if mine == loadID { waitingForFix = false }
        }
        guard mine == loadID, !Task.isCancelled else { return }
        if let new { follow(new, after: place, token: token) }
        await ask(from: place, token: token)
    }

    private func follow(_ new: Task<CLLocation?, Never>, after place: CLLocation?, token: String) {
        let sentAt = Date()
        second = Task {
            let fix = await new.value
            guard !Task.isCancelled, onScreen, Locator.refreshAgain(sent: place, new: fix, sentAt: sentAt) else { return }
            inFlight += 1
            await ask(from: fix, token: token, isSecond: true)
            inFlight -= 1
        }
    }

    private func dropSecond() {
        second?.cancel()
        second = nil
        finding = false
    }

    private func ask(from place: CLLocation?, token: String, isSecond: Bool = false) async {
        let app = AppModel.shared
        let gen = app.session
        asks += 1
        let mine = asks
        let acc = place?.acc
        func isNews() -> Bool { gen == app.session && !Task.isCancelled && mine > newestShown }
        do {
            let (stops, data) = try await Api(token: token).nearby(
                lat: place?.coordinate.latitude, lon: place?.coordinate.longitude, acc: acc, stopped: true)
            if gen == app.session { app.checkToken() }
            guard isNews() else { return }
            newestShown = mine
            TripSync.nearbyFetched(data, token: token, placed: place != nil && Api.takesPlace(acc: acc))
            self.stops = stops
            fetchedAt = clock()
            answeredAt = fetchedAt
            error = nil
        } catch let e as ApiError where e.status == 401 {
            if gen == app.session { app.rejected(token, reason: signedOutHere) }
        } catch {
            guard isNews(), !isSecond else { return }
            switch error {
            case is CancellationError: return
            case let e as ApiError: self.error = e.message
            case is DecodingError: self.error = L("Unexpected response from terminus")
            case let e as URLError where e.code == .cancelled: return
            default: self.error = L("Offline")
            }
            Timings.drop(.tab(.nearby))
        }
    }

    func pull() async -> PullOutcome {
        let start = clock()
        if !Pull.shouldFetch(lastOK: answeredAt, now: start) { return .upToDate(nextInS: nil) }
        await load()
        return (answeredAt ?? .distantPast) >= start ? .updated : .failed
    }

    func poll() async {
        let wait = Self.waitOnOpening(lastOK: answeredAt, now: clock())
        if wait > 0 { try? await Task.sleep(for: .seconds(wait)) }
        var waiting = wait == 0
        var older = loadTask
        while !Task.isCancelled {
            await load(waiting: waiting)
            if let asked = older, loadTask == nil || loadTask == asked, error != nil { await load(restart: true) }
            older = nil
            waiting = false
            try? await Task.sleep(for: .seconds(max(AppModel.pollGap, Quiet.wait())))
        }
    }

    static func waitOnOpening(lastOK: Date?, now: Date) -> TimeInterval {
        guard let lastOK, !Pull.shouldFetch(lastOK: lastOK, now: now) else { return 0 }
        return max(0, AppModel.pollGap - now.timeIntervalSince(lastOK))
    }
}
