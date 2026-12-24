import CoreLocation
import SwiftUI
import UIKit

@MainActor @Observable
final class AppModel {
    static let shared = AppModel()

    private(set) var paired: Bool
    var anonymous: Bool { didSet { Shared.defaults.set(anonymous, forKey: "anonymous") } }
    var email: String? { didSet { Shared.defaults.set(email, forKey: "email") } }
    var needsSetup: Bool { didSet { Shared.defaults.set(needsSetup, forKey: "needsSetup") } }
    private var setupUnknown: Bool { didSet { Shared.defaults.set(setupUnknown, forKey: "setupUnknown") } }
    private var askingMe = false
    var signedOutReason: String?
    private(set) var session = 0
    var starting: OnboardingModel?
    private(set) var setupID = 0
    var inSetup: Bool { starting != nil || (paired && needsSetup) }
    private(set) var note: String?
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
    var api: Api { Api(token: token) }

    var target: Target = .plan
    private(set) var answers: [Target: NextAnswer] = [:]
    var answer: NextAnswer? { answers[target] }
    var plan: NextAnswer? { answers[.plan] }
    private var inFlight = 0
    var loading: Bool { inFlight > 0 }
    private(set) var finding = false
    var onScreen = false {
        didSet {
            if oldValue, !onScreen { dropSecond() }
            MapAhead.shared.freshCard(shown: freshCardShown)
        }
    }
    var freshCardShown: Bool { onScreen && fetchedAt != nil }
    private(set) var error: String? { didSet { if error != nil { dayPane.cardAnswered() } } }
    private(set) var fetchedAt: Date? {
        didSet {
            if fetchedAt != nil { dayPane.cardAnswered() }
            MapAhead.shared.freshCard(shown: freshCardShown)
            if setupUnknown, fetchedAt != nil { Task { await refreshMe() } }
        }
    }
    private(set) var places: [Place] = []
    private(set) var added: [Added] = Added.load()
    private(set) var destinations: [Destination] = []
    private(set) var day: DayPlan?
    private(set) var dayPane = DayPane.skeleton
    private var dayFetched: Date?
    private var dayLang: String?
    private var dayPlaced = false
    private var dayAsking: (session: Int, lang: String, placed: Bool, from: CLLocation?)?
    private var cardFrom: CLLocation?
    private var dayFrom: CLLocation?
    private var dayWaiting: DayAnswer?
    private(set) var removed: Removed?
    private(set) var signalling = false
    private(set) var updateRequired = Outdated.required
    private var answeredAt: [String: Date] = [:]

    private struct DayAnswer {
        let day: DayPlan
        let data: Data
        let from: CLLocation?
    }

    struct Added: Codable, Hashable, Identifiable {
        let code: String
        let label: String
        var id: String { code }
        static let max = 5
        static func load() -> [Added] {
            Shared.defaults.data(forKey: "added").flatMap { try? JSONDecoder().decode([Added].self, from: $0) } ?? []
        }
    }

    struct Removed {
        let item: DayPlan.Item
        let at: Int
        let before: String?
        var failed = false
    }

    var openBuses: [BusRoute]?
    var tab: MainTabs.Tab = .now {
        didSet {
            guard tab != oldValue else { return }
            Timings.left(oldValue)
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
        anonymous = Shared.defaults.bool(forKey: "anonymous")
        email = Shared.defaults.string(forKey: "email")
        needsSetup = Shared.defaults.bool(forKey: "needsSetup")
        setupUnknown = Shared.defaults.bool(forKey: "setupUnknown")
        openAccount(token)
        if paired {
            KeptClock.open()
            let now = ServerClock.now
            if let data = Shared.lastAnswer, let a = try? NextAnswer.decode(data), !a.fromEarlierDay(at: now) {
                answers[.plan] = a
                places = a.places
            }
            if let data = Shared.lastDay, let d = try? JSONDecoder().decode(DayPlan.self, from: data) {
                dayPane = .of(kept: d, now: now)
                if d.isFor(now) { day = d }
            }
        }
        NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) {
            [weak self] _ in
            MainActor.assumeIsolated {
                self?.checkToken()
                self?.dropEarlierDays()
                self?.askOnReturn()
            }
        }
        NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) {
            [weak self] _ in
            MainActor.assumeIsolated {
                self?.away = true
                self?.opening = nil
                self?.dropSecond()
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
        if let day, let date = day.date, date < OfflineDay.sgtDate(now) {
            dayPane = .of(kept: day, now: now)
            self.day = nil
        }
        if let date = dayWaiting?.day.date, date < OfflineDay.sgtDate(now) { dayWaiting = nil }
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
        email = nil
        needsSetup = false
        anonymous = token != nil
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
        guard !paired, let token = TokenStore.read() else { return }
        session += 1
        paired = true
        tokenHeld = token
        anonymous = Shared.defaults.bool(forKey: "anonymous")
        email = Shared.defaults.string(forKey: "email")
        needsSetup = Shared.defaults.bool(forKey: "needsSetup")
        setupUnknown = Shared.defaults.bool(forKey: "setupUnknown")
        openAccount(token)
    }

    static var notKept: String { L("Couldn't save. Try again.") }

    @discardableResult
    func signedIn(token: String, anonymous: Bool, email: String? = nil, needsSetup: Bool? = false, bySetup: Bool = false) -> Bool {
        guard TokenStore.save(token) else { return false }
        takeUp(token, anonymous: anonymous, email: email, needsSetup: needsSetup, bySetup: bySetup)
        return true
    }

    func takeUp(_ token: String, anonymous: Bool, email: String? = nil, needsSetup: Bool? = false, bySetup: Bool = false) {
        let addedEmail = paired && self.anonymous && !anonymous
        if paired, let tokenHeld, tokenHeld != token { TripSync.signedOut(tokenHeld) }
        hold(token)
        if !bySetup { setupID += 1 }
        forgetAccount()
        paired = true
        self.anonymous = anonymous
        self.email = email
        self.needsSetup = needsSetup ?? false
        setupUnknown = needsSetup == nil
        signedOutReason = nil
        TripSync.signedIn()
        if addedEmail { WatchLink.shared.accountChanged(token: token) }
        if self.needsSetup { return }
        Task { await MapModel.shared.loadProfile() }
        Task { await load(restart: true) }
        Task { await refreshMe() }
    }

    func checkToken() {
        guard paired else { return }
        if TokenStore.gone { return clearLocal() }
        guard let token = TokenStore.read(), let tokenHeld, token != tokenHeld else { return }
        setAdded([])
        destinations = []
        takeUp(token, anonymous: true, needsSetup: nil)
    }

    private func forgetAccount() {
        session += 1
        opening = nil
        dropSecond()
        loadTask?.cancel()
        loadTask = nil
        loadID += 1
        target = .plan
        starting = nil
        setupSaves = nil
        note = nil
        signalling = false
        askingMe = false
        removed = nil
        openBuses = nil
        answers = [:]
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
        setupSaves = saves
        needsSetup = false
    }

    func say(_ text: String) {
        note = text
        Task {
            try? await Task.sleep(for: .seconds(4))
            if note == text { note = nil }
        }
    }

    func signOut() {
        let token = TokenStore.read()
        clearLocal()
        if let token { Task.detached { try? await Api(token: token).logout() } }
    }

    func rejected(_ token: String, reason: String) {
        guard TokenStore.read() == token else { return }
        let wasAnonymous = anonymous
        clearLocal()
        signedOutReason =
            wasAnonymous
            ? (onIPad
                ? L("This iPad's setup was removed after a long time unused. Start again or sign in.")
                : L("This phone's setup was removed after a long time unused. Start again or sign in.")) : reason
    }

    func clearLocal() {
        dropSecond()
        Timings.dropAll()
        TripSync.signedOut(tokenHeld)
        TokenStore.clear()
        hold(nil)
        forgetAccount()
        paired = false
        anonymous = false
        email = nil
        needsSetup = false
        setupUnknown = false
        tab = .now
        setAdded([])
        destinations = []
    }

    func refreshMe() async {
        guard let token, !askingMe else { return }
        askingMe = true
        defer { askingMe = false }
        let gen = session
        do {
            let me = try await Api(token: token).me()
            guard gen == session else { return }
            email = me.email
            anonymous = me.anonymous == true || me.email == nil
            if me.onboarding != nil, !needsSetup { Timings.dropAll() }
            needsSetup = me.onboarding != nil
            setupUnknown = false
        } catch let e as ApiError where e.status == 401 {
            rejected(token, reason: signedOutHere)
        } catch {}
    }

    func select(_ picked: Target) {
        var t = picked
        if case .code(_, let label) = picked, let p = places.first(where: { $0.label.caseInsensitiveCompare(label) == .orderedSame }) {
            t = .place(key: p.key)
        }
        if case .code(let code, let label) = t, !added.contains(where: { $0.code == code }),
            !places.contains(where: { $0.label.caseInsensitiveCompare(label) == .orderedSame })
        {
            setAdded(Array(([Added(code: code, label: label)] + added).prefix(Added.max)))
        }
        dropEarlierDays()
        target = t
        error = nil
        if t == .plan { Timings.drop(.placeCard) } else { Timings.begin(.placeCard, cards: .askedSince(Date())) }
        Task { await load(restart: true) }
    }

    func showInBuses(_ pages: [BusRoute]) {
        openBuses = pages
        NotificationCenter.default.post(name: .openTab, object: MainTabs.Tab.buses)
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

    private var loadTask: Task<Void, Never>?
    private var loadID = 0
    private var waitingForFix = false
    private var second: Task<Void, Never>?
    private var asks = 0
    private var newestShown: [Target: Int] = [:]
    private var dayAsks = 0
    private var newestDay = 0

    func load(restart: Bool = false, waiting: Bool = true) async {
        await setupSaves?.value
        checkToken()
        guard let token else { return }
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
        let place: CLLocation?
        var new: Task<CLLocation?, Never>?
        if waiting {
            (place, new) = await Locator.shared.now()
        } else {
            waitingForFix = true
            place = await Locator.shared.soonFix()
            if mine == loadID { waitingForFix = false }
        }
        guard mine == loadID, !Task.isCancelled else { return }
        let t = target
        let dayWaits = t == .plan && new != nil && Locator.unplaced(place, at: Date())
        if let new { follow(new, after: place, for: t, dayWaits: dayWaits, token: token) } else { Timings.drop(.settledCard) }
        let dayToo = t == .plan && !dayWaits && error == nil && dayDue(from: place)
        if dayToo { askDay(from: place) }
        await ask(t, from: place, token: token, dayAsked: dayToo || dayWaits)
    }

    private func follow(_ new: Task<CLLocation?, Never>, after place: CLLocation?, for t: Target, dayWaits: Bool, token: String) {
        let sentAt = Date()
        finding = Locator.unplaced(place, at: sentAt)
        second = Task {
            let fix = await new.value
            guard !Task.isCancelled else { return }
            if Locator.refreshAgain(sent: place, new: fix, sentAt: sentAt) {
                inFlight += 1
                if t == .plan { askDay(from: fix) }
                await ask(t, from: fix, token: token, dayAsked: true, isSecond: true)
                inFlight -= 1
                guard !Task.isCancelled else { return }
            } else {
                if fix != nil, Date().timeIntervalSince(sentAt) < Locator.graceS { TripSync.keepPlace() }
                if dayWaits, dayDue(from: place) { askDay(from: place) }
            }
            finding = false
            second = nil
            Timings.reached(.settledCard)
        }
    }

    private func dropSecond() {
        second?.cancel()
        second = nil
        finding = false
    }

    private func ask(_ t: Target, from place: CLLocation?, token: String, dayAsked: Bool = false, isSecond: Bool = false) async {
        let gen = session
        asks += 1
        let mine = asks
        func isNews() -> Bool { gen == session && !Task.isCancelled && mine > newestShown[t] ?? 0 }
        do {
            let a = try await Api(token: token).next(
                t, lat: place?.coordinate.latitude, lon: place?.coordinate.longitude, acc: place?.acc)
            if gen == session { checkToken() }
            guard isNews() else { return }
            newestShown[t] = mine
            if t == .plan {
                let before = answers[.plan]
                keep(a)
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
            error = nil
            updateRequired = false
            Task { await SettingsModel.shared.prepare() }
        } catch let e as ApiError where e.status == 401 && !e.updateRequired {
            if gen == session { rejected(token, reason: signedOutHere) }
        } catch {
            guard isNews(), !isSecond else { return }
            switch error {
            case is CancellationError: return
            case let e as ApiError where e.updateRequired:
                updateRequired = true
                self.error = nil
            case let e as ApiError: self.error = e.message
            case is DecodingError: self.error = L("Unexpected response from terminus")
            case let e as URLError where e.code == .cancelled: return
            default: self.error = L("Offline")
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
        day = list.day
        dayFrom = list.from
        dayPane.dayAnswered(rows: !list.day.items.isEmpty, cardToCome: fetchedAt == nil && error == nil)
        if token != nil { Shared.lastDay = list.data }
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
        if !Pull.shouldFetch(lastOK: answeredAt[k], now: start) { return .upToDate(nextInS: nil) }
        await load()
        return (answeredAt[k] ?? .distantPast) >= start ? .updated : .failed
    }

    func loadDay() async { await askDay(from: Locator.shared.known)?.value }

    @discardableResult private func askDay(from loc: CLLocation?) -> Task<Void, Never>? {
        guard let token else { return nil }
        let gen = session
        let placed = !Locator.unplaced(loc, at: Date())
        dayAsking = (gen, Lang.header, placed, loc)
        dayAsks += 1
        let mine = dayAsks
        return Task {
            defer { if mine == dayAsks { dayAsking = nil } }
            do {
                let (d, data, lang) = try await Api(token: token).day(
                    lat: loc?.coordinate.latitude, lon: loc?.coordinate.longitude, acc: loc?.acc)
                if gen == session { checkToken() }
                guard gen == session, mine > newestDay else { return }
                newestDay = mine
                let list = DayAnswer(day: d, data: data, from: loc)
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
        if action.id == "skipped", let item = day?.items.first(where: { $0.key == action.trip }) {
            removeFromToday(item)
            return
        }
        guard !signalling else { return }
        dropSecond()
        signalling = true
        error = nil
        let gen = session
        Task {
            defer { if gen == session { signalling = false } }
            do {
                let a = try await Api(token: token).signal(action)
                guard gen == session else { return }
                applyPlan(a)
                await loadDay()
            } catch let e as ApiError {
                if e.status == 401 {
                    rejected(token, reason: signedOutHere)
                } else {
                    error = e.message
                }
            } catch {
                self.error = L("Offline")
            }
        }
    }

    func step(_ s: Step, to: StepTarget?, dir: String?) {
        guard let token, !signalling else { return }
        dropSecond()
        signalling = true
        error = nil
        let gen = session
        let t = s.trip.hasPrefix("place:") || s.trip.hasPrefix("to:") ? target : .plan
        let loc = Locator.shared.known
        Task {
            defer { if gen == session { signalling = false } }
            do {
                let a = try await Api(token: token).step(
                    trip: s.trip, to: to, dir: dir, lat: loc?.coordinate.latitude, lon: loc?.coordinate.longitude)
                guard gen == session else { return }
                if t == .plan {
                    applyPlan(a)
                } else {
                    replaced(t)
                    answers[t] = a
                    places = a.places
                    fetchedAt = Date()
                    answeredAt[key(t)] = Date()
                }
                await loadDay()
            } catch let e as ApiError {
                if e.status == 401 {
                    rejected(token, reason: signedOutHere)
                } else {
                    error = e.message
                }
            } catch {
                self.error = L("Offline")
            }
        }
    }

    func choose(_ s: Suggestion, accept: Bool) {
        guard let token, !signalling else { return }
        dropSecond()
        signalling = true
        Task {
            do {
                try await Api(token: token).choice(id: s.id, accept: accept)
                signalling = false
                await load(restart: true)
            } catch {
                signalling = false
                self.error = failureMessage(error, otherwise: L("Couldn't save. Try again."))
            }
        }
    }

    func removeFromToday(_ item: DayPlan.Item) {
        guard let token, var d = day else { return }
        dropSecond()
        let at = d.items.firstIndex { $0.key == item.key } ?? 0
        let before = at + 1 < d.items.count ? d.items[at + 1].key : nil
        d.items.removeAll { $0.key == item.key }
        day = d
        removed = Removed(item: item, at: at, before: before)
        let gen = session
        Task {
            do {
                let a = try await Api(token: token).signal(kind: "skipped", trip: item.key)
                if gen == session { applyPlan(a) }
            } catch {
                guard gen == session else { return }
                if var back = day, !back.items.contains(where: { $0.key == item.key }) {
                    back.items.insert(item, at: min(at, back.items.count))
                    day = back
                }
                removed = Removed(item: item, at: at, before: item.key, failed: true)
            }
            await loadDay()
        }
    }

    func undoRemove() {
        guard let r = removed, !r.failed, let token else { return }
        dropSecond()
        removed = nil
        let gen = session
        Task {
            do {
                let a = try await Api(token: token).signal(kind: "reset", trip: r.item.key)
                if gen == session { applyPlan(a) }
            } catch {
                if gen == session { self.error = L("Couldn't put it back. Try again.") }
            }
            await loadDay()
        }
    }

    func dismissRemoved(_ key: String) {
        if removed?.item.key == key { removed = nil }
    }

    private func keep(_ a: NextAnswer) {
        guard token != nil else { return }
        Shared.lastAnswer = a.raw
        KeptClock.keep()
        TripSync.answered(a)
    }

    private func replaced(_ t: Target) {
        asks += 1
        newestShown[t] = asks
    }

    private func applyPlan(_ a: NextAnswer) {
        replaced(.plan)
        answers[.plan] = a
        places = a.places
        keep(a)
        (cardFrom, dayWaiting) = (nil, nil)
        fetchedAt = Date()
        answeredAt["plan"] = Date()
    }

    func goLater(atMin: Int) async -> String? {
        guard let token, target != .plan else { return nil }
        let gen = session
        let loc = Locator.shared.known
        do {
            let a = try await Api(token: token).once(
                target, atMin: atMin, lat: loc?.coordinate.latitude, lon: loc?.coordinate.longitude, acc: loc?.acc)
            guard gen == session else { return nil }
            applyPlan(a)
            select(.plan)
            await loadDay()
            return nil
        } catch {
            return failureMessage(error, otherwise: L("Couldn't add it. Try again."))
        }
    }

    func languageChanged() {
        TripSync.restyled()
        BusesModel.shared.languageChanged()
        NearbyTabModel.shared.languageChanged()
        guard paired else { return }
        Task { await reload() }
    }

    func reload() async {
        await load(restart: true)
        if second == nil || target != .plan, dayDue(from: Locator.shared.known) {
            await askDay(from: cardFrom ?? Locator.shared.known)?.value
        }
    }

    func loadDestinations() {
        guard destinations.isEmpty, let token else { return }
        Task {
            let copy = try? await CampusStore.shared.load(self, token: token) { [weak self] in
                if let c = $0.campus { self?.destinations = c.destinations }
            }
            if let c = copy?.campus { destinations = c.destinations }
        }
    }

    func report(reason: String?, note: String, answer: Data?) {
        guard let token else { return }
        reportSending = true
        reportResult = nil
        Task {
            do {
                try await Api(token: token).report(
                    reason: reason, note: note.trimmingCharacters(in: .whitespacesAndNewlines), answer: answer)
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

    private var opening: Task<Void, Never>?

    private var away = false

    private func askOnReturn() {
        opening = nil
        guard away else { return }
        away = false
        guard paired, !inSetup, tab == .now else { return }
        let older = loadTask
        opening = Task {
            guard tab == .now else { return }
            await load()
            if let older, loadTask == nil || loadTask == older, lastLoadFailed { await load(restart: true) }
        }
    }

    func poll() async {
        var waiting = true
        while !Task.isCancelled {
            if let asked = opening {
                opening = nil
                await asked.value
                if target == .plan, !lastLoadFailed, fetchedAt != nil, let plan { Task { await LiveTrip.update(plan) } }
            } else {
                await load(waiting: waiting)
            }
            waiting = false
            try? await Task.sleep(for: .seconds(max(Self.pollS, Quiet.wait())))
        }
    }
}

@MainActor func deviceName() -> String {
    var info = utsname()
    uname(&info)
    let id = withUnsafeBytes(of: &info.machine) { b in String(decoding: b.prefix(while: { $0 != 0 }), as: UTF8.self) }
    let model = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] ?? id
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
