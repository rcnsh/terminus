import SwiftUI
import WidgetKit

enum SettingsPage: Hashable {
    case trips, timetable, favourites, notifications, language, appearance, devices, pair, account, feedback, about, sources, licences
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
        case .pair: L("Pair with a code")
        case .account: L("Your data")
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

    var path: [SettingsPage] = [] {
        didSet { if path.contains(.timetable) { importer.seen() } else { importer.leave() } }
    }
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
    private(set) var message: String?
    private(set) var messageID = 0
    private(set) var messageS: Double? = 4
    private var kind = Kind.other
    private enum Kind { case other, progress, failure }
    private(set) var undo: (() -> Void)?
    private(set) var busy = false

    var sharedLink: String?

    var pairCode: String?

    enum Leaving: Equatable {
        case unpair
        case delete(others: Bool)
    }
    var leaving: Leaving?

    let nearestStop = NearestStop()

    private var app: AppModel { AppModel.shared }

    @ObservationIgnored private lazy var saver: ProfileSaver = {
        let s = ProfileSaver { AppModel.shared.token }
        s.held = { [weak self] in self?.importer.isSaving ?? false }
        s.tell = { [weak self] in self?.heard($0) }
        return s
    }()

    @ObservationIgnored private(set) lazy var importer = Importer(host: self, saver: saver)

    private func heard(_ event: ProfileSaver.Event) {
        let free = message == nil || kind == .progress || (kind == .failure && !saver.hasLost)
        switch event {
        case .slow: if free { put(L("Saving…"), for: nil, .progress) }
        case .saved(let saved, let before): followSaved(saved, was: before)
        case .settled: if free { dismissMessage() }
        case .failed(let error):
            let text = L("Not saved. %@", failureMessage(error))
            put(text, for: 4, .failure)
            if placing { app.say(text) }
        case .turnedAway(let why):
            say(why.said)
            if placing { app.say(why.said) }
        case .rejected(let token):
            guard token == app.token else { return }
            reset()
            app.rejected(token)
        }
    }

    private func followSaved(_ saved: ProfileDoc, was before: ProfileDoc?) {
        if !placing, saved.unplaced != before?.unplaced { Task { await app.timetableChanged() } }
        let local = Prefs.shared.lang
        if [saved.lang, profile?.lang].contains(local) {
            Shared.defaults.set(saved.lang, forKey: Self.langNoted)
        } else if saved.lang != Shared.defaults.string(forKey: Self.langNoted) {
            return adoptLang(saved.lang)
        }
        guard saved.lang != before?.lang else { return }
        Task { await app.reload() }
    }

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
        async let devices: Void = loadDevices()
        _ = await (me, profile, campus, devices)
    }

    private func loadMe() async {
        guard let token = app.token else { return }
        meAsked += 1
        let mine = meAsked
        let revision = app.deviceRevision
        do {
            let m = try await RestoreTicket.checkAccount(token)
            guard token == app.token, mine > meShown, revision == app.deviceRevision else { return }
            (me, meShown) = (m, mine)
            app.devices = m.devices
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

    func loadDevices() async {
        guard let token = app.token else { return }
        let session = app.session
        let revision = app.deviceRevision
        do {
            let d = try await Api(token: token).devices()
            guard app.session == session, revision == app.deviceRevision else { return }
            devices = d
            app.devices = settingsCounted(d)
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
        importer.reset()
        sharedLink = nil
        choosing = nil
        pairCode = nil
        leaving = nil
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
        edit { $0.setFirstHomeStop(code) }
    }

    func pickNearest() async {
        guard let campus else { return }
        await nearestStop.find(in: campus) { near in
            edit { $0.setFirstHomeStop(near.code) }
            return true
        }
    }

    func leftPage() { saver.sendNow() }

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

    func place(_ u: Unplaced, to: String) { edit { $0.resolve(u, to: to) } }

    var choosing: Unplaced?
    private var placingIn: Int?
    var placing: Bool { placingIn == app.session }

    func chooseStop(_ lesson: Lesson) async {
        guard let token = app.token, !placing else { return }
        func pending() -> Unplaced? { profile?.unplaced.first { $0.lesson == lesson } }
        if pending() == nil { await loadProfile(quietly: true) }
        guard token == app.token else { return }
        guard let row = pending() else {
            guard profile != nil else { return app.say(L("Couldn't reach terminus. Check your connection and try again.")) }
            app.say(ProfileDoc.Refusals.classChanged.said)
            return await app.timetableChanged()
        }
        Task { await loadCampus() }
        choosing = row
    }

    func placeChosen(_ row: Unplaced, to: String) async {
        guard !placing else { return }
        let session = app.session
        placingIn = session
        defer { if placingIn == session { placingIn = nil } }
        place(row, to: to)
        await saver.flush()
        if session == app.session, profile?.unplaced.contains(row) == false { await app.timetableChanged() }
    }

    func skip(_ u: Unplaced) { edit { $0.resolve(u, to: nil) } }

    func removePlace(_ key: String) {
        guard let r = saver.removePlace(key) else { return }
        say(L("%@ removed from favourites", r.label)) { [weak self] in
            self?.edit { $0.restorePlace(r) }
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
                await loadDevices()
            } catch {
                failed(error, token)
            }
        }
    }

    func askToLeave(deleting: Bool) {
        guard let token = app.token, !busy else { return }
        busy = true
        let session = app.session
        Task {
            defer { if app.session == session { busy = false } }
            do {
                let account = try await RestoreTicket.checkAccount(token)
                guard app.session == session else { return }
                app.devices = account.devices
            } catch let e as ApiError where deleting && e.updateRequired {
                guard app.session == session else { return }
            } catch {
                return failed(error, token)
            }
            if deleting {
                leaving = .delete(others: app.devices != 1)
            } else if app.sharesTimetable {
                leaving = .unpair
            } else {
                onlyDevice()
            }
        }
    }

    private func onlyDevice() {
        say(onIPad ? L("Only this iPad has your timetable now.") : L("Only this phone has your timetable now."))
    }

    func unpair() { leave(deleting: false) }

    func deleteAccount() { leave(deleting: true) }

    private func leave(deleting: Bool) {
        guard let token = app.token, !busy else { return }
        busy = true
        let session = app.session
        Task {
            defer { if app.session == session { busy = false } }
            do {
                let api = Api(token: token)
                if deleting { try await api.deleteAccount() } else { try await api.logout() }
                guard app.session == session else { return }
                signedOut()
            } catch let e as ApiError where !deleting && e.status == 409 {
                guard app.session == session else { return }
                app.lastDevice()
                onlyDevice()
                await loadDevices()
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

    func sendFeedback(_ note: String, contact: String = "") async -> String? {
        guard let token = app.token else { return nil }
        do {
            try await Api(token: token).feedback(
                note: note.trimmingCharacters(in: .whitespacesAndNewlines),
                contact: contact.trimmingCharacters(in: .whitespacesAndNewlines))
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
        app.rejected(token)
        return true
    }
}

extension SettingsModel: ImportHost {
    var importSession: Int { app.session }

    func apiForImport() async -> Api? {
        guard let token = app.token else { return nil }
        let session = app.session
        await saver.flush()
        return app.session == session ? Api(token: token) : nil
    }

    func importLanded(_ applied: AppliedImport) {
        sharedLink = nil
        meShown = meAsked
        if me != nil {
            me?.needsReimport = applied.needsReimport
            me?.term = applied.term
        } else {
            Task { await loadMe() }
        }
        announce(importer.imported?.summary)
    }

    func importFailed(_ error: any Error, _ api: Api) -> String? {
        if let token = api.token, rejected(error, token) { return nil }
        let text = failureMessage(error)
        if app.tab != .settings { app.say(text) } else if !path.contains(.timetable) { say(text) }
        return text
    }

    func readAfterImport() { Task { await loadProfile(quietly: true) } }
}
