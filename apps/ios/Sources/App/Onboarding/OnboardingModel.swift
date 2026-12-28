import CoreLocation
import Foundation
import Observation
import UIKit
import UserNotifications

@MainActor @Observable
final class OnboardingModel {
    static let steps = 3

    var offCampus: Bool?
    var hasAnswers: Bool { !homeStops.isEmpty || !classes.isEmpty || share != nil || linkPending || !doc.places.isEmpty }
    var canGoBack: Bool { step > 0 || AppModel.shared.anonymousSetup }

    var step = 0

    convenience init(at step: Int) {
        self.init()
        self.step = min(max(step, 0), Self.steps - 1)
    }

    init() {}
    private(set) var forward = true
    private(set) var moved = false
    @ObservationIgnored private(set) var taps = StepTaps()

    var profile: ProfileDoc? { saver.doc }
    private var doc: ProfileDoc { profile ?? ProfileDoc([:]) }
    private(set) var campus: Campus?
    @ObservationIgnored private var campusZh: Bool?
    var message: String?
    private(set) var importing = false
    private(set) var importError: String?
    private(set) var imported: ImportResult?
    private(set) var unplaced: [Unplaced] = []
    var link = ""
    @ObservationIgnored private let nearestStop = NearestStop()
    var locating: String? { nearestStop.text }
    private(set) var alertsOn = Shared.defaults.bool(forKey: OnboardingModel.alertsKey)
    private(set) var notificationsRefused = false

    nonisolated static let alertsKey = "leaveAlerts"

    @ObservationIgnored private var account = AppModel.shared.token
    private var stillIn: Bool { account != nil && account == AppModel.shared.token }
    private var api: Api { Api(token: account) }

    struct AccountFailure: Equatable {
        let text: String
        let outdated: Bool
    }

    private(set) var accountFailure: AccountFailure?
    enum Leave { case skip, last }
    private(set) var leaving: Leave?
    var finishing: Bool { leaving != nil }
    private(set) var slowToLeave: Leave?
    @ObservationIgnored var leaveShows: Duration = .milliseconds(150)
    private(set) var stillMakingAccount = false
    @ObservationIgnored var slowAccount: Duration = .seconds(3)
    @ObservationIgnored private var makingAccount: Task<Bool, Never>?

    static func start() -> OnboardingModel {
        let model = OnboardingModel()
        if let profile = SetupFiles.profile { model.saver.open(on: profile) }
        if let c = CampusStore.shared.inMemory?.campus { model.show(c) }
        model.syncLang()
        model.beginAccount()
        if model.campus == nil { Task { await model.loadCampus() } }
        Task { await model.refreshAlerts() }
        return model
    }

    @discardableResult
    func haveAccount() async -> Bool {
        if account != nil, !stillIn { return false }
        if stillIn, !saver.awaitsAccount { return true }
        if let makingAccount { return await makingAccount.value }
        return await beginAccount().value
    }

    @discardableResult private func beginAccount() -> Task<Bool, Never> {
        let making = Task {
            defer { makingAccount = nil }
            return await makeAccount()
        }
        makingAccount = making
        return making
    }

    func resume() {
        moved = false
        syncLang()
        saver.resume()
        Task { await loadCampus() }
    }

    func prepareSignIn() async -> Bool {
        if let makingAccount { _ = await makingAccount.value }
        if account == nil { return AppModel.shared.starting === self }
        if saver.awaitsAccount { _ = await haveAccount() }
        guard stillIn else { return false }
        syncLang()
        saver.resume()
        await saver.flush()
        return stillIn && !saver.saving
    }

    private func waitForAccount() async -> Bool {
        let slow = Task {
            try? await Task.sleep(for: slowAccount)
            if !Task.isCancelled { stillMakingAccount = true }
        }
        defer {
            slow.cancel()
            stillMakingAccount = false
        }
        return await haveAccount()
    }

    private func makeAccount() async -> Bool {
        accountFailure = nil
        do {
            var (profile, version): (Data?, String?)
            if account == nil {
                guard AppModel.shared.starting === self else { return false }
                let made = try await Api(token: nil).anon(name: deviceName())
                guard AppModel.shared.starting === self else {
                    let app = AppModel.shared
                    if WelcomeModel.shared.pairedIn == app.visit, let token = app.token {
                        app.discardSetup(made.token, pairedWith: token)
                    } else {
                        app.giveUp(made.token)
                    }
                    return false
                }
                guard AppModel.shared.signedIn(token: made.token, anonymous: true, needsSetup: true, bySetup: true) else {
                    AppModel.shared.giveUp(made.token)
                    Timings.drop(.accountReady)
                    accountFailure = AccountFailure(text: AppModel.notKept, outdated: false)
                    return false
                }
                account = made.token
                Timings.answered(.accountReady)
                (profile, version) = (made.profile, made.version)
            }
            if profile == nil { (profile, version) = try await api.profileData() }
            guard stillIn else { return false }
            guard let saved = profile.flatMap(ProfileDoc.init(data:)) else { throw URLError(.cannotParseResponse) }
            saver.adopt(saved, tag: version)
            Task { await checkCampus() }
            return true
        } catch {
            guard account == nil || stillIn else { return false }
            Timings.drop(.accountReady)
            let outdated = (error as? ApiError)?.updateRequired == true
            accountFailure = AccountFailure(
                text: outdated ? failureMessage(error) : L("Couldn't create your account. %@", failureMessage(error)), outdated: outdated)
            return false
        }
    }

    @ObservationIgnored private lazy var saver: ProfileSaver = {
        let s = ProfileSaver()
        s.keepsFailedEdits = { [weak self] in AppModel.shared.setupPaused && AppModel.shared.starting === self }
        s.token = { [weak self] in self?.stillIn == true ? self?.account : nil }
        s.say = { [weak self] in self?.message = $0 }
        s.onSaved = { [weak self] _, _ in
            self?.message = nil
            self?.importError = nil
        }
        s.onRejected = { AppModel.shared.rejected($0, reason: signedOutHere) }
        return s
    }()

    func load() async {
        message = nil
        guard stillIn, let token = account else { return }
        let (session, revision) = (AppModel.shared.session, saver.revision)
        do {
            let (data, tag) = try await Api(token: token).profileData()
            guard AppModel.shared.session == session else { return }
            guard let loaded = ProfileDoc(data: data) else { throw URLError(.cannotParseResponse) }
            saver.loaded(loaded, tag: tag, askedAt: revision)
            if link.isEmpty { link = share ?? "" }
            syncLang()
        } catch let e as ApiError where e.status == 401 {
            AppModel.shared.rejected(token, reason: signedOutHere)
            return
        } catch {
            Timings.drop(.getStarted, .setupQuestion)
            message = failureMessage(error)
            return
        }
        await loadCampus()
        await refreshAlerts()
    }

    func loadCampus() async {
        if campus == nil || campusZh != Lang.zh { await checkCampus() }
    }

    private func checkCampus() async {
        do {
            let copy = try await CampusStore.shared.load(self, token: AppModel.shared.token) { [weak self] in
                if let c = $0.campus { self?.show(c) }
            }
            guard let c = copy.campus else { throw CampusCopy.unreadable }
            show(c)
        } catch is CancellationError {
        } catch {
            guard campus == nil else { return }
            Timings.drop(.getStarted)
            message = failureMessage(error)
        }
    }

    private func show(_ c: Campus) { (campus, campusZh) = (c, Lang.zh) }

    private func syncLang() {
        let pref = Lang.pref
        guard pref != "auto", doc.lang != pref, doc.lang == "auto" || AppModel.shared.anonymousSetup else { return }
        edit(by: .app) { $0.lang = pref }
    }

    func next() {
        guard !finishing, step + 1 < Self.steps else { return }
        WelcomeModel.shared.pairError = nil
        saver.sendNow()
        forward = true
        moved = true
        taps.stepChanged()
        step += 1
        Timings.drop(.getStarted, .setupQuestion)
        Timings.begin(.setupStep(step))
    }

    func back() {
        guard !finishing, !importing, canGoBack else { return }
        WelcomeModel.shared.pairError = nil
        saver.sendNow()
        if step == 0 {
            Timings.drop(.getStarted, .setupQuestion)
            AppModel.shared.pauseSetup(self)
            return
        }
        forward = false
        moved = true
        taps.stepChanged()
        step -= 1
    }

    func finish(by leave: Leave = .last) {
        guard !finishing else { return }
        WelcomeModel.shared.pairError = nil
        leaving = leave
        Timings.drop(.getStarted, .setupQuestion)
        Timings.begin(.setupCard, cards: .notYet)
        let late = Task {
            guard (try? await Task.sleep(for: leaveShows)) != nil, !Task.isCancelled, leaving == leave else { return }
            slowToLeave = leave
        }
        Task {
            defer {
                late.cancel()
                (leaving, slowToLeave) = (nil, nil)
            }
            guard await waitForAccount(), stillIn else { return Timings.drop(.setupCard) }
            late.cancel()
            let app = AppModel.shared
            saver.say = { app.say($0) }
            let onlySeen = !saver.saving
            markSeen()
            let saves = Task { await saver.flush() }
            guard onlySeen else {
                app.setupDone(
                    saves: Task {
                        await saves.value
                        Timings.counts(.askedSince(Date()), for: .setupCard)
                    })
                return await app.load()
            }
            Timings.counts(.askedSince(Date()), for: .setupCard)
            app.setupDone(saves: nil)
            await app.load()
            await saves.value
        }
    }

    private func markSeen() {
        guard !(doc.json["seen"] as? [String] ?? []).contains("onboarding") else { return }
        edit(by: .app) {
            var seen = $0.json["seen"] as? [String] ?? []
            if !seen.contains("onboarding") { seen.append("onboarding") }
            $0.json["seen"] = seen
        }
    }

    var homeStops: [String] { doc.homeStops }
    var homeWalkMin: Int { doc.homeWalkMin }
    var share: String? { doc.share }
    var walkRange: ClosedRange<Int> { doc.limits.homeWalkMin }

    var residence: Campus.Residence? { campus.flatMap { doc.residence(in: $0) } }

    func setResidence(_ r: Campus.Residence) {
        nearestStop.cancel()
        edit { $0.setResidence(r) }
    }

    func setHomeStops(_ stops: [String]) {
        nearestStop.cancel()
        edit { $0.setHomeStops(stops) }
    }

    func setFirstHomeStop(_ code: String) {
        nearestStop.cancel()
        edit { [campus] in $0.setFirstHomeStop(code, in: campus) }
    }

    func setHomeWalk(_ min: Int) { edit { $0.homeWalkMin = min } }

    func pickNearest() async {
        guard let campus else { return }
        await nearestStop.find(in: campus) { near in edit { $0.setFirstHomeStop(near.code, in: campus) } }
    }

    nonisolated static func nearest(_ stops: [Campus.Stop], to c: CLLocationCoordinate2D) -> Campus.Stop? {
        stops.filter { $0.lat != nil && $0.lon != nil }.min { a, b in
            func d(_ s: Campus.Stop) -> Double {
                let dLat = s.lat! - c.latitude
                let dLon = (s.lon! - c.longitude) * cos(c.latitude * .pi / 180)
                return dLat * dLat + dLon * dLon
            }
            return d(a) < d(b)
        }
    }

    @discardableResult
    func edit(by editor: ProfileSaver.Editor = .user, _ change: @escaping (inout ProfileDoc) -> Void) -> Bool {
        guard editor == .app || (!importing && !finishing) else { return false }
        saver.edit(by: editor, change)
        return true
    }

    var classes: [ClassEntry] { doc.classes }

    var importedClasses: Int { doc.trips.count }

    var linkPending: Bool {
        let l = link.trimmingCharacters(in: .whitespacesAndNewlines)
        return !l.isEmpty && l != share
    }

    @discardableResult
    func importTimetable() async -> Bool {
        let share = link.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !share.isEmpty, !importing, !finishing else { return false }
        importing = true
        imported = nil
        message = nil
        importError = nil
        defer { importing = false }
        guard await waitForAccount() else { return false }
        await saver.flush()
        let session = AppModel.shared.session
        do {
            let (r, tag) = try await api.importTimetable(share)
            guard AppModel.shared.session == session else { return false }
            imported = r
            saver.adopt(ProfileDoc(r.profile), tag: tag)
            unplaced = r.unplaced
            return true
        } catch {
            importError = failureMessage(error)
            return false
        }
    }

    func importAndContinue() async {
        guard await importTimetable(), unplaced.isEmpty, imported?.missing.isEmpty == true else { return }
        next()
    }

    func place(_ u: Unplaced, to: String) {
        let room = u.venue.split(separator: "-").first.map(String.init) ?? u.venue
        edit {
            $0.addManual(
                ProfileTrip(
                    day: u.day, arriveByMin: u.arriveByMin, endMin: u.endMin, to: to, label: "\(u.module) @ \(room)", venue: u.venue))
        }
        skip(u)
    }

    func skip(_ u: Unplaced) { unplaced.removeAll { $0 == u } }

    func refreshAlerts() async {
        let status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        notificationsRefused = status == .denied
        if status != .authorized && status != .provisional && status != .ephemeral { alertsOn = false }
    }

    func turnOnAlerts() async {
        let center = UNUserNotificationCenter.current()
        let status = await center.notificationSettings().authorizationStatus
        if status == .denied {
            if let url = URL(string: UIApplication.openNotificationSettingsURLString) { await UIApplication.shared.open(url) }
            return
        }
        Timings.dropAll()
        let granted = (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) ?? false
        notificationsRefused = !granted
        guard granted else { return }
        alertsOn = true
        Shared.defaults.set(true, forKey: Self.alertsKey)
        UIApplication.shared.registerForRemoteNotifications()
    }
}

func setupClock(_ min: Int, hour12: Bool = Clock.hour12) -> String {
    let h = min / 60
    let m = min % 60
    guard hour12 else { return String(format: "%02d:%02d", h, m) }
    let h12 = h % 12 == 0 ? 12 : h % 12
    let time = m == 0 ? "\(h12)" : String(format: "%d:%02d", h12, m)
    return h < 12 ? L("%@ AM", time) : L("%@ PM", time)
}

func setupDay(_ day: Int) -> String {
    [L("Sun"), L("Mon"), L("Tue"), L("Wed"), L("Thu"), L("Fri"), L("Sat")][((day % 7) + 7) % 7]
}
