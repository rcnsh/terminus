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
        case stop(String, from: Bus? = nil, open: Bool = false, line: Bool = false)
        case bus(Bus)

        var subject: String {
            switch self {
            case .stop(let code, _, _, _): "stop:\(code)"
            case .bus(let b): "bus:\(b.id)"
            }
        }
    }

    enum BusStatus: Equatable {
        case finding
        case running(Int)
        case noneRunning, old, unavailable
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
    var aside: CGSize?
    var saysOnlyACount: Bool {
        if case .running = busStatus { !busesStale && notice == nil && !downloading && !downloadFailed } else { false }
    }
    var saysOfBuses: Bool { busStatus != nil && selected != nil }
    var saysAnything: Bool { busStatus != nil || busesStale || notice != nil || downloading || downloadFailed }
    var wordsFade: Bool { aside != nil && saysOnlyACount }
    var wordsMove: CGSize { saysOnlyACount ? .zero : aside ?? .zero }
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
    func timesLost(folded: Bool) -> String? {
        guard boardFailed || boardError else { return nil }
        if folded { return L("Couldn't update") }
        return boardFailed ? L("Live times need a connection.") : L("Couldn't load the times. Trying again.")
    }
    var me: Spot?
    var downloading = false
    var downloadFailed = false
    private(set) var aim: MapAim? = .campus
    private(set) var aimTurn = 0
    var notice: String?
    var noticeUndo: (() -> Void)?
    @ObservationIgnored private var noticeID = 0

    var profile: ProfileDoc? { saver.doc }
    @ObservationIgnored private lazy var saver: ProfileSaver = {
        let s = ProfileSaver { AppModel.shared.token }
        s.tell = { [weak self] in
            switch $0 {
            case .failed(let e): self?.say(e is ApiError ? L("Not saved. %@", failureMessage(e)) : L("Not saved. Check your connection."))
            case .turnedAway(let why): self?.say(why.said)
            case .rejected(let token): AppModel.shared.rejected(token)
            case .slow, .saved, .settled: break
            }
        }
        return s
    }()

    @ObservationIgnored var routesDrawn = false
    @ObservationIgnored var streetsDrawn = false

    private var heardAt: Date?
    private var look: (dark: Bool, zh: Bool)?
    private var wanted: (dark: Bool, zh: Bool)?
    private var opening = false

    var openStop: String? { if case .stop(let c, _, _, _) = sheet { c } else { nil } }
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
                if let token { app.rejected(token) }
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
        var under: String?
        if case .stop(let code, _, let open, _) = sheet {
            under = code
            sheet = .stop(code, open: open && selected == nil, line: selected != nil)
        }
        if let selected { head(for: .line(selected)) } else if let under { head(for: .stop(under)) } else { aim = nil }
    }

    func show(_ svc: String) {
        if selected != svc { choose(svc) }
    }

    func home() {
        if selected != nil { choose(nil) }
        closeSheet()
        backToCampus()
    }

    func backToCampus() {
        Timings.drop(.mapBus)
        head(for: .campus)
    }

    func movedByHand() {
        if aim != nil { aim = nil }
    }

    private func head(for aim: MapAim?) {
        self.aim = aim
        aimTurn += 1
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
            busStatus =
                !list.available ? .unavailable : !list.buses.isEmpty ? .running(list.buses.count) : list.stale ? .old : .noneRunning
            if buses.isEmpty { Timings.drop(.mapBus) }
            if case .bus(let b) = sheet, !buses.contains(where: { $0.id == b.id }) { closeSheet() }
            return false
        } catch let e as ApiError where e.status == 401 {
            app.rejected(token)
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
        if case .stop(code, let was, let open, _) = sheet {
            sheet = .stop(code, from: from ?? was, open: open)
        } else {
            board = nil
            boardFailed = false
            boardError = false
            sheet = .stop(code, from: from)
        }
        head(for: .stop(code))
    }

    func open(bus id: String) {
        sheet = .bus(Sheet.Bus(id: id))
        head(for: spot(ofBus: id).map { .spot(lat: $0.lat, lon: $0.lon) })
    }

    func unfold(_ open: Bool) {
        if case .stop(let code, let from, _, let line) = sheet { sheet = .stop(code, from: from, open: open, line: line) }
    }

    private func spot(ofBus id: String) -> Spot? { buses.first { $0.id == id }.map { Spot(lat: $0.lat, lon: $0.lon) } }

    func showStop(_ code: String, from: Sheet.Bus? = nil) {
        if let campus, campus.stop(code) == nil { return }
        open(stop: code, from: from)
        head(for: .stop(code, close: true))
    }

    private func campusArrived() {
        if let code = openStop, let campus, campus.stop(code) == nil { closeSheet() }
    }

    func closeSheet(ifShowing shown: Sheet?) {
        guard let shown, let now = sheet, now.subject == shown.subject else { return }
        closeSheet()
    }

    func closeSheet() {
        sheet = nil
        if aim?.ofSheet == true { aim = nil }
    }

    func back() {
        if case .stop(_, let from?, _, _) = sheet, let spot = spot(ofBus: from.id) {
            sheet = .bus(from)
            head(for: .spot(lat: spot.lat, lon: spot.lon, close: true))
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
                app.rejected(token)
                return false
            case 404:
                board = Board(
                    code: code, name: "", opposite: nil, oppositeAcross: false, oppositeName: nil, available: false, rows: [], asOf: nil)
                boardFailed = false
                boardError = false
                return false
            default:
                board = nil
                boardError = true
                boardFailed = false
                return true
            }
        } catch is DecodingError {
            if code == openStop {
                board = nil
                boardError = true
                boardFailed = false
            }
            return true
        } catch {
            if Task.isCancelled || code != openStop { return false }
            board = nil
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
        let spot = Spot(lat: at.coordinate.latitude, lon: at.coordinate.longitude)
        me = spot
        Timings.drop(.mapBus)
        head(for: .spot(lat: spot.lat, lon: spot.lon, close: true))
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
            change { $0.addPlace(label: name, to: code) }
            if isFavourite(code) { announce(L("In your favourites")) }
            return
        }
        guard let place = profile?.place(at: code), let removed = saver.removePlace(place.key, by: .app) else { return }
        let session = app.session
        say(L("%@ removed from favourites", removed.label)) { [weak self] in
            guard let self, app.session == session else { return }
            notice = nil
            noticeUndo = nil
            change { $0.restorePlace(removed) }
        }
    }
}
