import SwiftUI
import WidgetKit

enum SettingsPage: Hashable {
    case trips, timetable, favourites, notifications, language, appearance, devices, account, feedback, about, sources, licences
    case licence(Licence)

    var title: String {
        switch self {
        case .trips: L("Your trips")
        case .timetable: L("Timetable")
        case .favourites: L("Favourites")
        case .notifications: L("Notifications")
        case .language: L("Language and time")
        case .appearance: L("Appearance")
        case .devices: L("Devices")
        case .account: L("Account")
        case .feedback: L("Send feedback")
        case .about: L("About")
        case .sources: L("Data sources")
        case .licences: L("Licences")
        case .licence(let entry): entry.name
        }
    }
}

@MainActor @Observable
final class SettingsModel {
    static let shared = SettingsModel()

    var path: [SettingsPage] = []
    var split = false

    static let firstPage = SettingsPage.trips

    var shown: SettingsPage { path.first ?? Self.firstPage }

    var chosen: SettingsPage? { split ? shown : nil }

    var pagesOver: Binding<[SettingsPage]> {
        Binding(get: { Array(self.path.dropFirst()) }, set: { self.path = [self.shown] + $0 })
    }

    func open(_ page: SettingsPage) {
        if split { path = [page] } else { path.append(page) }
    }

    var profile: ProfileDoc? { saver.doc }
    private(set) var me: Me?
    @ObservationIgnored private var meAsked = 0
    @ObservationIgnored private var meShown = 0
    private(set) var campus: Campus?
    @ObservationIgnored private var campusZh: Bool?
    private(set) var devices: [Device]?
    private(set) var choices: [TripChoice] = []
    private(set) var history = 0
    @ObservationIgnored private var choicesAsked = 0
    @ObservationIgnored private var choicesShown = 0
    private(set) var message: String?
    private(set) var messageID = 0
    private(set) var messageS: Double? = 4
    private var kind = Kind.other
    private enum Kind { case other, progress, failure }
    private(set) var undo: (() -> Void)?
    private(set) var busy = false

    private(set) var importing = false
    private(set) var imported: ImportResult?
    private(set) var unplaced: [Unplaced] = []
    var sharedLink: String?

    var pairCode: String?

    let nearestStop = NearestStop()

    private var app: AppModel { AppModel.shared }

    @ObservationIgnored private lazy var saver: ProfileSaver = {
        let s = ProfileSaver()
        s.held = { [weak self] in self?.importing ?? false }
        s.say = { [weak self] in self?.say($0) }
        s.progress = { [weak self] in self?.show($0) }
        s.onRejected = { [weak self] token in
            guard let self, token == self.app.token else { return }
            self.reset()
            self.app.rejected(token, reason: signedOutHere)
        }
        s.onSaved = { [weak self] saved, before in
            guard let self else { return }
            let local = Prefs.shared.lang
            if [saved.lang, self.profile?.lang].contains(local) {
                Shared.defaults.set(saved.lang, forKey: Self.langNoted)
            } else if saved.lang != Shared.defaults.string(forKey: Self.langNoted) {
                return self.adoptLang(saved.lang)
            }
            guard saved.lang != before?.lang else { return }
            Task { await self.app.reload() }
        }
        return s
    }()

    @ObservationIgnored private var profileAskedAt: Date?
    static let profileKeptS: TimeInterval = 3600

    static func profileDue(askedAt: Date?, now: Date) -> Bool {
        guard let askedAt else { return true }
        return !(0..<profileKeptS).contains(now.timeIntervalSince(askedAt))
    }

    func prepare() async {
        guard !app.needsSetup, Self.profileDue(askedAt: profileAskedAt, now: Date()) else { return }
        async let campus: Void = CampusStore.shared.readKept()
        await loadProfile(quietly: true)
        await campus
        BusesModel.shared.openOnKeptPins()
    }

    func cameBack() async {
        if app.tab == .settings { await refresh() }
    }

    func refresh() async {
        guard app.token != nil else { return }
        async let me: Void = loadMe()
        async let profile: Void = loadProfile()
        async let campus: Void = loadCampus()
        async let choices: Void = loadChoices()
        async let devices: Void = loadDevices()
        _ = await (me, profile, campus, choices, devices)
    }

    private func loadMe() async {
        guard let token = app.token else { return }
        meAsked += 1
        let mine = meAsked
        do {
            let m = try await Api(token: token).me()
            guard token == app.token else { return }
            if mine > meShown { (me, meShown) = (m, mine) }
            app.email = m.email
            app.anonymous = m.anonymous == true || m.email == nil
        } catch {
            _ = rejected(error, token)
        }
    }

    private func loadProfile(quietly: Bool = false) async {
        guard let token = app.token else { return }
        profileAskedAt = Date()
        let revision = saver.revision
        do {
            let (data, tag) = try await Api(token: token).profileData()
            guard token == app.token else { return }
            guard let p = ProfileDoc(data: data) else { return Timings.drop(.tab(.settings)) }
            if saver.loaded(p, tag: tag, askedAt: revision) { followAccount(p) }
        } catch {
            if token == app.token { profileAskedAt = nil }
            if rejected(error, token) { return }
            if profile == nil, !quietly {
                Timings.drop(.tab(.settings))
                say(failureMessage(error))
            }
        }
    }

    func loadCampus() async {
        guard campus == nil || campusZh != Lang.zh else { return }
        do {
            let copy = try await CampusStore.shared.load(self, token: app.token) { [weak self] in
                if let c = $0.campus { self?.show(c) }
            }
            guard let c = copy.campus else { throw CampusCopy.unreadable }
            show(c)
        } catch is DecodingError {
            say(L("terminus sent something this version can't read."))
        } catch {
        }
    }

    private func show(_ c: Campus) { (campus, campusZh) = (c, Lang.zh) }

    func loadChoices() async {
        guard let token = app.token else { return }
        let session = app.session
        choicesAsked += 1
        let mine = choicesAsked
        do {
            let c = try await Api(token: token).choices()
            guard app.session == session, mine > choicesShown else { return }
            choicesShown = mine
            choices = c.choices
            history = c.history ?? 0
        } catch {
            _ = rejected(error, token)
        }
    }

    func loadDevices() async {
        guard let token = app.token else { return }
        let session = app.session
        do {
            let d = try await Api(token: token).devices()
            guard app.session == session else { return }
            devices = d
        } catch {
            failed(error, token)
        }
    }

    func reset() {
        saver.reset()
        if Shared.defaults.string(forKey: Self.langNoted) != nil { Shared.defaults.set("", forKey: Self.langNoted) }
        profileAskedAt = nil
        path = []
        me = nil
        devices = nil
        choices = []
        history = 0
        importing = false
        imported = nil
        sharedLink = nil
        unplaced = []
        pairCode = nil
        nearestStop.cancel()
        message = nil
        undo = nil
        busy = false
    }

    func edit(as kind: ProfileSaver.Change = .whole, _ change: @escaping (inout ProfileDoc) -> Void) { saver.edit(as: kind, change) }

    var residence: Campus.Residence? { campus.flatMap { profile?.residence(in: $0) } }

    func setResidence(_ r: Campus.Residence) {
        nearestStop.cancel()
        edit { $0.setResidence(r) }
    }

    func setFirstHomeStop(_ code: String) {
        nearestStop.cancel()
        edit { [campus] in $0.setFirstHomeStop(code, in: campus) }
    }

    func pickNearest() async {
        guard let campus else { return }
        await nearestStop.find(in: campus) { near in
            edit { $0.setFirstHomeStop(near.code, in: campus) }
            return true
        }
    }

    func leftPage() { saver.sendNow() }

    private func show(_ progress: ProfileSaver.Progress) {
        let free = message == nil || kind == .progress || (kind == .failure && !saver.hasLost)
        switch progress {
        case .slow: if free { put(L("Saving…"), for: nil, .progress) }
        case .saved:
            if free { dismissMessage() }
            Timings.answered(.profileSave)
        case .failed(let text): put(text, for: 4, .failure)
        }
    }

    func setLang(_ pref: String) {
        guard pref != Prefs.shared.lang else { return }
        edit { $0.lang = pref }
        Prefs.shared.lang = pref
    }

    private func adoptLang(_ lang: String) {
        Shared.defaults.set(lang, forKey: Self.langNoted)
        if lang != Prefs.shared.lang { Prefs.shared.lang = lang }
    }

    func setClock(_ pref: String) {
        Prefs.shared.clock = pref
        edit { $0.clock = pref }
        WidgetCenter.shared.reloadAllTimelines()
        Task { await app.load(restart: true) }
    }

    private static let langNoted = "settings.langAccount"

    private func followAccount(_ p: ProfileDoc) {
        if Prefs.shared.clock != p.clock { Prefs.shared.clock = p.clock }
        let noted = Shared.defaults.string(forKey: Self.langNoted)
        let local = Prefs.shared.lang
        #if DEBUG
            if DevLaunch.langPinned, p.lang != local {
                saver.edit(by: .app) { $0.lang = local }
                return
            }
        #endif
        if p.lang == noted ?? "auto", p.lang != local {
            saver.edit(by: .app) { $0.lang = local }
        } else if p.lang != noted {
            adoptLang(p.lang)
        }
    }

    func importTimetable(_ link: String) {
        let share = link.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !share.isEmpty, !importing, let token = app.token else { return }
        saver.sendNow()
        importing = true
        imported = nil
        let session = app.session
        Task {
            await saver.flush()
            do {
                let (r, tag) = try await Api(token: token).importTimetable(share)
                guard app.session == session else { return }
                importing = false
                imported = r
                unplaced = r.unplaced
                saver.adopt(ProfileDoc(r.profile), tag: tag)
                sharedLink = nil
                meShown = meAsked
                let known = me != nil
                if let m = me {
                    me = Me(
                        email: m.email, anonymous: m.anonymous, onboarding: m.onboarding, needsReimport: r.needsReimport ?? m.needsReimport,
                        term: r.term)
                }
                if r.needsReimport == nil || !known { Task { await loadMe() } }
                announce(r.summary)
            } catch {
                guard app.session == session else { return }
                importing = false
                if rejected(error, token) { return }
                saver.resume()
                say(failureMessage(error))
            }
        }
    }

    func place(_ u: Unplaced, to: String) {
        let room = u.venue.split(separator: "-", maxSplits: 1).first.map(String.init) ?? u.venue
        edit {
            $0.addManual(
                ProfileTrip(
                    day: u.day, arriveByMin: u.arriveByMin, endMin: u.endMin, to: to, label: "\(u.module) @ \(room)", venue: u.venue))
        }
        skip(u)
    }

    func skip(_ u: Unplaced) { unplaced.removeAll { $0 == u } }

    func removePlace(_ key: String) {
        var removed: RemovedPlace?
        edit { removed = $0.removePlace(key: key) }
        guard let r = removed else { return }
        say(L("%@ removed from favourites", r.label)) { [weak self] in
            self?.edit { $0.restorePlace(r) }
        }
    }

    func undoChoice(_ c: TripChoice) {
        guard let token = app.token else { return }
        let session = app.session
        Task {
            do {
                try await Api(token: token).undoChoice(trip: c.trip, pref: c.pref)
                guard app.session == session else { return }
                choicesShown = choicesAsked
                choices.removeAll { $0 == c }
                await loadChoices()
            } catch {
                failed(error, token)
            }
        }
    }

    func clearHistory() {
        guard let token = app.token else { return }
        let session = app.session
        Task {
            do {
                try await Api(token: token).clearHistory()
                guard app.session == session else { return }
                choicesShown = choicesAsked
                history = 0
                say(L("Trip history cleared"))
                await loadChoices()
            } catch {
                failed(error, token)
            }
        }
    }

    func newPairCode() {
        guard let token = app.token, !busy else { return }
        busy = true
        let session = app.session
        Task {
            defer { if app.session == session { busy = false } }
            do {
                let code = try await Api(token: token).pairCode()
                guard app.session == session else { return }
                pairCode = code
            } catch {
                failed(error, token)
            }
        }
    }

    func closePairCode() {
        pairCode = nil
        Task { await loadDevices() }
    }

    func removeDevice(_ d: Device) {
        guard let token = app.token else { return }
        let session = app.session
        Task {
            do {
                try await Api(token: token).removeDevice(d.id)
                guard app.session == session else { return }
                if d.current == true {
                    signedOut()
                } else {
                    await loadDevices()
                }
            } catch {
                failed(error, token)
            }
        }
    }

    func signOut() {
        reset()
        app.signOut()
    }

    func deleteAccount() {
        guard let token = app.token, !busy else { return }
        busy = true
        let session = app.session
        Task {
            defer { if app.session == session { busy = false } }
            do {
                try await Api(token: token).deleteAccount()
                guard app.session == session else { return }
                signedOut()
            } catch {
                failed(error, token)
            }
        }
    }

    func export() async -> Data? {
        guard let token = app.token else { return nil }
        do {
            let data = try await Api(token: token).export()
            guard token == app.token else { return nil }
            let o = try JSONSerialization.jsonObject(with: data)
            return try JSONSerialization.data(withJSONObject: o, options: [.prettyPrinted, .sortedKeys])
        } catch {
            failed(error, token)
            return nil
        }
    }

    func sendFeedback(_ note: String) async -> String? {
        guard let token = app.token else { return nil }
        do {
            try await Api(token: token).feedback(note: note.trimmingCharacters(in: .whitespacesAndNewlines))
            return nil
        } catch {
            if rejected(error, token) { return nil }
            return failureMessage(error, otherwise: L("Couldn't send. Try again."))
        }
    }

    func say(_ text: String, undo: (() -> Void)? = nil) {
        put(text, for: undo == nil ? 4 : 6)
        self.undo = undo
    }

    private func put(_ text: String, for seconds: Double?, _ kind: Kind = .other) {
        if kind != .failure { saver.forgetLost() }
        message = text
        messageS = seconds
        messageID += 1
        self.kind = kind
        undo = nil
        announce(text)
    }

    func dismissMessage() {
        saver.forgetLost()
        message = nil
        undo = nil
    }

    func undoLast() {
        let u = undo
        dismissMessage()
        u?()
    }

    private func signedOut() {
        reset()
        app.clearLocal()
    }

    private func failed(_ error: Error, _ token: String) {
        guard token == app.token, !rejected(error, token) else { return }
        say(failureMessage(error))
    }

    private func rejected(_ error: Error, _ token: String) -> Bool {
        guard let e = error as? ApiError, e.status == 401 else { return false }
        guard token == app.token else { return true }
        reset()
        app.rejected(token, reason: signedOutHere)
        return true
    }
}
