import CoreLocation
import Network
import SwiftUI
import UIKit

@MainActor @Observable
final class AppModel {
    static let shared = AppModel()

    private(set) var paired: Bool
    var devices: Int? { didSet { Shared.defaults.set(devices, forKey: "devices") } }
    @ObservationIgnored private(set) var deviceRevision = 0

    func lastDevice() {
        deviceRevision += 1
        devices = 1
    }

    var sharesTimetable: Bool { (devices ?? 1) > 1 }
    var needsSetup: Bool { didSet { Shared.defaults.set(needsSetup, forKey: "needsSetup") } }
    private var setupUnknown: Bool { didSet { Shared.defaults.set(setupUnknown, forKey: "setupUnknown") } }
    private var askingMe = false
    private var wasRemoved = Shared.defaults.bool(forKey: "removed") { didSet { Shared.defaults.set(wasRemoved, forKey: "removed") } }
    var signedOutReason: String? { wasRemoved ? signedOutHere : nil }
    enum Restoring: Equatable {
        case asking
        case failed(String)
    }
    private(set) var restoring: Restoring?
    @ObservationIgnored private var tradingTicket = false
    @ObservationIgnored private var ticketDue = true
    @ObservationIgnored private var checkKeptTicket = true
    private(set) var session = 0
    private(set) var visit = 0
    private(set) var starting: OnboardingModel?
    private(set) var setupPaused = false
    private static let answersKey = "setup.answers"
    private var savedAnswers = false
    private static let stepKey = "setup.step"
    private(set) var savedStep = 0
    var resumesSetup: Bool { hasSetupAnswers || savedStep > 0 }
    var hasSetupAnswers: Bool {
        guard inSetup else { return false }
        guard let starting, starting.profile != nil else { return savedAnswers }
        return starting.hasAnswers
    }

    func startSetup() {
        if setupPaused {
            setupPaused = false
            starting?.resume()
        } else if !paired, starting == nil {
            visit += 1
            starting = OnboardingModel.start()
        }
    }

    func trackSetup(_ model: OnboardingModel) {
        if inSetup, starting == nil { starting = model }
    }

    func pauseSetup(_ model: OnboardingModel) {
        guard inSetup, starting === model else { return }
        setupPaused = true
        rememberSetup()
    }

    func rememberSetup() {
        guard inSetup, tokenHeld != nil else { return }
        Shared.defaults.set(hasSetupAnswers, forKey: Self.answersKey)
        guard let starting else { return }
        savedStep = starting.step
        Shared.defaults.set(savedStep, forKey: Self.stepKey)
    }

    private func reopenOnWelcome() {
        setupPaused = paired && needsSetup
        savedAnswers = inSetup && (Shared.defaults.object(forKey: Self.answersKey) as? Bool ?? true)
        savedStep = inSetup ? Shared.defaults.integer(forKey: Self.stepKey) : 0
    }

    private func endSetup() {
        starting = nil
        setupPaused = false
        savedAnswers = false
        savedStep = 0
        Shared.defaults.removeObject(forKey: Self.answersKey)
        Shared.defaults.removeObject(forKey: Self.stepKey)
    }

    private(set) var setupID = 0
    var inSetup: Bool { starting != nil || (paired && needsSetup) }
    private(set) var note: String?
    private var lostUndo: (key: String, said: String)?
    private(set) var noteSaidOn: MainTabs.Tab?
    private var noteIsLostPress = false
    private var noteTask: Task<Void, Never>?
    private var setupSaves: Task<Void, Never>?

    var token: String? {
        guard paired else { return nil }
        let token = TokenStore.read()
        if token == tokenHeld { return token }
        Task { checkToken() }
        return nil
    }
    private var tokenHeld: String?
    private(set) var accountSince = Shared.defaults.object(forKey: "account.since") as? Date {
        didSet { Shared.defaults.set(accountSince, forKey: "account.since") }
    }

    private(set) var search = SearchOptions()
    var target: Target = .plan
    private(set) var answers: [Target: NextAnswer] = [:] {
        didSet {
            if skeletonShown, onScreen, oldValue[target] == nil, answers[target] != nil { letSkeletonGo() }
        }
    }
    var answer: NextAnswer? { answers[target] }
    private var leavingCard: NextAnswer?
    private var letCardGo: Task<Void, Never>?
    static let cardHold: Duration = .milliseconds(150)
    var fadingCard: NextAnswer? { answer == nil ? leavingCard : nil }
    @ObservationIgnored var skeletonShown = false
    private(set) var leavingSkeleton = false
    private var skeletonGoes: Task<Void, Never>?
    static let skeletonFade: Duration = .milliseconds(90)
    var plan: NextAnswer? { answers[.plan] }
    private let placed = PlacedAsk()
    var loading: Bool { placed.loading }
    var finding: Bool { placed.finding }
    var onScreen = false {
        didSet {
            if oldValue, !onScreen { placed.stopFollowing() }
            MapAhead.shared.freshCard(shown: freshCardShown)
        }
    }
    var freshCardShown: Bool { onScreen && fetchedAt != nil }
    private(set) var error: String? { didSet { if error != nil { dayPane.cardAnswered() } } }
    private(set) var fetchedAt: Date? {
        didSet {
            if fetchedAt != nil { dayPane.cardAnswered() }
            MapAhead.shared.freshCard(shown: freshCardShown)
            if setupUnknown, fetchedAt != nil {
                Task { [session] in
                    guard self.session == session, setupUnknown else { return }
                    await refreshMe()
                }
            }
        }
    }
    private(set) var places: [Place] = []
    private(set) var added: [Added] = Added.load()
    private(set) var destinations: [Destination] = []
    @ObservationIgnored private var destinationsZh: Bool?
    private var todayState = TodayState(unansweredUndo: .givesWayToNewerLists)
    private(set) var day: DayPlan? {
        get { todayState.day }
        set {
            todayState.day = newValue
            if newValue == nil { dayAt = nil }
        }
    }
    private(set) var dayAt: Date?
    private(set) var dayPane = DayPane.skeleton
    private var dayFetched: Date?
    private var dayLang: String?
    private var dayPlaced = false
    private var dayAsking: (session: Int, lang: String, placed: Bool, from: CLLocation?)?
    private var cardFrom: CLLocation?
    private var dayFrom: CLLocation?
    private var dayWaiting: DayAnswer?
    typealias Removed = TodayState.Removed
    var removed: [Removed] { todayState.removed.filter { $0.until.map { $0 > undoClock } ?? true } }
    private(set) var undoClock = ServerClock.now
    private(set) var skipped: Skipped?
    private var newestSkip = 0
    var undoing: Set<String> { todayState.undoing }
    private var cards = CardOrder()
    private(set) var signalling = false
    private(set) var choice: BusChoice?
    private(set) var lostChoice: String?
    private(set) var link = Wire.up
    var savedTimes: SavedTimes? { .of(link, answer, choice: choice, on: target) }
    private(set) var updateRequired = Outdated.required
    private var answeredAt: [String: Date] = [:]

    private struct DayAnswer {
        let asked: Int
        let askedOn: String
        let day: DayPlan
        let data: Data
        let at: Date
        let from: CLLocation?
    }

    struct Added: Codable, Hashable, Identifiable {
        let code: String
        let label: String
        var id: String { code }
        static let max = 5
        func joining(_ list: [Added], replacing codes: [String]) -> [Added] {
            let rest = list.filter { !codes.contains($0.code) }
            return rest.contains { $0.code == code } ? rest : Array(([self] + rest).prefix(Self.max))
        }
        static func load() -> [Added] {
            Shared.defaults.data(forKey: "added").flatMap { try? JSONDecoder().decode([Added].self, from: $0) } ?? []
        }
    }

    var tab: MainTabs.Tab = .now {
        didSet {
            guard tab != oldValue else { return }
            skipped = nil
            Timings.left(oldValue)
            noteSaidOn = nil
            opening = nil
            checkToken()
        }
    }

    var reportSending = false
    var reportResult: String?
    var reportSent = false

    init() {
        let token = TokenStore.read()
        paired = token != nil
        tokenHeld = token
        devices = Shared.defaults.object(forKey: "devices") as? Int
        needsSetup = Shared.defaults.bool(forKey: "needsSetup")
        setupUnknown = Shared.defaults.bool(forKey: "setupUnknown")
        let restores = token == nil && TokenStore.gone && RestoreTicket.read() != nil
        if !restores { openAccount(token) }
        reopenOnWelcome()
        watchLink()
        if restores {
            restoring = .asking
            Task { await restore() }
        }
        if paired {
            KeptClock.open()
            let now = ServerClock.now
            if let a = WidgetStore.plan()?.0, !a.fromEarlierDay(at: now) {
                answers[.plan] = a
                places = a.places
            }
            if let d = WidgetStore.day() {
                dayPane = .of(kept: d, now: now)
                if d.isFor(now) {
                    todayState.start(with: d)
                    dayAt = Shared.lastDayAt
                }
            }
        }
        NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) {
            [weak self] _ in
            MainActor.assumeIsolated {
                Task { await SignOuts.resume() }
                self?.checkToken()
                self?.ticketDue = true
                self?.checkKeptTicket = true
                self?.dropEarlierDays()
                self?.askOnReturn()
            }
        }
        NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) {
            [weak self] _ in
            MainActor.assumeIsolated {
                self?.away = true
                self?.opening = nil
                self?.placed.stopFollowing()
            }
        }
        if !paired {
            NotificationCenter.default.addObserver(
                forName: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil, queue: .main
            ) { [weak self] _ in
                MainActor.assumeIsolated { self?.keychainOpened() }
            }
        }
    }

    func dropEarlierDays() {
        let now = ServerClock.now
        if plan?.fromEarlierDay(at: now) == true { fetchedAt = nil }
        let kept = answers.filter { !$0.value.fromEarlierDay(at: now) }
        if kept.count != answers.count {
            for t in answers.keys where kept[t] == nil { answeredAt[key(t)] = nil }
            answers = kept
        }
        if let dayAt, TodayAge.isAhead(dayAt, of: now) { self.dayAt = nil }
        dropEarlierList(at: now)
        if let date = dayWaiting?.day.date, date < OfflineDay.sgtDate(now) { dayWaiting = nil }
    }

    private func dropEarlierList(at now: Date) {
        guard let day, let date = day.date, date < OfflineDay.sgtDate(now) else { return }
        dayPane = .of(kept: day, now: now)
        self.day = nil
        skipped = nil
    }

    var lastLoadFailed: Bool { error != nil || updateRequired }

    var updatedAt: Date? {
        if let at = answeredAt[key(target)] { return at.addingTimeInterval(ServerClock.skew) }
        return answer.flatMap { $0.isPast(at: ServerClock.now) ? $0.saidAt : nil }
    }

    private func openAccount(_ token: String?) {
        let left = Owner.account.isNamed || Owner.files.isNamed || Shared.lastAnswer != nil || Shared.lastDay != nil
        guard token == nil ? left && TokenStore.gone : !Owner.account.isHere else {
            if let token { Owner.account.set(token) }
            return
        }
        TripSync.startOver()
        setAdded([])
        devices = nil
        needsSetup = false
        Shared.defaults.removeObject(forKey: Self.answersKey)
        Shared.defaults.removeObject(forKey: Self.stepKey)
        setupUnknown = token != nil
        hold(token)
    }

    private func hold(_ token: String?) {
        tokenHeld = token
        guard let token else {
            Owner.account.forget()
            accountSince = nil
            return
        }
        if !Owner.account.isNamed || !Owner.account.isHere { accountSince = Date() }
        Owner.account.set(token)
    }

    private func keychainOpened() {
        guard !paired, restoring == nil else { return }
        guard let token = TokenStore.read() else {
            if TokenStore.gone, RestoreTicket.read() != nil { Task { await restore() } }
            return
        }
        session += 1
        visit += 1
        paired = true
        tokenHeld = token
        devices = Shared.defaults.object(forKey: "devices") as? Int
        needsSetup = Shared.defaults.bool(forKey: "needsSetup")
        setupUnknown = Shared.defaults.bool(forKey: "setupUnknown")
        openAccount(token)
        reopenOnWelcome()
    }

    static var notKept: String { L("Couldn't save. Try again.") }

    @discardableResult
    func signedIn(token: String, needsSetup: Bool? = false, devices: Int? = nil, bySetup: Bool = false) -> Bool {
        guard TokenStore.save(token) else { return false }
        takeUp(token, needsSetup: needsSetup, devices: devices, bySetup: bySetup)
        return true
    }

    private func keepUntried(_ token: String) -> Bool {
        Owner.untried.set(token)
        if TokenStore.save(token) { return true }
        Owner.untried.forget()
        return false
    }

    func pairedWith(_ token: String, account: Me?) -> Bool {
        let old = tokenHeld == token ? nil : tokenHeld
        guard old == nil || account != nil else { return false }
        if let old, !SignOuts.stage(old, replaced: true) { return false }
        let saved = TokenStore.save(token)
        if let old { finishStaging(old, retiring: saved) }
        guard saved else { return false }
        takeUpAnother(token, needsSetup: account.map { $0.onboarding != nil }, devices: account?.devices, checked: account != nil)
        tab = .now
        WatchLink.shared.accountChanged(token: token)
        return true
    }

    func finishStaging(_ token: String, retiring: Bool) {
        SignOuts.finishStaging(token, retiring: retiring)
        if retiring { Background.schedule() }
    }

    func restore() async {
        guard !tradingTicket else { return }
        guard !paired, let ticket = RestoreTicket.read() else { return leaveRestoring() }
        tradingTicket = true
        defer { tradingTicket = false }
        restoring = .asking
        let visit = visit
        var overtaken: Bool { paired || visit != self.visit }
        do {
            let made = try await Api(token: nil).restore(ticket: ticket, name: deviceName())
            guard !overtaken else { return dropRestored(made.token) }
            guard keepUntried(made.token) else {
                restoring = .failed(Self.notKept)
                return giveUp(made.token)
            }
            RestoreTicket.keep(made.ticket, for: made.token)
            let me = try? await Api(token: made.token).me()
            guard !overtaken else { return dropRestored(made.token) }
            takeUp(made.token, needsSetup: me.map { $0.onboarding != nil }, devices: me?.devices)
            WatchLink.shared.restored(token: made.token)
        } catch {
            guard !overtaken else {
                restoring = nil
                return
            }
            guard (error as? ApiError)?.status == 400 else {
                restoring = .failed(failureMessage(error))
                return
            }
            leaveRestoring()
        }
    }

    private func dropRestored(_ token: String) {
        restoring = nil
        giveUp(token)
    }

    func leaveRestoring() {
        guard !paired else { return }
        RestoreTicket.forget()
        restoring = nil
        openAccount(TokenStore.read())
    }

    private func takeUpAnother(_ token: String, needsSetup: Bool?, devices: Int? = nil, checked: Bool = false) {
        setAdded([])
        destinations = []
        takeUp(token, needsSetup: needsSetup, devices: devices, checked: checked)
    }

    func takeUp(_ token: String, needsSetup: Bool? = false, devices: Int? = nil, bySetup: Bool = false, checked: Bool = false) {
        if paired, let tokenHeld, tokenHeld != token { TripSync.signedOut(tokenHeld) }
        hold(token)
        if !bySetup { (setupID, visit) = (setupID + 1, visit + 1) }
        forgetAccount(keepingSetup: bySetup)
        paired = true
        restoring = nil
        self.devices = devices
        self.needsSetup = needsSetup ?? false
        setupUnknown = needsSetup == nil
        if bySetup { rememberSetup() }
        wasRemoved = false
        RestoreTicket.takenUp(by: token)
        TripSync.signedIn()
        if self.needsSetup { return }
        Task { await MapModel.shared.loadProfile() }
        Task { await load(restart: true) }
        if !checked { Task { await refreshMe() } }
    }

    func checkToken() {
        guard paired else { return }
        if TokenStore.gone { return clearLocal() }
        guard let token = TokenStore.read(), let tokenHeld, token != tokenHeld else { return }
        takeUpAnother(token, needsSetup: nil)
    }

    private func forgetAccount(keepingSetup: Bool = false) {
        session += 1
        opening = nil
        placed.drop()
        target = .plan
        search = SearchOptions()
        if !keepingSetup { endSetup() }
        setupSaves = nil
        note = nil
        signalling = false
        (choice, lostChoice) = (nil, nil)
        askingMe = false
        checkKeptTicket = false
        todayState.forgetAccount()
        KeptDay.forgetAccount()
        answers = [:]
        letCardGo?.cancel()
        leavingCard = nil
        dropSkeleton()
        day = nil
        dayPane = .skeleton
        (cardFrom, dayFrom, dayWaiting) = (nil, nil, nil)
        places = []
        error = nil
        fetchedAt = nil
        answeredAt = [:]
        KeptClock.forget()
        NearbyTabModel.shared.reset()
        SettingsModel.shared.reset()
        MapModel.shared.reset()
        BusesModel.shared.sync()
    }

    func setupDone(saves: Task<Void, Never>?) {
        endSetup()
        setupSaves = saves
        needsSetup = false
    }

    @ObservationIgnored var noteClock: any Swift.Clock<Duration> = ContinuousClock()

    func note(on shown: MainTabs.Tab) -> String? { shown == tab && !(shown == .now && noteIsLostPress) ? note : nil }

    var lostPress: String? { noteIsLostPress ? note : nil }

    private func sayLost(_ text: String) {
        say(text, for: 6)
        noteIsLostPress = true
    }

    func say(_ text: String, for s: TimeInterval = 4) {
        (note, noteSaidOn, noteIsLostPress) = (text, tab, false)
        noteTask?.cancel()
        noteTask = Task {
            try? await noteClock.sleep(for: .seconds(s))
            if !Task.isCancelled { note = nil }
        }
    }

    func signOut() {
        let token = TokenStore.read() ?? tokenHeld
        clearLocal()
        if let token { giveUp(token) }
    }

    func giveUp(_ token: String, discardingSetup: Bool = false) {
        guard token != TokenStore.read() else { return }
        SignOuts.send(token, replaced: discardingSetup)
        Background.schedule()
    }

    func rejected(_ token: String) {
        guard TokenStore.read() == token else { return }
        clearLocal()
        wasRemoved = true
    }

    func clearLocal() {
        placed.stopFollowing()
        Timings.dropAll()
        TripSync.signedOut(tokenHeld)
        TokenStore.clear()
        Owner.untried.forget()
        RestoreTicket.forget()
        hold(nil)
        visit += 1
        forgetAccount()
        paired = false
        restoring = nil
        wasRemoved = false
        devices = nil
        needsSetup = false
        setupUnknown = false
        tab = .now
        setAdded([])
        destinations = []
    }

    func refreshMe() async {
        guard let token, !askingMe else { return }
        askingMe = true
        let gen = session
        let revision = deviceRevision
        defer { if gen == session { askingMe = false } }
        do {
            let me = try await RestoreTicket.checkAccount(token)
            guard gen == session else { return }
            if revision == deviceRevision { devices = me.devices }
            if me.onboarding != nil, !needsSetup { Timings.dropAll() }
            needsSetup = me.onboarding != nil
            setupUnknown = false
        } catch let e as ApiError where e.status == 401 {
            rejected(token)
        } catch {}
    }

    func select(_ picked: Target, search options: SearchOptions = .init()) {
        var t = picked
        if case .code(let code, let label) = picked {
            if let p = places.named(label) {
                t = .place(key: p.key)
            } else {
                setAdded(Added(code: code, label: label).joining(added, replacing: destinations.otherCodes(of: code)))
            }
        }
        showTarget(t, options)
    }

    private func showTarget(_ t: Target, _ options: SearchOptions) {
        dropEarlierDays()
        let nextSearch = t == .plan ? SearchOptions() : options
        if search != nextSearch || (search != SearchOptions() && t != target) {
            placed.drop()
            for changed in [target, t] where changed != .plan {
                answers[changed] = nil
                answeredAt[key(changed)] = nil
            }
            search = nextSearch
        }
        holdCard(for: t)
        target = t
        error = nil
        if t == .plan { Timings.drop(.placeCard) } else { Timings.begin(.placeCard, cards: .askedSince(Date())) }
        Task { await load(restart: true) }
    }

    private func letSkeletonGo() {
        dropSkeleton()
        leavingSkeleton = true
        skeletonGoes = Task {
            guard (try? await Task.sleep(for: Self.skeletonFade * Motion.slow)) != nil else { return }
            leavingSkeleton = false
        }
    }

    private func dropSkeleton() {
        skeletonGoes?.cancel()
        leavingSkeleton = false
    }

    private func holdCard(for next: Target) {
        letCardGo?.cancel()
        if skeletonShown, onScreen, answer == nil, answers[next] != nil { letSkeletonGo() } else { dropSkeleton() }
        leavingCard = answers[next] == nil ? answer ?? leavingCard : nil
        guard leavingCard != nil else { return }
        letCardGo = Task {
            guard (try? await Task.sleep(for: Self.cardHold)) != nil else { return }
            leavingCard = nil
        }
    }

    func showInBuses(_ pages: [BusRoute], section: BusSection = .pinned) {
        let buses = BusesModel.shared
        buses.sync()
        buses.section = section
        buses.path = pages
        buses.homeID += 1
        tab = .buses
    }

    func showOnMap(stop code: String) {
        MapModel.shared.showStop(code)
        tab = .map
    }

    func removeAdded(_ a: Added) {
        setAdded(added.filter { $0.code != a.code })
        if case .code(let code, _) = target, code == a.code {
            select(.plan)
        }
    }

    private func setAdded(_ list: [Added]) {
        guard list != added else { return }
        added = list
        Shared.defaults.set(try? JSONEncoder().encode(list), forKey: "added")
    }

    private var dayAsks = 0

    private final class CardLoad {
        let token: String
        var target = Target.plan
        var from: CLLocation?
        var listHeld = false

        init(token: String) { self.token = token }
    }

    func load(restart: Bool = false, waiting: Bool = true) async {
        await setupSaves?.value
        checkToken()
        guard let token else { return }
        let load = CardLoad(token: token)
        if let by = search.arriveBy, by <= ServerClock.now {
            placed.drop()
            search.arriveBy = nil
            answers[target] = nil
            answeredAt[key(target)] = nil
        }
        await placed.load(restart: restart, search.origin != nil ? .withoutLocation : waiting ? .atOnce : .afterTheFix) {
            [self] place, turn in
            await ask(load, from: place, turn)
        } settled: { [self] how in
            if how == .stayed(fixWithinGrace: true) { TripSync.keepPlace() }
            if how != .moved, load.listHeld, dayDue(from: load.from) { askDay(from: load.from) }
            Timings.reached(.settledCard)
        }
    }

    private func ask(_ load: CardLoad, from place: CLLocation?, _ turn: PlacedAsk.Turn) async {
        guard case .first(let fixComing) = turn else {
            if load.target == .plan { askDay(from: place) }
            return await ask(load.target, from: place, token: load.token, dayAsked: true, isSecond: true)
        }
        let t = target
        (load.target, load.from) = (t, place)
        load.listHeld = t == .plan && fixComing && Locator.unplaced(place, at: Date())
        if !fixComing { Timings.drop(.settledCard) }
        let dayToo = t == .plan && !load.listHeld && error == nil && dayDue(from: place)
        if dayToo { askDay(from: place) }
        await ask(t, from: place, token: load.token, dayAsked: dayToo || load.listHeld)
    }

    private func ask(_ t: Target, from place: CLLocation?, token: String, dayAsked: Bool = false, isSecond: Bool = false) async {
        let gen = session
        let asked = CardOrder.next()
        let check = WidgetStore.checking(token, asked: asked)
        let options = search
        func isNews() -> Bool {
            gen == session && !Task.isCancelled && (t == .plan || search == options) && cards.isNews(asked, on: t)
        }
        do {
            let a = try await Api(token: token).next(
                t, lat: place?.coordinate.latitude, lon: place?.coordinate.longitude, acc: place?.acc, search: options)
            if gen == session { checkToken() }
            guard isNews(), cards.takes(asked, on: t) else {
                if gen == session, !Task.isCancelled, cards.asksAgain(afterDropping: asked, on: t) { askAgain(t) }
                return
            }
            if t == .plan {
                let before = answers[.plan]
                keep(a, asked: asked)
                let changed = before.map { $0.dest?.label != a.dest?.label || $0.phase != a.phase } ?? false
                cardCame(from: place)
                if !dayAsked, changed || dayDue(from: place) {
                    askDay(from: place)
                }
                dropListFromElsewhere()
            }
            answers[t] = a
            places = a.places
            answeredAt[key(t)] = Date()
            fetchedAt = Date()
            say(nil, on: t)
            updateRequired = false
            link = link.fresh
            hear(a, on: t, asked: asked)
            Task { await SettingsModel.shared.prepare() }
            if ticketDue || RestoreTicket.replacingFor == token {
                ticketDue = false
                if checkKeptTicket, !setupUnknown, RestoreTicket.isMine {
                    Task {
                        do {
                            _ = try await RestoreTicket.checkAccount(token)
                        } catch {
                            if gen == session { ticketDue = true }
                        }
                    }
                } else {
                    RestoreTicket.ask(for: token)
                }
            }
        } catch let e as ApiError where e.status == 401 && !e.updateRequired {
            if gen == session { rejected(token) }
        } catch {
            guard isNews(), !isSecond else { return }
            if let e = error as? ApiError, e.status == 400, t == target, t != .plan, !e.missingPlaces.isEmpty {
                func missing(_ end: Target?) -> Bool {
                    if case .place(let key) = end { return e.missingPlaces.contains(key) }
                    return false
                }
                if missing(t) || missing(options.origin) {
                    places.removeAll { e.missingPlaces.contains($0.key) }
                    showTarget(missing(t) ? .plan : t, SearchOptions(arriveBy: options.arriveBy))
                    return
                }
            }
            switch error {
            case is CancellationError: return
            case let e as ApiError where e.updateRequired:
                updateRequired = true
                self.error = nil
            case let e as ApiError: say(e.message, on: t)
            case is DecodingError: say(L("Unexpected response from terminus"), on: t)
            case let e as URLError where e.code == .cancelled: return
            default: say(L("Offline"), on: t)
            }
            answers[t]?.refreshFailed = true
            if t == .plan {
                WidgetStore.failed(check)
                WidgetReload.redrawIfFailureChanged()
            }
            Timings.drop(TimedPath.on(.now))
        }
    }

    private func cardCame(from place: CLLocation?) {
        cardFrom = place
        guard let list = dayWaiting else { return }
        dayWaiting = nil
        if !Locator.apart(list.from, place) { show(list) }
    }

    private func show(_ list: DayAnswer) {
        todayState.show(list.day, asked: list.asked)
        endSkip(on: list.asked)
        (dayAt, dayFrom) = (list.at, list.from)
        dayPane.dayAnswered(rows: day?.items.isEmpty == false, cardToCome: fetchedAt == nil && error == nil)
        if list.askedOn < OfflineDay.sgtDate(ServerClock.now) { dropEarlierList(at: ServerClock.now) }
        if token != nil { KeptDay.keep(list.data, asked: list.asked, at: list.at) }
    }

    private func dropListFromElsewhere() {
        guard dayAsking == nil, dayFetched == nil, Locator.apart(dayFrom, cardFrom) else { return }
        (day, dayFrom) = (nil, nil)
        dayPane = .blank
    }

    private func dayDue(from place: CLLocation?) -> Bool {
        let placed = !Locator.unplaced(place, at: Date())
        if let dayAsking, dayAsking.session == session, dayAsking.lang == Lang.header {
            return (placed && !dayAsking.placed) || Locator.apart(dayAsking.from, place)
        }
        return (placed && !dayPlaced) || Locator.apart(dayWaiting?.from ?? dayFrom, place) || day == nil
            || (dayFetched.map { -$0.timeIntervalSinceNow > 120 } ?? true) || dayLang != Lang.header
    }

    private func key(_ t: Target) -> String {
        switch t {
        case .plan: "plan"
        case .place(let k): "place:\(k)"
        case .code(let c, _): "stop:\(c)"
        }
    }

    func pull() async -> PullOutcome {
        let k = key(target)
        let start = Date()
        if (search.arriveBy ?? .distantFuture) > ServerClock.now, !Pull.shouldFetch(lastOK: answeredAt[k], now: start) {
            return .upToDate(nextInS: nil)
        }
        await load()
        return (answeredAt[k] ?? .distantPast) >= start ? .updated : .failed
    }

    func loadDay() async { await askDay(from: Locator.shared.known)?.value }

    @discardableResult private func askDay(from loc: CLLocation?) -> Task<Void, Never>? {
        guard let token else { return nil }
        let gen = session
        let placed = !Locator.unplaced(loc, at: Date())
        dayAsking = (gen, Lang.header, placed, loc)
        let mine = KeptDay.ask()
        let askedOn = OfflineDay.sgtDate(ServerClock.now)
        dayAsks = mine
        return Task {
            defer { if mine == dayAsks { dayAsking = nil } }
            do {
                let (d, data, lang) = try await Api(token: token).day(
                    lat: loc?.coordinate.latitude, lon: loc?.coordinate.longitude, acc: loc?.acc)
                if gen == session { checkToken() }
                guard gen == session, todayState.takesList(asked: mine) else { return }
                let list = DayAnswer(asked: mine, askedOn: askedOn, day: d, data: data, at: ServerClock.now, from: loc)
                if Locator.apart(loc, cardFrom) {
                    dayWaiting = list
                } else {
                    dayWaiting = nil
                    show(list)
                }
                dayFetched = Date()
                dayPlaced = placed
                dayLang = lang
            } catch {
                guard gen == session, !Task.isCancelled else { return }
                if mine == dayAsks { (dayFetched, dayAsking) = (nil, nil) }
                dayPane.dayFailed()
                dropListFromElsewhere()
            }
        }
    }

    func signal(_ action: CardAction) {
        guard let token else { return }
        let date = listDate
        if action.id == "skipped", day?.date ?? date == date, let item = day?.items.first(where: { $0.key == action.trip }) {
            removeFromToday(item)
            return
        }
        guard !signalling else { return }
        placed.stopFollowing()
        signalling = true
        error = nil
        let (gen, mine, asked) = (session, pressed(), CardOrder.next())
        let name = answer?.dest?.label.components(separatedBy: " @ ").first
        if action.id == "skipped" { newestSkip = mine }
        if action.id == "reset" { forgetSkip(action.trip) }
        Task {
            defer { if gen == session { signalling = false } }
            do {
                let a = try await Api(token: token).signal(action)
                guard gen == session else { return }
                countLists()
                if action.id == "skipped", let name { say(name, isOut: action.trip, press: mine, until: a.undoEnds(for: action.trip)) }
                switch action.id {
                case "skipped": leaveOut(action.trip, on: date, press: mine)
                case "reset": putBack(action.trip, on: date, press: mine)
                case "away":
                    todayState.skipDay(on: date, press: mine)
                    KeptDay.skipDay(on: date, except: todayState.keysOutlivingSkip(on: date))
                case "back":
                    KeptDay.unskipDay()
                    todayState.unskipDay(kept: WidgetStore.day())
                    for key in todayState.keysPressed(on: day?.date) { markKept(key, on: day?.date) }
                default: break
                }
                applyPlan(a, asked: asked)
                await loadDay()
            } catch {
                guard gen == session else { return }
                switch error {
                case let e as ApiError where e.status == 401: rejected(token)
                case let e where action.id == "skipped":
                    sayLost(failureMessage(e, otherwise: L("Couldn't remove it. Check your connection.")))
                case let e where action.id == "reset": sayLost(failureMessage(e, otherwise: L("Couldn't put it back. Try again.")))
                case let e as ApiError: self.error = e.message
                default: self.error = L("Offline")
                }
            }
        }
    }

    func choose(_ to: StepTarget?, trip: String) {
        guard let token, !signalling, savedTimes == nil else { return }
        placed.stopFollowing()
        signalling = true
        error = nil
        let (gen, options) = (session, search)
        let t = trip.hasPrefix("place:") || trip.hasPrefix("to:") ? target : .plan
        let loc = Locator.shared.known
        let one = BusChoice(target: t, trip: trip, to: to, from: answers[t]?.card?.compare)
        (choice, lostChoice) = (one, nil)
        Task {
            do {
                let ended = try await one.settled(
                    by: {
                        let a = try await Api(token: token).step(
                            trip: trip, to: to, lat: loc?.coordinate.latitude, lon: loc?.coordinate.longitude, acc: loc?.acc)
                        guard gen == session else { return a }
                        if t == .plan { return applyPlan(a, asked: one.asked, choosing: one) ? a : nil }
                        guard search == SearchOptions(), cards.takes(save: one.asked, on: t).place != nil else { return nil }
                        showOther(a, for: t)
                        return a
                    },
                    readBack: {
                        guard gen == session else { throw CancellationError() }
                        return try await readBack(t, from: loc, token: token, search: options)
                    }, shown: { answers[t] },
                    checking: { if gen == session { choice = $0 } })
                guard gen == session, one.isStillSent(as: choice) else { return }
                ends(ended)
                if choice == nil { await loadDay() }
                if gen == session { signalling = false }
            } catch {
                guard gen == session else { return }
                choice = nil
                signalling = false
                rejected(token)
            }
        }
    }

    private func hear(_ a: NextAnswer, on t: Target, asked: CardOrder.Place) {
        if t == .plan, let one = skipped, asked > one.card, a.hasNoUndo(for: one.key, until: one.until) { skipped = nil }
        guard let was = choice else { return }
        ends(was.heard(a, on: t, asked: asked))
        guard was.isSending, choice?.isSending != true else { return }
        signalling = false
        if choice == nil { Task { await loadDay() } }
    }

    private func ends(_ ending: BusChoice.Ending) {
        choice = ending.choice
        if let notice = ending.notice { lostChoice = notice }
    }

    func forgetChoice() { if choice?.isLost == true { choice = nil } }

    func lostChoiceSaid() -> String? {
        defer { lostChoice = nil }
        return lostChoice
    }

    private func say(_ message: String?, on t: Target) { if t == target { error = message } }

    private func showOther(_ a: NextAnswer, for t: Target) {
        say(nil, on: t)
        answers[t] = a
        places = a.places
        fetchedAt = Date()
        answeredAt[key(t)] = Date()
    }

    private func readBack(_ t: Target, from loc: CLLocation?, token: String, search options: SearchOptions) async throws -> NextAnswer? {
        let gen = session
        let asked = CardOrder.next()
        let check = WidgetStore.checking(token, asked: asked)
        func isNews() -> Bool { gen == session && (t == .plan || search == options) && cards.isNews(asked, on: t) }
        do {
            let a = try await Api(token: token, fast: true).next(
                t, lat: loc?.coordinate.latitude, lon: loc?.coordinate.longitude, acc: loc?.acc, search: options)
            guard isNews(), cards.takes(asked, on: t) else {
                if gen == session, cards.asksAgain(afterDropping: asked, on: t) { askAgain(t) }
                return nil
            }
            if t == .plan { showPlan(a, at: asked, asked: asked) } else { showOther(a, for: t) }
            link = link.fresh
            return a
        } catch {
            guard isNews(), (error as? ApiError)?.status != 401 else { throw error }
            say(failureMessage(error, otherwise: L("Offline")), on: t)
            answers[t]?.refreshFailed = true
            if t == .plan {
                WidgetStore.failed(check)
                WidgetReload.redrawIfFailureChanged()
            }
            throw error
        }
    }

    private let wire = NWPathMonitor()

    private func watchLink() {
        wire.pathUpdateHandler = { [weak self] path in
            let isUp = path.status == .satisfied
            Task { @MainActor in self?.linkChanged(isUp: isUp) }
        }
        wire.start(queue: .global(qos: .utility))
    }

    func linkChanged(isUp: Bool) {
        link = link.heard(up: isUp)
        if link == .back, paired, !inSetup, onScreen { Task { await load(restart: true, waiting: false) } }
    }

    func removeFromToday(_ item: DayPlan.Item) {
        countLists()
        guard let token, let removal = todayState.remove(item) else { return }
        placed.stopFollowing()
        KeptDay.holdRow(item.key, on: removal.date)
        newestSkip = removal.press
        let (gen, asked) = (session, CardOrder.next())
        Task {
            do {
                let a = try await Api(token: token).signal(kind: "skipped", trip: item.key)
                guard gen == session else { return }
                countLists()
                let until = a.undoEnds(for: item.key)
                todayState.removalTaken(removal, until: until)
                if todayState.stands(removal) { say(shortName(item), isOut: item.key, press: removal.press, until: until) }
                markKept(item.key, on: removal.date)
                applyPlan(a, asked: asked)
            } catch {
                guard gen == session else { return }
                if let failed = todayState.removalFailed(removal), failed.isShown, !failed.wasPutBack {
                    sayLost(L("Couldn't remove it. Check your connection."))
                }
                if let lostUndo, lostUndo.key == item.key, note == lostUndo.said, day?.items.contains(where: { $0.key == item.key }) == true
                {
                    note = nil
                }
                markKept(item.key, on: removal.date)
            }
            await loadDay()
        }
    }

    var listDate: String {
        let today = OfflineDay.sgtDate(ServerClock.now)
        return day?.date.map { max($0, today) } ?? today
    }

    func leaveOut(_ key: String, on date: String, press: Int) {
        countLists()
        todayState.leaveOut(key, on: date, press: press)
        markKept(key, on: date)
    }

    private func putBack(_ key: String, on date: String, press: Int) {
        countLists()
        KeptDay.holdRow(key, on: date)
        todayState.putBack(key, on: date, press: press)
        markKept(key, on: date)
        todayState.takeRow(of: key, from: WidgetStore.day())
    }

    private func countLists() { todayState.listsAsked = KeptDay.asked.last }

    private func markKept(_ key: String, on date: String?) {
        KeptDay.mark(key, on: date, as: todayState.keptMark(key, on: date))
    }

    private static let tooLate = 409

    private func say(_ name: String, isOut key: String, press: Int, until: Date?) {
        guard press == newestSkip, tab == .now else { return }
        skipped = Skipped(
            press: press, key: key, text: L("%@ removed from today", name), until: until, card: CardOrder.next(),
            list: todayState.listsAsked)
    }

    private func forgetSkip(_ key: String) { if skipped?.key == key { skipped = nil } }

    private func endSkip(on list: Int) {
        guard let one = skipped, list > one.list, !removed.contains(where: { $0.id == one.key }) else { return }
        skipped = nil
    }

    func skippedSaid(_ one: Skipped) { if skipped == one { skipped = nil } }

    var undoEnds: [Date] {
        (todayState.removed.compactMap(\.until) + answers.values.flatMap { $0.card?.actions.compactMap(\.ends) ?? [] }).sorted()
    }

    func followUndoEnds() async {
        endUndos()
        while let next = undoEnds.filter({ $0 > undoClock }).min() {
            guard (try? await Task.sleep(for: .seconds(max(0.05, next.timeIntervalSince(ServerClock.now))))) != nil else { return }
            endUndos()
        }
    }

    private func endUndos() {
        undoClock = ServerClock.now
        if let until = skipped?.until, until <= undoClock { skipped = nil }
    }

    func undoSkip(_ key: String) {
        forgetSkip(key)
        guard day?.items.contains(where: { $0.key == key }) != true else { return }
        guard removed.contains(where: { $0.id == key }) else { return signal(CardAction(id: "reset", label: "", trip: key)) }
        countLists()
        guard let token else { return }
        KeptDay.holdRow(key, on: day?.date)
        guard let undo = todayState.undoRemoval(key) else { return }
        placed.stopFollowing()
        markKept(undo.key, on: undo.date)
        let (gen, asked) = (session, CardOrder.next())
        Task {
            do {
                let a = try await Api(token: token).signal(kind: "reset", trip: undo.key)
                guard gen == session else { return }
                countLists()
                todayState.undoTaken(undo)
                markKept(undo.key, on: undo.date)
                applyPlan(a, asked: asked)
            } catch {
                guard gen == session else { return }
                let isLate = (error as? ApiError)?.status == Self.tooLate
                if todayState.undoFailed(undo), day?.items.contains(where: { $0.key == undo.key }) != true {
                    let why = isLate ? failureMessage(error) : L("Couldn't put it back. Try again.")
                    lostUndo = (undo.key, why)
                    sayLost(why)
                }
                markKept(undo.key, on: undo.date)
            }
            await loadDay()
        }
    }

    private func keep(_ a: NextAnswer, asked: CardOrder.Place) {
        guard token != nil, WidgetStore.keep(a, asked: asked) else { return }
        KeptClock.keep()
        TripSync.follow(a)
    }

    func pressed() -> Int { todayState.press() }

    func takesPlan(save asked: CardOrder.Place, choosing one: BusChoice? = nil) -> CardOrder.Place? {
        let save = cards.takes(save: asked, on: .plan)
        let isReadBack = save.place == nil && one?.isShown(on: plan) == false
        if save.asksAgain, !isReadBack { askAgain(.plan) }
        return save.place
    }

    private func askAgain(_ t: Target) {
        guard t == target, onScreen, !inSetup else { return }
        Task { await load(restart: true, waiting: false) }
    }

    @discardableResult
    private func applyPlan(_ a: NextAnswer, asked: CardOrder.Place, choosing one: BusChoice? = nil) -> Bool {
        guard let place = takesPlan(save: asked, choosing: one) else { return false }
        showPlan(a, at: place, asked: asked)
        return true
    }

    func showPlan(_ a: NextAnswer, at place: CardOrder.Place, asked: CardOrder.Place) {
        say(nil, on: .plan)
        (cardFrom, dayWaiting) = (nil, nil)
        answers[.plan] = a
        places = a.places
        keep(a, asked: place)
        fetchedAt = Date()
        answeredAt["plan"] = Date()
        hear(a, on: .plan, asked: asked)
    }

    func languageChanged() {
        WelcomeModel.shared.pairError = nil
        TripSync.restyled()
        BusesModel.shared.languageChanged()
        NearbyTabModel.shared.languageChanged()
        guard paired, !inSetup else { return }
        Task { await reload() }
    }

    func timetableChanged() async {
        guard paired, !inSetup else { return }
        (dayFetched, dayAsking) = (nil, nil)
        await reload()
    }

    func reload() async {
        await load(restart: true)
        if !placed.following || target != .plan, dayDue(from: Locator.shared.known) {
            await askDay(from: cardFrom ?? Locator.shared.known)?.value
        }
    }

    func loadDestinations() {
        guard destinations.isEmpty || destinationsZh != Lang.zh, let token else { return }
        Task {
            let copy = try? await CampusStore.shared.load(self, token: token) { [weak self] in self?.show($0) }
            if let copy { show(copy) }
        }
    }

    private func show(_ copy: CampusCopy) {
        guard let c = copy.campus else { return }
        (destinations, destinationsZh) = (c.destinations, Lang.zh)
    }

    func report(reason: String?, note: String, contact: String, answer: Data?) {
        guard let token else { return }
        reportSending = true
        reportResult = nil
        Task {
            do {
                try await Api(token: token).report(
                    reason: reason, note: note.trimmingCharacters(in: .whitespacesAndNewlines),
                    contact: contact.trimmingCharacters(in: .whitespacesAndNewlines), answer: answer)
                reportSent = true
            } catch {
                reportResult = failureMessage(error, otherwise: L("Couldn't send. Try again."))
            }
            reportSending = false
        }
    }

    func reportOpened() {
        reportResult = nil
        reportSent = false
    }

    static let pollS: TimeInterval = 30
    static var pollGap = pollS

    private var opening: Task<Void, Never>?

    private var away = false

    private func askOnReturn() {
        opening = nil
        guard away else { return }
        away = false
        guard paired, !inSetup, tab == .now else { return }
        let older = placed.inProgress
        opening = Task {
            guard tab == .now else { return }
            await load()
            if let older, placed.nothingNewer(than: older), lastLoadFailed { await load(restart: true) }
        }
    }

    private func endDays() async {
        while !Task.isCancelled {
            dropEarlierDays()
            guard let left = OfflineDay.midnight(after: ServerClock.now)?.timeIntervalSince(ServerClock.now) else { return }
            try? await Task.sleep(for: .seconds(min(left + 0.05, Self.pollS)))
        }
    }

    func poll() async {
        async let _ = endDays()
        var waiting = true
        while !Task.isCancelled {
            if let asked = opening {
                opening = nil
                await asked.value
                if target == .plan, !lastLoadFailed, fetchedAt != nil, let plan { Task { await LiveTrip.update(plan) } }
                waiting = false
            } else if !inSetup {
                await load(waiting: waiting)
                waiting = false
            }
            try? await Task.sleep(for: .seconds(max(Self.pollGap, Quiet.wait())))
        }
    }
}

@MainActor func deviceName() -> String {
    let model = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] ?? machineIdentifier()
    return iPhoneNames[model] ?? UIDevice.current.model
}

private let iPhoneNames: [String: String] = [
    "iPhone18,1": "iPhone 17 Pro", "iPhone18,2": "iPhone 17 Pro Max", "iPhone18,3": "iPhone 17", "iPhone18,4": "iPhone Air",
    "iPhone17,1": "iPhone 16 Pro", "iPhone17,2": "iPhone 16 Pro Max", "iPhone17,3": "iPhone 16", "iPhone17,4": "iPhone 16 Plus",
    "iPhone17,5": "iPhone 16e",
    "iPhone16,1": "iPhone 15 Pro", "iPhone16,2": "iPhone 15 Pro Max", "iPhone15,4": "iPhone 15", "iPhone15,5": "iPhone 15 Plus",
    "iPhone15,2": "iPhone 14 Pro", "iPhone15,3": "iPhone 14 Pro Max", "iPhone14,7": "iPhone 14", "iPhone14,8": "iPhone 14 Plus",
    "iPhone14,2": "iPhone 13 Pro", "iPhone14,3": "iPhone 13 Pro Max", "iPhone14,4": "iPhone 13 mini", "iPhone14,5": "iPhone 13",
    "iPhone14,6": "iPhone SE",
    "iPhone13,1": "iPhone 12 mini", "iPhone13,2": "iPhone 12", "iPhone13,3": "iPhone 12 Pro", "iPhone13,4": "iPhone 12 Pro Max",
    "iPhone12,1": "iPhone 11", "iPhone12,3": "iPhone 11 Pro", "iPhone12,5": "iPhone 11 Pro Max", "iPhone12,8": "iPhone SE",
    "iPhone11,2": "iPhone XS", "iPhone11,4": "iPhone XS Max", "iPhone11,6": "iPhone XS Max", "iPhone11,8": "iPhone XR",
]
