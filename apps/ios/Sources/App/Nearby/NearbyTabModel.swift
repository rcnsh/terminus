import CoreLocation
import Observation

@MainActor @Observable
final class NearbyTabModel {
    static let shared = NearbyTabModel()

    private(set) var stops: [NearbyStop]?
    private(set) var home: NearHome?
    private let placed = PlacedAsk(source: { Locator.shared.forNearby })
    var loading: Bool { placed.loading }
    var finding: Bool { placed.finding }
    private(set) var error: String?
    private(set) var fetchedAt: Date?
    private var answeredAt: Date?
    private var permission: CLAuthorizationStatus?
    private var freshAnswer: Date? { permission == Locator.shared.status ? answeredAt : nil }
    var clock: () -> Date = { Date() }
    private var screen: UUID?
    var onScreen = false {
        didSet {
            if oldValue, !onScreen, placed.following || placed.finding {
                answeredAt = nil
                placed.drop()
            }
        }
    }

    static var oldS: TimeInterval { 2 * AppModel.pollS }

    func counted(_ stops: [NearbyStop], _ now: Date) -> [NearbyStop] {
        let got = fetchedAt?.addingTimeInterval(ServerClock.skew)
        return stops.map { $0.aged(got: got, now: now, old: Self.oldS) }
    }

    private var asks = 0
    private var newestShown = 0

    func showing(_ shown: Bool, in view: UUID) {
        guard shown || screen == view else { return }
        screen = shown ? view : nil
        onScreen = shown
    }

    func reset() {
        placed.drop()
        stops = nil
        home = nil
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
        let changed = permission != Locator.shared.status
        if changed {
            permission = Locator.shared.status
            answeredAt = nil
        }
        await placed.load(restart: restart || changed, waiting ? .whenPlaced : .afterTheFix) { [self] place, turn in
            if turn == .second, !onScreen { return }
            await ask(from: place, token: token, isSecond: turn == .second)
        }
    }

    private func ask(from place: CLLocation?, token: String, isSecond: Bool = false) async {
        let app = AppModel.shared
        let gen = app.session
        asks += 1
        let mine = asks
        let place = place.flatMap { $0.isWornOut ? nil : $0 }
        let acc = place?.acc
        let asked = Date()
        func isNews() -> Bool { gen == app.session && !Task.isCancelled && mine > newestShown }
        do {
            let (reply, data) = try await Api(token: token).nearby(
                lat: place?.coordinate.latitude, lon: place?.coordinate.longitude, acc: acc)
            if gen == app.session { app.checkToken() }
            guard isNews() else { return }
            newestShown = mine
            let located = place != nil && Api.takesPlace(acc: acc)
            TripSync.nearbyFetched(data, token: token, placed: located, asked: asked)
            stops = reply.stops
            home = reply.home
            fetchedAt = clock()
            answeredAt = fetchedAt
            error = nil
        } catch let e as ApiError where e.status == 401 {
            if gen == app.session { app.rejected(token) }
        } catch {
            guard isNews(), !isSecond else { return }
            switch error {
            case is CancellationError: return
            case let e as ApiError: self.error = e.message
            case is DecodingError: self.error = L("Unexpected response from terminus")
            case let e as URLError where e.code == .cancelled: return
            default: self.error = L("Offline")
            }
            Timings.drop(.tab(.buses))
        }
    }

    func pull() async -> PullOutcome {
        let start = clock()
        if !Pull.shouldFetch(lastOK: freshAnswer, now: start) { return .upToDate(nextInS: nil) }
        await load()
        return (answeredAt ?? .distantPast) >= start ? .updated : .failed
    }

    func poll() async {
        let wait = Self.waitOnOpening(lastOK: freshAnswer, now: clock())
        if wait > 0 { try? await Task.sleep(for: .seconds(wait)) }
        var waiting = wait == 0
        var older = placed.inProgress
        while !Task.isCancelled {
            await load(waiting: waiting)
            if let asked = older, placed.nothingNewer(than: asked), error != nil { await load(restart: true) }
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
