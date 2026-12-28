import CoreLocation
import SwiftUI

@MainActor @Observable
final class MapModel {
    static let shared = MapModel()

    enum Sheet: Equatable {
        struct Bus: Equatable {
            let id: String
            var stops = false
            var all = false
        }
        case stop(String, from: Bus? = nil)
        case bus(Bus)

        var subject: String {
            switch self {
            case .stop(let code, _): "stop:\(code)"
            case .bus(let b): "bus:\(b.id)"
            }
        }
    }

    enum BusStatus: Equatable {
        case finding
        case running(Int)
        case noneRunning, unavailable
    }

    struct Spot: Equatable {
        let lat: Double
        let lon: Double
    }

    var campus: CampusMap?
    @ObservationIgnored private var campusZh: Bool?
    var style: URL?
    var failed = false
    var selected: String?
    var buses: [LiveBus] = []
    var busAnswers = 0
    var busesStale = false
    var busStatus: BusStatus?
    var sheet: Sheet? {
        didSet {
            if oldValue == nil, sheet != nil { sheetsOpened += 1 }
            if oldValue?.subject != sheet?.subject { sheetTurn += 1 }
        }
    }
    @ObservationIgnored private(set) var sheetTurn = 0
    private(set) var sheetsOpened = 0
    var board: Board?
    var boardFailed = false
    var boardError = false
    var me: Spot?
    var downloading = false
    var downloadFailed = false
    var recentre = 0
    var focus: Spot?
    var focusCount = 0
    var locateCount = 0
    var notice: String?
    var noticeUndo: (() -> Void)?
    @ObservationIgnored private var noticeID = 0

    var profile: ProfileDoc? { saver.doc }
    @ObservationIgnored private lazy var saver: ProfileSaver = {
        let s = ProfileSaver(wire: .readingFirst)
        s.say = { [weak self] in self?.say($0) }
        s.saying = { $0 is ApiError ? L("Not saved. %@", failureMessage($0)) : L("Not saved. Check your connection.") }
        s.onRejected = { AppModel.shared.rejected($0, reason: signedOutHere) }
        return s
    }()

    @ObservationIgnored var routesDrawn = false
    @ObservationIgnored var streetsDrawn = false

    private var heardAt: Date?
    private var look: (dark: Bool, zh: Bool)?
    private var wanted: (dark: Bool, zh: Bool)?
    private var opening = false
    private var pendingFocus: String?

    var openStop: String? { if case .stop(let c, _) = sheet { c } else { nil } }
    var openBus: LiveBus? { if case .bus(let b) = sheet { buses.first { $0.id == b.id } } else { nil } }

    private var app: AppModel { AppModel.shared }

    func open(dark: Bool, zh: Bool) {
        wanted = (dark, zh)
        guard !opening else { return }
        let changed = look.map { $0 != (dark, zh) } ?? true
        guard changed || campus == nil || campusZh != zh || style == nil || downloadFailed else { return }
        opening = true
        Task {
            await load(dark: dark, zh: zh, changed: changed)
            opening = false
            if let w = wanted, look.map({ $0 != w }) ?? true { open(dark: w.dark, zh: w.zh) }
        }
    }

    private func load(dark: Bool, zh: Bool, changed: Bool) async {
        look = (dark, zh)
        if campus == nil || campusZh != zh {
            let token = app.token
            do {
                show(try await CampusStore.shared.load(self, token: token) { [weak self] in self?.show($0) })
                campusArrived()
            } catch let e as ApiError where e.status == 401 {
                if let token { app.rejected(token, reason: signedOutHere) }
            } catch {}
        }
        if changed || style == nil { style = await MapFiles.style(dark: dark, zh: zh) ?? style }
        failed = campus == nil || style == nil
        guard !failed else { return Timings.drop(.mapFrame, .mapStreets) }
        downloading = !MapFiles.hasTiles
        do {
            let new = try await MapFiles.keepTiles()
            if new || style.map({ !MapFiles.readsTiles($0) }) == true, let look {
                style = await MapFiles.style(dark: look.dark, zh: look.zh) ?? style
            }
            downloadFailed = false
        } catch {
            downloadFailed = !MapFiles.hasTiles
            if downloadFailed { Timings.drop(.mapStreets) }
        }
        downloading = false
    }

    private func show(_ copy: CampusCopy) { (campus, campusZh) = (copy.map, Lang.zh) }

    func tilesFailed(_ shown: URL) async {
        guard MapFiles.readsTiles(shown), let file = MapFiles.current, !MapFiles.looksLikeTiles(file), let look else { return }
        MapFiles.dropTiles()
        style = await MapFiles.style(dark: look.dark, zh: look.zh) ?? style
    }

    func choose(_ svc: String?) {
        selected = svc == selected ? nil : svc
        buses = []
        busesStale = false
        heardAt = nil
        busStatus = selected == nil ? nil : .finding
        if selected == nil || app.tab != .map { Timings.drop(.mapBus) } else { Timings.begin(.mapBus) }
        if case .bus = sheet { sheet = nil }
        if case .stop(let code, _?) = sheet { sheet = .stop(code) }
    }

    func show(_ svc: String) {
        if selected != svc { choose(svc) }
    }

    func home() {
        if selected != nil { choose(nil) }
        closeSheet()
        recentre += 1
    }

    nonisolated static func pollDelay(base: TimeInterval, failures: Int, quiet: TimeInterval) -> TimeInterval {
        max(min(base * pow(2, Double(min(failures, 6))), max(base, 60)), quiet)
    }

    @discardableResult
    func refreshBuses() async -> Bool {
        guard let svc = selected, let token = app.token else { return false }
        do {
            let data = try await Api(token: token).buses(svc: svc)
            guard svc == selected else { return false }
            guard let list = BusList.parse(data) else {
                Timings.drop(.mapBus)
                busStatus = .unavailable
                return true
            }
            buses = list.buses
            busesStale = list.stale && !list.buses.isEmpty
            heardAt = Date()
            busAnswers += 1
            busStatus = !list.available ? .unavailable : list.buses.isEmpty ? .noneRunning : .running(list.buses.count)
            if buses.isEmpty { Timings.drop(.mapBus) }
            if case .bus(let b) = sheet, !buses.contains(where: { $0.id == b.id }) { sheet = nil }
            return false
        } catch let e as ApiError where e.status == 401 {
            app.rejected(token, reason: signedOutHere)
            return false
        } catch {
            guard !Task.isCancelled, svc == selected else { return false }
            Timings.drop(.mapBus)
            busStatus = .unavailable
            if let heardAt, Date().timeIntervalSince(heardAt) > 15, !buses.isEmpty { busesStale = true }
            return true
        }
    }

    func open(stop code: String, from: Sheet.Bus? = nil) {
        if openStop != code {
            board = nil
            boardFailed = false
            boardError = false
        }
        sheet = .stop(code, from: from)
    }

    func open(bus id: String) { sheet = .bus(Sheet.Bus(id: id)) }

    var sheetSpot: Spot? {
        switch sheet {
        case .stop(let code, _): campus?.stop(code).map { Spot(lat: $0.lat, lon: $0.lon) }
        case .bus(let b): buses.first { $0.id == b.id }.map { Spot(lat: $0.lat, lon: $0.lon) }
        case nil: nil
        }
    }

    func showStop(_ code: String, from: Sheet.Bus? = nil) {
        if let campus, campus.stop(code) == nil { return }
        open(stop: code, from: from)
        if let stop = campus?.stop(code) {
            focus = Spot(lat: stop.lat, lon: stop.lon)
            focusCount += 1
        } else {
            pendingFocus = code
        }
    }

    private func campusArrived() {
        guard let code = pendingFocus else { return }
        pendingFocus = nil
        guard let stop = campus?.stop(code) else {
            if openStop == code { closeSheet() }
            return
        }
        focus = Spot(lat: stop.lat, lon: stop.lon)
        focusCount += 1
    }

    func closeSheet(ifShowing shown: Sheet?) {
        guard let shown, let now = sheet, now.subject == shown.subject else { return }
        closeSheet()
    }

    func closeSheet() {
        sheet = nil
    }

    func back() {
        if case .stop(_, let from?) = sheet, let bus = buses.first(where: { $0.id == from.id }) {
            sheet = .bus(from)
            focus = Spot(lat: bus.lat, lon: bus.lon)
            focusCount += 1
        } else {
            closeSheet()
        }
    }

    @discardableResult
    func refreshBoard() async -> Bool {
        guard let code = openStop, let token = app.token else { return false }
        do {
            let b = try await Api(token: token).board(stop: code, publicBuses: publicBuses)
            guard code == openStop else { return false }
            board = b
            boardFailed = false
            boardError = false
            return false
        } catch let e as ApiError {
            guard code == openStop else { return false }
            switch e.status {
            case 401:
                app.rejected(token, reason: signedOutHere)
                return false
            case 404:
                board = Board(
                    code: code, name: "", opposite: nil, oppositeAcross: false, oppositeName: nil, available: false, rows: [], asOf: nil)
                boardFailed = false
                boardError = false
                return false
            default:
                boardError = true
                boardFailed = false
                return true
            }
        } catch is DecodingError {
            if code == openStop {
                boardError = true
                boardFailed = false
            }
            return true
        } catch {
            if Task.isCancelled || code != openStop { return false }
            boardFailed = true
            boardError = false
            return true
        }
    }

    func locate() async {
        guard Locator.shared.allowed, let at = await Locator.shared.fix(maxAge: 20) else { return }
        me = Spot(lat: at.coordinate.latitude, lon: at.coordinate.longitude)
    }

    func locateMe() async {
        let loc = Locator.shared
        await loc.decide()
        guard loc.allowed else { return }
        guard let at = await loc.fix(maxAge: 20) else {
            say(L("Couldn't get your location."))
            return
        }
        me = Spot(lat: at.coordinate.latitude, lon: at.coordinate.longitude)
        locateCount += 1
    }

    func say(_ text: String, undo: (() -> Void)? = nil, for seconds: Double? = nil) {
        notice = text
        noticeUndo = undo
        noticeID += 1
        let mine = noticeID
        announce(text)
        Task {
            try? await Task.sleep(for: .seconds(seconds ?? (undo == nil ? 4 : 6)))
            if noticeID == mine {
                notice = nil
                noticeUndo = nil
            }
        }
    }

    func loadProfile() async {
        guard let token = app.token else { return }
        let (session, revision) = (app.session, saver.revision)
        guard let (data, tag) = try? await Api(token: token).profileData(), let doc = ProfileDoc(data: data) else { return }
        guard app.session == session else { return }
        saver.loaded(doc, tag: tag, askedAt: revision)
    }

    func reset() {
        saver.reset()
        notice = nil
        noticeUndo = nil
    }

    var publicBuses: Bool { profile?.publicBuses ?? false }

    func isFavourite(_ code: String) -> Bool { profile?.place(at: code) != nil }

    var favouritesFull: Bool { profile.map { $0.places.count >= $0.limits.places } ?? false }

    private func change(_ edit: @escaping (inout ProfileDoc) -> Void) {
        saver.edit(by: .app, as: .whole, edit)
    }

    func toggleFavourite(_ code: String, name: String) {
        guard isFavourite(code) else {
            change { if $0.place(at: code) == nil { $0.addPlace(label: name, to: code) } }
            if isFavourite(code) { announce(L("In your favourites")) }
            return
        }
        var removed: RemovedPlace?
        change { doc in
            if let place = doc.place(at: code) { removed = doc.removePlace(key: place.key) }
        }
        guard let removed else { return }
        let session = app.session
        say(L("%@ removed from favourites", removed.label)) { [weak self] in
            guard let self, app.session == session else { return }
            notice = nil
            noticeUndo = nil
            change { $0.restorePlace(removed) }
        }
    }
}

extension ProfileWire {
    static let readingFirst = ProfileWire(
        fetch: api.fetch,
        save: { token, profile, tag in
            guard let tag else { throw ApiError(status: 412, message: "") }
            return try await api.save(token, profile, tag)
        })
}
