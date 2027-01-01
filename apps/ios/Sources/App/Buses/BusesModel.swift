import Foundation
import Observation

enum BusSection: Int, CaseIterable { case nearby, pinned, services }

enum BusPinsState { case loading, ready, failed }

enum LineFailure {
    case unknown, unreached

    init(_ error: Error) { self = (error as? ApiError)?.status == 400 ? .unknown : .unreached }

    var words: String {
        switch self {
        case .unknown: L("This service's line isn't available.")
        case .unreached: L("Couldn't reach terminus. Check your connection and try again.")
        }
    }
}

@MainActor @Observable
final class BusesModel {
    static let shared = BusesModel()

    private(set) var campus: BusCampus?
    private var campusZh: Bool?
    private(set) var boards: [String: Board] = [:]
    private(set) var failed: Set<String> = []
    private(set) var across: Set<String> = []
    private(set) var lines: [String: Line] = [:]
    private(set) var lineFailed: [String: LineFailure] = [:]

    private(set) var pinned: [String: NearbyStop] = [:]
    private(set) var pinnedFailed: Set<String> = []
    private(set) var pinnedMissing: Set<String> = []
    private(set) var pinnedGot: [String: Date] = [:]
    @ObservationIgnored private var pinnedOwn: [String: (stop: NearbyStop, got: Date)] = [:]
    @ObservationIgnored private var guessesAsked: [String: Date] = [:]
    var pinSelected: String?
    private(set) var lineCounts: [String: LineCount] = [:]
    private var outs = BusOuts() {
        didSet { lineCounts = outs.shown }
    }
    private(set) var linesAskedAt: Date?
    @ObservationIgnored private var linesAsking = 0

    private(set) var pins: [String] = []
    private(set) var pinsState = BusPinsState.loading
    private(set) var pinLimit = BusPins.defaultMax
    @ObservationIgnored private var pinEdits = 0
    @ObservationIgnored private var pinSaves: Set<Int> = []
    private(set) var publicBuses = false

    var section = BusSection.nearby
    var homeID = 0
    var path: [BusRoute] = []
    var split = false

    var stopBeside: String? {
        guard split, path.count == 1, case .stop(let code) = path[0], pageBoard(code) == code else { return nil }
        return code
    }

    var chosen: BusRoute? { split ? path.first : nil }

    func open(_ route: BusRoute) {
        if split { path = [route] } else { path.append(route) }
    }
    private(set) var note: String?
    private var noteTask: Task<Void, Never>?

    var nextTimedAt: Date?
    var nextPinsAt: Date?

    var clock: () -> Date = { Date() }
    private var asked: [String: Date] = [:]
    private var answeredAt: [String: Date] = [:]
    private var asking: Set<String> = []
    private var session = -1

    static let minGapS: TimeInterval = 10
    static let guessGapS: TimeInterval = 300

    static func lineKey(_ svc: String, _ from: String?) -> String { "\(svc)|\(from ?? "")" }

    private var token: String? { AppModel.shared.token }

    private func current(_ s: Int) -> Bool {
        if s == AppModel.shared.session { AppModel.shared.checkToken() }
        return s == AppModel.shared.session
    }

    func languageChanged() {
        answeredAt = [:]
    }

    func sync() {
        let s = AppModel.shared.session
        guard s != session else { return }
        session = s
        campus = nil
        boards = [:]
        failed = []
        across = []
        lines = [:]
        lineFailed = [:]
        pinned = [:]
        pinnedFailed = []
        pinnedMissing = []
        pinnedGot = [:]
        pinnedOwn = [:]
        guessesAsked = [:]
        pinSelected = nil
        outs = BusOuts()
        linesAskedAt = nil
        pins = []
        pinsState = .loading
        pinSaves = []
        publicBuses = false
        section = .nearby
        path = []
        asked = [:]
        answeredAt = [:]
    }

    private func refused(_ e: Error, _ token: String) -> Bool {
        guard let e = e as? ApiError, e.status == 401 else { return false }
        AppModel.shared.rejected(token)
        return true
    }

    private func gaveUp(_ e: Error) {
        if !BusAsk.cancelled(e) { Timings.drop(.tab(.buses)) }
    }

    private func fresh(_ key: String) -> Bool {
        guard let at = asked[key] else { return false }
        return clock().timeIntervalSince(at) < Self.minGapS
    }

    private func fetching(_ key: String, _ body: () async -> Void) async {
        asking.insert(key)
        defer { asking.remove(key) }
        await body()
    }

    func loadCampus() async {
        guard campus == nil || campusZh != Lang.zh, let token else { return }
        do {
            let copy = try await CampusStore.shared.load(self, token: token) { [weak self] copy in
                guard let self, let c = copy.buses else { return }
                campus = c
                campusZh = Lang.zh
            }
            guard let c = copy.buses else { return }
            campus = c
            campusZh = Lang.zh
        } catch {
            if campus == nil { gaveUp(error) }
            _ = refused(error, token)
        }
    }

    func openOnKeptPins() {
        sync()
        if token != nil, pinsState == .loading, let kept = SettingsModel.shared.profile { apply(kept.json) }
    }

    func loadProfile() async {
        openOnKeptPins()
        guard let token else { return }
        let (s, before) = (AppModel.shared.session, pinEdits)
        do {
            let p = try await Api(token: token).profile()
            guard current(s) else { return }
            let pinsMoved = before != pinEdits || !pinSaves.isEmpty
            if pinsMoved, pinsState != .ready { return }
            apply(p, pins: !pinsMoved)
        } catch {
            guard current(s) else { return }
            if pinsState != .ready {
                gaveUp(error)
                pinsState = .failed
            }
        }
    }

    private func apply(_ p: [String: Any], pins: Bool = true) {
        if pins {
            setPins((p["pinnedStops"] as? [String]) ?? [])
            pinsState = .ready
        }
        if let limits = p["limits"] as? [String: Any], let n = limits["pinnedStops"] as? Int { pinLimit = n }
        let pub = (p["publicBuses"] as? Bool) ?? false
        if pub != publicBuses { asked = [:] }
        publicBuses = pub
    }

    func togglePin(_ code: String) {
        guard let token else { return }
        let on = !pins.contains(code)
        if on, pins.count >= pinLimit {
            say(L("You can pin up to %@ stops", "\(pinLimit)"))
            return
        }
        let before = pins
        setPins(BusPins.set(pins, code, on: on, max: pinLimit))
        let s = AppModel.shared.session
        pinEdits += 1
        let mine = pinEdits
        pinSaves.insert(mine)
        Task {
            do {
                let fallback = pinLimit
                let saved = try await Api(token: token).changeProfile { p in
                    let saved = (p["pinnedStops"] as? [String]) ?? []
                    let limit = ((p["limits"] as? [String: Any])?["pinnedStops"] as? Int) ?? fallback
                    p["pinnedStops"] = BusPins.set(saved, code, on: on, max: limit)
                }
                guard current(s) else { return }
                let alone = pinEdits == mine && pinSaves == [mine]
                pinSaved(mine)
                apply(saved, pins: alone)
                if !alone, pinSaves.isEmpty { await loadProfile() }
            } catch {
                guard current(s) else { return }
                pinSaved(mine)
                if refused(error, token) { return }
                setPins(BusPins.untoggled(pins, code, before: before))
                say(L("Couldn't save. Try again."))
                if pinsState != .ready { await loadProfile() }
            }
        }
    }

    private func pinSaved(_ edit: Int) {
        pinSaves.remove(edit)
        pinEdits += 1
    }

    private func setPins(_ new: [String]) {
        let old = shownPins
        pins = new
        pinSelected = BusPinned.selection(old: old, new: shownPins, selected: pinSelected)
    }

    func refreshBoard(_ code: String, force: Bool = false) async {
        if !force && fresh(code) { return }
        guard let token else { return }
        asked[code] = clock()
        let s = AppModel.shared.session
        let publicBuses = publicBuses
        await fetching(code) {
            let answer = await Task { try await Api(token: token).board(stop: code, publicBuses: publicBuses) }.result
            guard current(s) else { return }
            switch answer {
            case .success(let b):
                answeredAt[code] = Date()
                boards[code] = b
                failed.remove(code)
                if code == stopBeside { fillPinned(code, from: b) }
            case .failure(let error):
                if refused(error, token) { return }
                failed.insert(code)
            }
        }
    }

    func pageBoard(_ code: String) -> String {
        if across.contains(code), let o = boards[code]?.opposite { return o }
        return code
    }

    func refreshPage(_ code: String, force: Bool = false) async {
        await refreshBoard(pageBoard(code), force: force)
    }

    var shownPins: [String] { BusPins.shown(pins, max: pinLimit) }

    var pinFocus: String? { BusPinned.focus(shownPins, selected: pinSelected) }

    var timesShown: Bool {
        switch section {
        case .nearby: NearbyTabModel.shared.stops != nil
        case .pinned: pinsState == .ready && (pinFocus.map { pinned[$0] != nil } ?? true)
        case .services: campus != nil && !lineCounts.isEmpty
        }
    }

    func refreshPinned(force: Bool = false) async {
        guard let token else { return }
        let now = clock()
        let beside = stopBeside.flatMap { pinned[$0] == nil ? nil : $0 }
        let guessesDue = beside.map { now.timeIntervalSince(guessesAsked[$0] ?? .distantPast) >= Self.guessGapS } ?? false
        let window = BusPinned.window(shownPins, selected: pinSelected).filter { $0 != beside || guessesDue }
        let codes = BusPinned.toFetch(window, now: now, gap: Self.minGapS, force: force) { $0 == beside ? nil : asked["pin:" + $0] }
        guard !codes.isEmpty else { return }
        for c in codes {
            guessesAsked[c] = now
            asked["pin:" + c] = now
            asking.insert("pin:" + c)
        }
        defer { for c in codes { asking.remove("pin:" + c) } }
        let s = AppModel.shared.session
        let answer = await Task {
            let (loc, _) = await Locator.shared.now()
            return try await Api(token: token).pinnedStops(
                codes, lat: loc?.coordinate.latitude, lon: loc?.coordinate.longitude, acc: loc?.acc)
        }.result
        guard current(s) else { return }
        let stops = try? answer.get()
        var failure: Error?
        if case .failure(let e) = answer { failure = e }
        if let failure, refused(failure, token) { return }
        let cancelled = failure.map(BusAsk.cancelled) ?? false
        let result = BusPinnedResult.of(asked: codes, returned: stops?.map(\.stop.code), cancelled: cancelled)
        let at = Date()
        let got = ServerClock.now
        for stop in stops ?? [] {
            guard let code = codes.first(where: { $0.uppercased() == stop.stop.code.uppercased() }) else { continue }
            pinned[code] = stop
            pinnedGot[code] = got
            pinnedOwn[code] = (stop, got)
            answeredAt["pin:" + code] = at
        }
        if let focus = pinFocus, (result.failed + result.missing).contains(focus) { Timings.drop(.tab(.buses)) }
        for code in result.askAgain { asked["pin:" + code] = nil }
        for code in result.missing {
            pinned[code] = nil
            pinnedGot[code] = nil
            pinnedOwn[code] = nil
        }
        pinnedFailed.subtract(result.answered + result.missing)
        pinnedFailed.formUnion(result.failed)
        pinnedMissing.subtract(result.answered)
        pinnedMissing.formUnion(result.missing)
    }

    private func fillPinned(_ code: String, from board: Board) {
        guard let own = pinnedOwn[code] else { return }
        var stop = own.stop
        let now = ServerClock.now
        stop.board = BusPinned.filled(own.stop.board, from: board.rows, since: Int(now.timeIntervalSince(own.got)))
        stop.available = board.available
        pinned[code] = stop
        pinnedGot[code] = now
        asked["pin:" + code] = asked[code]
        answeredAt["pin:" + code] = answeredAt[code]
    }

    func pinnedStop(_ code: String, now: Date) -> NearbyStop? {
        pinned[code]?.aged(got: pinnedGot[code], now: now)
    }

    func pinName(_ code: String) -> String {
        pinned[code]?.stop.name ?? campus?.stop(code)?.name ?? code
    }

    static let noTokenRetryS: TimeInterval = 5

    func refreshLines() async {
        guard let token else {
            linesAskedAt = Date().addingTimeInterval(Self.noTokenRetryS - BusLines.pollS)
            return
        }
        linesAskedAt = Date()
        let s = AppModel.shared.session
        linesAsking += 1
        let answer = await Task.detached { try await Api(token: token).lineCounts() }.result
        linesAsking -= 1
        guard current(s) else { return }
        switch answer {
        case .success(let (counts, asOf)):
            outs = outs.listed(counts, asOf: asOf ?? ServerClock.now)
            if section == .services, lineCounts.isEmpty { Timings.drop(.tab(.buses)) }
        case .failure(let error):
            if section == .services { gaveUp(error) }
            if refused(error, token) { return }
            outs = outs.listed([:], asOf: .distantPast)
        }
    }

    func noLinesToWaitFor() {
        if linesAsking == 0, section == .services, lineCounts.isEmpty { Timings.drop(.tab(.buses)) }
    }

    func setAcross(_ code: String, _ on: Bool) {
        if on { across.insert(code) } else { across.remove(code) }
        guard let o = boards[code]?.opposite else { return }
        Task { await refreshBoard(on ? o : code) }
    }

    func refreshLine(_ svc: String, from: String?, force: Bool = false) async {
        let key = Self.lineKey(svc, from)
        if !force && fresh("line:" + key) { return }
        guard let token else { return }
        asked["line:" + key] = clock()
        let s = AppModel.shared.session
        await fetching("line:" + key) {
            let answer = await Task { () -> Result<Line, Error> in
                let api = Api(token: token)
                do { return .success(try await api.line(svc: svc, stop: from)) } catch {
                    guard from != nil, (error as? ApiError)?.status == 400 else { return .failure(error) }
                    do { return .success(try await api.line(svc: svc)) } catch { return .failure(error) }
                }
            }.value
            guard current(s) else { return }
            switch answer {
            case .success(let l):
                got(key, l)
            case .failure(let error):
                if refused(error, token) { return }
                if BusAsk.cancelled(error) {
                    asked["line:" + key] = nil
                    return
                }
                lineFailed[key] = LineFailure(error)
            }
        }
    }

    private func got(_ key: String, _ l: Line) {
        lines[key] = l
        answeredAt["line:" + key] = Date()
        lineFailed[key] = nil
        outs = outs.paged(l.svc, l.out, at: l.got ?? ServerClock.now)
    }

    private func nextUpdate(_ key: String) -> Date? {
        guard let at = key.hasPrefix("pin:") ? nextPinsAt : nextTimedAt, at > Date() else { return nil }
        let last = asked[key] ?? .distantPast
        return at.timeIntervalSince(last) < Self.minGapS ? at.addingTimeInterval(BusTimes.refreshS) : at
    }

    private func pulled(_ key: String, _ fetch: () async -> Void) async -> PullOutcome {
        let start = Date()
        if asking.contains(key) {
            while asking.contains(key), !Task.isCancelled { try? await Task.sleep(for: .milliseconds(100)) }
        } else if Pull.shouldFetch(lastOK: answeredAt[key], now: start) {
            await fetch()
        } else {
            return .upToDate(nextInS: Pull.inS(nextUpdate(key), now: Date()))
        }
        return (answeredAt[key] ?? .distantPast) >= start ? .updated : .failed
    }

    func livery(_ code: String?) -> UInt32? {
        let rows = code.map { boards[pageBoard($0)]?.rows } ?? pinFocus.flatMap { pinned[$0]?.board.filter(\.running) }
        guard let row = rows.flatMap({ $0.first(where: \.running) ?? $0.first }) else { return nil }
        return (row.color ?? color(row.svc)).flatMap(hexRGB)
    }

    func pullPage(_ code: String) async -> PullOutcome {
        await pulled(pageBoard(code)) { await refreshPage(code, force: true) }
    }

    func pullPins() async -> PullOutcome {
        await loadCampus()
        await loadProfile()
        if pinsState == .failed { return .failed }
        guard let code = pinFocus else { return .upToDate(nextInS: nil) }
        if code == stopBeside, pinned[code] != nil { return await pulled(code) { await refreshPage(code, force: true) } }
        return await pulled("pin:" + code) { await refreshPinned(force: true) }
    }

    func pullLine(_ svc: String, from: String?) async -> PullOutcome {
        await pulled("line:" + Self.lineKey(svc, from)) { await refreshLine(svc, from: from, force: true) }
    }

    func say(_ text: String) {
        note = text
        noteTask?.cancel()
        noteTask = Task {
            try? await Task.sleep(for: .seconds(2.2))
            if !Task.isCancelled { note = nil }
        }
    }

    func stopName(_ code: String) -> String {
        boards[code]?.name ?? campus?.stop(code)?.fullName ?? code
    }

    func color(_ svc: String) -> String? { campus?.color(svc) }
}
