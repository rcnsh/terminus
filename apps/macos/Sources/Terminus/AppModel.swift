import AppKit
import CoreLocation
import Foundation
import IOKit
import Network
import Observation
import ServiceManagement
import os

private let log = Logger(subsystem: "sh.rcn.terminus", category: "refresh")

@MainActor
@Observable
final class AppModel {
    static let shared = AppModel()

    var paired = false
    var pairing = false
    var pairError: String?
    var signedOutReason: String?
    private(set) var session = 0
    var updateRequired = false

    var signInWaiting: (email: String, match: Int)?
    var signingIn = false
    var signInError: String?
    var needsSetup = UserDefaults.standard.bool(forKey: "needsSetup") {
        didSet { UserDefaults.standard.set(needsSetup, forKey: "needsSetup") }
    }
    private var signInTask: Task<Void, Never>?
    private var signInRequest: SignInRequest?

    var anonymous = UserDefaults.standard.bool(forKey: "anonymous") {
        didSet { UserDefaults.standard.set(anonymous, forKey: "anonymous") }
    }
    var chooseSetup: (token: String, email: String)?
    private var anonToken: String?

    struct AddedPlace: Codable, Hashable {
        let code: String
        let label: String
    }
    static let maxAdded = 5
    var added: [AddedPlace] =
        (UserDefaults.standard.data(forKey: "addedPlaces")).flatMap { try? JSONDecoder().decode([AddedPlace].self, from: $0) } ?? []
    {
        didSet { UserDefaults.standard.set(try? JSONEncoder().encode(added), forKey: "addedPlaces") }
    }

    private(set) var plan: NextAnswer? { didSet { restartClock() } }
    private(set) var planKept = false
    private var otherAnswers: [Target: NextAnswer] = [:] { didSet { restartClock() } }
    var target: Target = .plan { didSet { restartClock() } }
    var answers: [Target: NextAnswer] {
        get {
            var a = otherAnswers
            a[.plan] = plan
            return a
        }
        set {
            plan = newValue[.plan]
            otherAnswers = newValue.filter { $0.key != .plan }
        }
    }
    var shown: NextAnswer? { target == .plan ? plan : otherAnswers[target] }
    var showNearby = false
    var nearby: [NearbyStop]?
    var loading = false
    var places: [Place] = []
    var destinations: [Destination] = []

    var error: String?
    var answerError: String?
    var notSaved: String?
    var updated: Date?

    var day: DayPlan?
    var dayFetched: Date?
    private var dayFrom: Here?
    private var dayWaiting: (day: DayPlan, from: Here, token: String)?
    private var dayAhead: (day: DayPlan, from: Here, token: String, at: Date)?
    private var planFrom: Here?
    private var planAnswersAButton = false
    private var dayPlace: Here?
    private var dayFailures = 0
    private var listIsForElsewhere = false
    private var dayFailed = false
    private var dayKept = false
    var removed: DayPlan.Item?
    var removedAt = 0
    var removedBefore: String?
    private var removedTask: Task<Void, Never>?
    var removeFailed: (key: String, message: String)?
    private var removeFailedTask: Task<Void, Never>?

    private(set) var leaveAlerts = LeaveNotifier.shared.enabled

    var settingsPane: SettingsPane?

    var reporting = false
    var reportReason: String?
    var reportFromNus = false
    var reportReasons: [String]?
    var reportNote = ""
    var reportSending = false
    var reportResult: String?
    var reportSent = false
    private var reportSentLine: String?
    private var reportClear: Task<Void, Never>?
    var showReported: Bool { reportSent && shown?.card?.line == reportSentLine }
    private var reported: Data?
    var popoverOpen = false {
        didSet {
            guard popoverOpen != oldValue else { return }
            Marks.popover(open: popoverOpen)
            if popoverOpen {
                asleep = false
                screensAsleep = false
                locked = false
                refreshLoginItem()
                forgetEarlierDays()
                if answerOnItsWay { hurry() } else { kick() }
                if !paired { Task { await Api.warmUp() } }
            } else {
                notSaved = nil
                Updater.shared.popoverClosed()
            }
        }
    }
    var needsLocation: Bool { !isSnapshot && paired && locator.undecided }
    let isSnapshot: Bool
    var locationDenied: Bool { locator.denied }
    var update: String?

    var misplaced: Bool {
        let path = Bundle.main.bundlePath
        return path.contains("/AppTranslocation/")
            || !(path.hasPrefix("/Applications/") || path.hasPrefix(NSHomeDirectory() + "/Applications/"))
    }

    private(set) var loginItem: SMAppService.Status = SMAppService.mainApp.status
    var openAtLogin: Bool { loginItem == .enabled }

    func setOpenAtLogin(_ on: Bool) {
        guard !Bench.on else { return }
        if on && misplaced {
            error = L("Move terminus to Applications first, then turn this on")
            return
        }
        do {
            if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
        } catch {
            self.error = L("Couldn't change the login item: %@", error.localizedDescription)
        }
        refreshLoginItem()
        if on && loginItem == .requiresApproval {
            self.error = L("Allow terminus in System Settings → General → Login Items")
            SMAppService.openSystemSettingsLoginItems()
        }
    }

    func refreshLoginItem() { loginItem = SMAppService.mainApp.status }

    func setLeaveAlerts(_ on: Bool) {
        guard on else {
            LeaveNotifier.shared.turnOff()
            leaveAlerts = false
            return
        }
        Task {
            if await LeaveNotifier.shared.requestPermission() {
                LeaveNotifier.shared.enabled = true
                leaveAlerts = true
                if !planKept { LeaveNotifier.shared.update(plan) }
            } else {
                error = L("Allow terminus in System Settings → Notifications")
                LeaveNotifier.shared.openSettings()
            }
        }
    }

    var clock = ServerClock.now
    private var clockTask: Task<Void, Never>?

    private let locator: Locator
    var finding = false
    private var asleep = false
    private var screensAsleep = false
    private var locked = false
    private var paused: Bool { asleep || screensAsleep || locked }
    private var resumeTask: Task<Void, Never>?
    private var loop: Task<Void, Never>?

    init(snapshot: Bool = false, locator: Locator = Locator()) {
        isSnapshot = snapshot
        self.locator = locator
        if snapshot { return }
        let token = TokenStore.read()
        paired = token != nil
        showKept(for: token)
        if !paired { Marks.gaveUp(.launchFirstCard, .launchFreshCard, .launchOldCard, .cardSettled) }
        log.notice("start: paired=\(self.paired) base=\(Api.base, privacy: .public)")
        observeSleep()
        observeNetwork()
        LeaveNotifier.shared.start()
        start(waiting: true)
        Updater.shared.start(misplaced: misplaced)
        checkForUpdate()
        startClock()
    }

    func startClock() {
        clockTask?.cancel()
        clockTask = Task { [weak self] in
            while !Task.isCancelled {
                let wait = self?.untilOld(at: ServerClock.now) ?? 30
                try? await Task.sleep(for: .seconds(wait), tolerance: .seconds(wait < 30 ? 0.1 : 5))
                guard let self, !self.paused else { continue }
                self.catchUpClock()
            }
        }
    }

    private func restartClock() { if clockTask != nil { startClock() } }

    private func catchUpClock() {
        let now = ServerClock.now
        let aged = [plan, shown].contains { isOld($0, at: now) != isOld($0, at: clock) }
        if aged || menuTitle(at: now) != menuTitle(at: clock) { clock = now }
    }

    func untilOld(at now: Date) -> TimeInterval {
        [plan, shown].compactMap { $0?.staleAt?.timeIntervalSince(now) }.filter { $0 > 0 }.map { $0 + 0.1 }.reduce(30, min)
    }

    var today: DayPlan? {
        guard let day, day.date == OfflineDay.sgtDate(clock), !listIsForElsewhere else { return nil }
        return day
    }

    enum TodayShows {
        case rows(DayPlan)
        case skeleton, nothing
    }

    var todayShows: TodayShows {
        let failed = dayFailed || error != nil || answerError != nil || (listIsForElsewhere && dayOnItsWay == nil)
        guard let day else { return failed ? .nothing : .skeleton }
        guard let today else { return failed || day.items.isEmpty ? .nothing : .skeleton }
        guard today.items.isEmpty, removed == nil else { return .rows(today) }
        return plan == nil && !failed && !dayKept ? .skeleton : .nothing
    }

    var resting: Bool { plan?.mode == "rest" }

    func offlinePick(at now: Date) -> OfflineDay.Pick? {
        guard error != nil, plan == nil || isOld(plan, at: now) else { return nil }
        return OfflineDay.next(day, now: now)
    }

    func menuTitle(at now: Date) -> String? {
        if let p = offlinePick(at: now) { return OfflineDay.menuTitle(p) }
        guard let plan, !isOld(plan, at: now) else { return nil }
        return plan.card?.glance.flatMap { $0.isEmpty ? nil : $0 }
    }

    func isOld(_ a: NextAnswer?, at now: Date) -> Bool {
        a?.isOld(at: now) ?? false
    }

    func showKept(for token: String? = TokenStore.read(), now: Date? = nil) {
        guard let token else {
            if !TokenStore.exists { startOver() }
            return
        }
        if Kept.isAnotherAccounts(than: token) { startOver() }
        lastToken = token
        guard let next = Kept.read(.next, as: NextAnswer.self, for: token) else { return showKeptDay(for: token) }
        ServerClock.start(skew: next.skew)
        let now = now ?? ServerClock.now
        clock = now
        showKeptDay(for: token)
        guard !next.body.fromEarlierDay(at: now) else { return }
        plan = next.body
        plan?.raw = Kept.rawBody(.next)
        planKept = true
        places = next.body.places ?? []
        updated = next.at
    }

    private func showKeptDay(for token: String) {
        guard let kept = Kept.read(.day, as: DayPlan.self, for: token) else { return }
        day = kept.body
        dayKept = true
    }

    func forgetEarlierDays(now: Date = ServerClock.now) {
        clock = now
        otherAnswers = otherAnswers.filter { !$0.value.fromEarlierDay(at: now) }
        guard let plan, plan.fromEarlierDay(at: now) else { return }
        self.plan = nil
        planFrom = nil
        planFetched = nil
        planKept = false
    }

    private func took(_ a: NextAnswer, from here: Here, token: String, answersAButton: Bool = false) {
        plan = a
        planFrom = here
        planAnswersAButton = answersAButton
        planKept = false
        planFetched = Date()
        listIsForElsewhere = isListForElsewhere(cardFrom: here)
        Kept.save(.next, a.raw, for: token)
        LeaveNotifier.shared.update(a)
        fetchMapSoon()
        settleDay()
        if answerError != nil, let dayFrom, !dayFrom.isNear(here) { dayFetched = nil }
    }

    private func isListForElsewhere(cardFrom here: Here) -> Bool {
        guard !planAnswersAButton else { return listIsForElsewhere }
        guard let dayPlace else { return listIsForElsewhere || (answerError != nil && day != nil && !here.rough) }
        if dayPlace.isNear(here) { return false }
        let itsOwnIsComing = dayOnItsWay != nil && dayFrom?.isNear(here) == true
        return listIsForElsewhere || answerError != nil || dayFailed || itsOwnIsComing
    }

    private func took(_ d: DayPlan, from here: Here, token: String) {
        day = d
        dayPlace = here
        listIsForElsewhere = false
        dayFailures = 0
        dayFailed = false
        dayKept = false
        Kept.save(.day, d.raw, for: token)
    }

    func pair(_ code: String) {
        guard !pairing else { return }
        pairing = true
        Marks.starting(popoverOpen: popoverOpen, paired: paired)
        pairError = nil
        signedOutReason = nil
        Task {
            do {
                let token = try await Api(token: nil).pair(code: code, name: deviceName)
                guard TokenStore.write(token) else {
                    Marks.startFailed()
                    pairing = false
                    pairError = L("Couldn't save the pairing on this Mac. Check that there's enough disk space, then pair again.")
                    return
                }
                startOver()
                paired = true
                pairing = false
                if locator.undecided { locator.ask() }
                kick()
            } catch {
                Marks.startFailed()
                pairing = false
                pairError = failureMessage(error)
            }
        }
    }

    private var deviceName: String { macModelName(productName: Self.productName(), hwModel: Self.hwModel()) }

    private static func productName() -> String? {
        let entry = IORegistryEntryFromPath(kIOMainPortDefault, "IODeviceTree:/product")
        guard entry != 0 else { return nil }
        defer { IOObjectRelease(entry) }
        guard
            let data = IORegistryEntryCreateCFProperty(entry, "product-name" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue()
                as? Data
        else { return nil }
        return String(decoding: data, as: UTF8.self).trimmingCharacters(in: CharacterSet(charactersIn: "\0").union(.whitespaces))
    }

    private static func hwModel() -> String? {
        var size = 0
        guard sysctlbyname("hw.model", nil, &size, nil, 0) == 0, size > 0 else { return nil }
        var buf = [UInt8](repeating: 0, count: size)
        guard sysctlbyname("hw.model", &buf, &size, nil, 0) == 0 else { return nil }
        return String(decoding: buf.prefix { $0 != 0 }, as: UTF8.self)
    }

    var signalling = false

    func choose(_ s: Suggestion, accept: Bool) {
        guard !signalling, let token = sameToken() else { return }
        signalling = true
        let gen = session
        Task {
            defer { signalling = false }
            do {
                try await Api(token: token).choice(id: s.id, accept: accept)
                guard gen == session else { return }
                _ = await refresh()
            } catch {
                guard gen == session else { return }
                self.error = failureMessage(error, otherwise: L("Couldn't save that"))
            }
        }
    }

    func removeFromToday(_ item: DayPlan.Item) {
        guard day?.items.contains(where: { $0.key == item.key }) == true, let token = sameToken() else { return }
        removeFailed = nil
        removedAt = day?.items.firstIndex { $0.key == item.key } ?? 0
        removedBefore = day.flatMap { $0.items.indices.contains(removedAt + 1) ? $0.items[removedAt + 1].key : nil }
        day?.items.removeAll { $0.key == item.key }
        removed = item
        removedTask?.cancel()
        removedTask = Task {
            try? await Task.sleep(for: .seconds(6))
            if !Task.isCancelled { removed = nil }
        }
        let at = removedAt
        let date = day?.date
        Task {
            if let message = await send(CardAction(id: "skipped", label: "", trip: item.key), token: token, showingError: false) {
                if removed?.key == item.key {
                    removed = nil
                    removedTask?.cancel()
                }
                if day?.date == date, day?.items.contains(where: { $0.key == item.key }) == false {
                    day?.items.insert(item, at: min(at, day?.items.count ?? 0))
                }
                removeFailed = (item.key, message)
                removeFailedTask?.cancel()
                removeFailedTask = Task {
                    try? await Task.sleep(for: .seconds(6))
                    if !Task.isCancelled { removeFailed = nil }
                }
            }
        }
    }

    func undoRemove() {
        guard let item = removed, let token = sameToken() else { return }
        removed = nil
        removedTask?.cancel()
        Task { await send(CardAction(id: "reset", label: "", trip: item.key), token: token) }
    }

    func step(_ step: NextAnswer.Step, to: StepTarget?, dir: StepDirection?) {
        guard !signalling, let token = sameToken() else { return }
        signalling = true
        dropSecond()
        let t = target
        Task {
            defer { signalling = false }
            if t == .plan {
                await send(token: token) { try await $0.step(trip: step.trip, to: to, dir: dir) }
            } else {
                let gen = session
                do {
                    _ = try await Api(token: token).step(trip: step.trip, to: to, dir: dir)
                    guard gen == session else { return }
                    _ = await refresh()
                } catch {
                    guard gen == session else { return }
                    self.error = failureMessage(error, otherwise: L("Offline"))
                }
            }
        }
    }

    @discardableResult
    private func send(_ action: CardAction, token: String, showingError: Bool = true) async -> String? {
        await send(token: token, showingError: showingError) { try await $0.signal(action) }
    }

    @discardableResult
    private func send(token: String, showingError: Bool = true, _ request: (Api) async throws -> NextAnswer) async -> String? {
        let gen = session
        dropSecond()
        do {
            let api = Api(token: token)
            let a = try await request(api)
            guard gen == session else { return nil }
            took(a, from: Here(nil), token: token, answersAButton: true)
            updated = ServerClock.now
            error = nil
            await askDay(api, Here(nil)).value
            return nil
        } catch {
            guard gen == session else { return nil }
            let message = failureMessage(error, otherwise: L("Offline"))
            if showingError { self.error = message }
            return message
        }
    }

    func signal(_ action: CardAction) {
        if action.id == "skipped", let item = day?.items.first(where: { $0.key == action.trip && $0.removable == true }) {
            removeFromToday(item)
            return
        }
        guard !signalling, let token = sameToken() else { return }
        signalling = true
        Task {
            defer { signalling = false }
            await send(action, token: token)
        }
    }

    private(set) var startingAnon = false
    var signedInOrStarting: Bool { paired || startingAnon }
    private(set) var newAccount: NewAccount?

    func takeNewAccount() -> NewAccount? {
        defer { newAccount = nil }
        return newAccount
    }

    func startWithoutEmail() {
        guard !startingAnon else { return }
        Marks.starting(popoverOpen: popoverOpen, paired: paired)
        Marks.began(.startAccountReady)
        startingAnon = true
        if !paired { forgetMarks() }
        signInError = nil
        signedOutReason = nil
        Task {
            defer { startingAnon = false }
            do {
                let made = try await Api(token: nil).anon(name: deviceName)
                guard TokenStore.write(made.token) else {
                    notStarted()
                    signInError = L("Couldn't save the sign-in on this Mac. Check that there's enough disk space, then try again.")
                    return
                }
                Marks.ended(.startAccountReady)
                forgetAccount()
                newAccount = made
                if let profile = made.profile { followLang(profile, Api(token: made.token)) }
                anonymous = true
                needsSetup = true
                paired = true
                if locator.undecided { locator.ask() }
                kick()
            } catch {
                notStarted()
                signInError = failureMessage(error)
            }
        }
    }

    private func notStarted() {
        Marks.gaveUp(.onboardingFirstCard, .startAccountReady)
        target = .plan
        showNearby = false
    }

    func deleteAnonymousAccount(askedIn asked: Int? = nil) {
        guard asked == nil || asked == session, let token = sameToken() else { return }
        Task {
            do {
                try await Api(token: token).deleteAccount()
                guard currentToken() == token else { return }
                TokenStore.write(nil)
                clearLocal()
            } catch {
                self.error = failureMessage(error)
            }
        }
    }

    func addPlace(code: String, label: String) {
        if added.contains(where: { $0.code == code }) || places.contains(where: { $0.label.caseInsensitiveCompare(label) == .orderedSame })
        {
            return
        }
        added = Array(([AddedPlace(code: code, label: label)] + added).prefix(Self.maxAdded))
    }

    func removeAdded(_ p: AddedPlace) {
        added.removeAll { $0.code == p.code }
        if case .code(let c, _) = target, c == p.code { select(.plan) }
    }

    func goLater(atMin: Int) async -> String? {
        guard let token = sameToken(), target != .plan else { return nil }
        let gen = session
        dropSecond()
        let here = Here(locator.useKnown())
        do {
            let api = Api(token: token)
            let a = try await api.once(target, atMin: atMin, lat: here.lat, lon: here.lon, acc: here.acc)
            guard gen == session else { return nil }
            took(a, from: here, token: token)
            updated = ServerClock.now
            select(.plan)
            await askDay(api, here).value
            return nil
        } catch {
            guard gen == session else { return nil }
            return failureMessage(error, otherwise: L("Couldn't add it. Check your connection."))
        }
    }

    func signIn(email: String) {
        signingIn = true
        Marks.startFailed()
        signInError = nil
        signedOutReason = nil
        signInTask?.cancel()
        signInTask = Task {
            do {
                let before = session
                let token = heldToken()
                if session != before { kick() }
                anonToken = anonymous ? token : nil
                let r = try await Api(token: anonToken).signInStart(email: email, name: deviceName)
                if Task.isCancelled { return }
                signingIn = false
                signInRequest = r
                signInWaiting = (email, r.match)
                await pollSignIn(r)
            } catch {
                if Task.isCancelled { return }
                signingIn = false
                anonToken = nil
                signInError = failureMessage(error)
            }
        }
    }

    func enterCode(_ code: String) {
        guard let r = signInRequest, !signingIn else { return }
        signingIn = true
        Marks.starting(popoverOpen: popoverOpen, paired: paired)
        signInError = nil
        Task {
            do {
                let p = try await Api(token: nil).signInCode(r, code: code)
                signingIn = false
                guard signInRequest == r else { return }
                if p.status == "approved" {
                    signInTask?.cancel()
                    signedIn(p)
                } else {
                    Marks.startFailed()
                }
            } catch {
                Marks.startFailed()
                signingIn = false
                guard signInRequest == r else { return }
                signInError = failureMessage(error)
                if let e = error as? ApiError, e.state == "denied" || e.state == "expired" {
                    signInTask?.cancel()
                    signInRequest = nil
                    signInWaiting = nil
                    anonToken = nil
                }
            }
        }
    }

    private func signedIn(_ p: SignInPoll) {
        signInRequest = nil
        if p.outcome == "choose", let token = p.token, anonToken != nil {
            signInWaiting = nil
            chooseSetup = (token, p.email ?? "")
            return
        }
        finishSignIn(p)
    }

    func keepSetup(mac: Bool) {
        guard let c = chooseSetup, !signingIn else { return }
        let anon = anonToken
        signInError = nil
        signingIn = true
        Task {
            defer { signingIn = false }
            if let anon {
                do {
                    try await Api(token: c.token).merge(anon: anon, keepDevice: mac)
                } catch let e as ApiError where e.status == 400 {
                } catch {
                    signInError = failureMessage(error)
                    return
                }
            }
            chooseSetup = nil
            finishSignIn(SignInPoll(status: "approved", token: c.token, email: c.email, outcome: "signed-in"))
        }
    }

    private func finishSignIn(_ p: SignInPoll) {
        let joins = paired && anonToken != nil
        anonToken = nil
        signInWaiting = nil
        guard let token = p.token else {
            Marks.startFailed()
            signInError = L("That sign-in was already used. Send a new one.")
            return
        }
        guard TokenStore.write(token) else {
            Marks.startFailed()
            signInError = L("Couldn't save the sign-in on this Mac. Check that there's enough disk space, then try again.")
            return
        }
        if joins { forgetAccount() } else { startOver() }
        needsSetup = p.outcome == "created"
        anonymous = false
        paired = true
        if locator.undecided { locator.ask() }
        kick()
    }

    func cancelSignIn() {
        Marks.startFailed()
        signInRequest = nil
        signInTask?.cancel()
        signInWaiting = nil
        signingIn = false
        anonToken = nil
    }

    private func pollSignIn(_ r: SignInRequest) async {
        let until = Date().addingTimeInterval(15 * 60)
        while Date() < until {
            try? await Task.sleep(for: .seconds(3))
            if Task.isCancelled || signInRequest != r { return }
            let p = try? await Api(token: nil).signInPoll(r)
            if Task.isCancelled || signInRequest != r { return }
            guard let p else { continue }
            switch p.status {
            case "pending":
                continue
            case "approved":
                signedIn(p)
                return
            case "denied":
                signInRequest = nil
                signInWaiting = nil
                anonToken = nil
                signInError = L("The sign-in was cancelled from the email. If that was you, send a new one.")
                return
            default:
                signInRequest = nil
                signInWaiting = nil
                anonToken = nil
                signInError = L("That request expired. Send a new one.")
                return
            }
        }
        guard signInRequest == r else { return }
        signInRequest = nil
        signInWaiting = nil
        anonToken = nil
        signInError = L("That request expired. Send a new one.")
    }

    func unpair(askedIn asked: Int? = nil) {
        let before = asked ?? session
        let token = currentToken()
        guard session == before else { return }
        stop()
        TokenStore.write(nil)
        clearLocal()
        Task { try? await Api(token: token).logout() }
    }

    private var lastToken: String?

    private func heldToken() -> String? {
        guard let token = TokenStore.read() else { return nil }
        if let lastToken, lastToken != token { startOver() }
        lastToken = token
        return token
    }

    private func startOver() {
        log.notice("another account; starting over")
        forgetAccount()
        Kept.clear()
        forgetMarks()
        target = .plan
    }

    private func forgetMarks() {
        LeaveNotifier.shared.forgetTrip()
        needsSetup = false
        anonymous = false
        added = []
    }

    func currentToken() -> String? {
        let before = session
        let token = heldToken()
        if paired, session != before || token == nil { kick(waiting: popoverOpen) }
        return token
    }

    private func sameToken() -> String? {
        let before = session
        let token = currentToken()
        return session == before ? token : nil
    }

    private func clearLocal() {
        forgetAccount()
        forgetMarks()
        Marks.leftOff()
        signedOutReason = nil
        updateRequired = false
        signInTask?.cancel()
        signInRequest = nil
        signInWaiting = nil
        signingIn = false
        chooseSetup = nil
        anonToken = nil
        paired = false
        target = .plan
        showNearby = false
    }

    func forgetAccount() {
        session += 1
        lastToken = nil
        rerun = nil
        dropSecond()
        langSynced = false
        newAccount = nil
        Clock.pref = "auto"
        answers = [:]
        planFrom = nil
        places = []
        if case .place = target { target = .plan }
        planFetched = nil
        planKept = false
        updated = nil
        nearby = nil
        day = nil
        dayFailed = false
        dayKept = false
        dayFetched = nil
        dayFrom = nil
        dayWaiting = nil
        dayAhead = nil
        dayPlace = nil
        dayFailures = 0
        listIsForElsewhere = false
        removed = nil
        removedTask?.cancel()
        removeFailed = nil
        reporting = false
        reported = nil
        error = nil
        answerError = nil
        notSaved = nil
        LeaveNotifier.shared.clearLeave()
    }

    func openLocationSettings() {
        NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices")!)
    }

    private func checkForUpdate() {
        let d = UserDefaults.standard
        let current = Api.version ?? "0"
        let check = Self.updateCheck(
            cached: d.string(forKey: "latestVersion"), checkedAt: d.double(forKey: "updateCheckedAt"), current: current,
            now: Date().timeIntervalSince1970)
        update = check.update
        guard check.fetch else { return }
        Task {
            guard let v = try? await Api(token: nil).latestVersion() else { return }
            d.set(Date().timeIntervalSince1970, forKey: "updateCheckedAt")
            d.set(v, forKey: "latestVersion")
            update = isNewer(v, than: current) ? v : nil
        }
    }

    nonisolated static func updateCheck(cached: String?, checkedAt: Double, current: String, now: Double) -> (update: String?, fetch: Bool)
    {
        (cached.flatMap { isNewer($0, than: current) ? $0 : nil }, now - checkedAt > 86_400)
    }

    func askLocation() { locator.ask() }

    func whereAmI() async -> CLLocation? {
        let here = Here(await locator.current(maxAge: 120))
        return here.rough ? nil : here.fix
    }

    var wantsSetup: Bool { paired && (needsSetup || plan?.card?.kind == "setup") }

    func startReport() {
        reported = showNearby ? nil : shown?.raw
        reportFromNus = !showNearby && shown?.card?.fromNus == true
        reportReasons = showNearby ? nil : shown?.card?.reasons
        reportSentLine = shown?.card?.line
        reportReason = nil
        reportNote = ""
        reportResult = nil
        reportSent = false
        reporting = true
    }

    func cancelReport() {
        reporting = false
        reportResult = nil
    }

    func sendReport() {
        let note = reportNote.trimmingCharacters(in: .whitespacesAndNewlines)
        guard reportReason != nil || !note.isEmpty, let token = sameToken() else { return }
        let reason = reportReason
        reportSending = true
        Task {
            defer { reportSending = false }
            do {
                try await Api(token: token).report(reason: reason, note: note, answer: reported)
                reporting = false
                reportSent = true
                reportClear?.cancel()
                reportClear = Task {
                    try? await Task.sleep(for: .seconds(6))
                    if !Task.isCancelled { reportSent = false }
                }
            } catch {
                reportResult = failureMessage(error, otherwise: L("Couldn't reach terminus. Try again in a moment."))
            }
        }
    }

    func select(_ t: Target) {
        if t != target { reportSent = false }
        if popoverOpen, showNearby || t != target { Marks.began(.tabSwitch, .cardSettled) }
        target = t
        showNearby = false
        kick()
    }

    func goSomewhere(code: String, label: String) {
        if let fav = places.first(where: { $0.label.caseInsensitiveCompare(label) == .orderedSame }) {
            select(.place(key: fav.key))
            return
        }
        addPlace(code: code, label: label)
        select(.code(code, label: label))
    }

    func selectNearby() {
        if popoverOpen, !showNearby { Marks.began(.tabSwitch, .cardSettled) }
        showNearby = true
        kick()
    }

    func loadDestinations() {
        guard destinations.isEmpty else { return }
        Task {
            let copy = try? await CampusStore.shared.load(self, token: currentToken()) { [weak self] in
                if let d = $0.destinations { self?.destinations = d }
            }
            destinations = copy?.destinations ?? []
        }
    }

    private var langSynced = false
    private func syncLang(_ api: Api) async {
        let gen = session
        guard !langSynced, let data = try? await api.profile(), gen == session,
            let p = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        else { return }
        followLang(p, api)
    }

    private func followLang(_ profile: [String: Any], _ api: Api) {
        langSynced = true
        guard let mine = Lang.followAccount(profile["lang"] as? String ?? "auto") else { return }
        Task { _ = try? await api.changeProfile { $0["lang"] = mine } }
    }

    func setupDone() async {
        dayFetched = nil
        await refresh()
    }

    func setLang(_ pref: String, then restart: @escaping @MainActor () -> Void = Lang.relaunch) {
        Lang.set(pref)
        Lang.noteAccount(pref)
        let token = sameToken()
        Task {
            if let token { _ = try? await Api(token: token).changeProfile { $0["lang"] = pref } }
            restart()
        }
    }

    enum Fetch { case done, failed, skipped }

    func start(waiting: Bool = false) {
        loop?.cancel()
        flight?.looped = false
        unhurried?.cancel()
        dropSecond()
        loop = Task {
            var waiting = waiting
            while !Task.isCancelled {
                var result = Fetch.skipped
                if !paused && paired {
                    if online {
                        result = await refresh(looped: true, waiting: waiting)
                        waiting = false
                    } else if error == nil {
                        error = L("Offline")
                    }
                    switch result {
                    case .done: LeaveNotifier.shared.confirmed(plan)
                    case .failed: LeaveNotifier.shared.unconfirmed(since: lastChecked)
                    case .skipped: if !online { LeaveNotifier.shared.unconfirmed(since: lastChecked) }
                    }
                }
                try? await Task.sleep(for: .seconds(nextDelay(failed: result == .failed)))
            }
        }
    }

    static let mapAheadS: TimeInterval = 10
    @ObservationIgnored private var mapAhead: Task<Void, Never>?
    @ObservationIgnored private var mapAsked = false

    private func fetchMapSoon() {
        guard !isSnapshot, !Bench.on, !mapAsked, mapAhead == nil else { return }
        mapAhead = Task {
            try? await Task.sleep(for: .seconds(Self.mapAheadS))
            mapAhead = nil
            guard mayFetchMap(lowPower: ProcessInfo.processInfo.isLowPowerModeEnabled) else { return }
            await fetchMapAhead()
        }
    }

    func mayFetchMap(lowPower: Bool) -> Bool {
        paired && !needsSetup && !planKept && plan != nil && error == nil && !paused && online && !lowPower && flight == nil
            && dayOnItsWay == nil
    }

    func fetchMapAhead() async {
        mapAsked = true
        let dark = NSApp.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
        await MapFiles.keepAhead(dark: dark, zh: Lang.zh)
    }

    private var lastChecked: Date? { planKept ? nil : updated }
    private var failures = 0
    private var serverWait: TimeInterval?

    private func nextDelay(failed: Bool) -> TimeInterval {
        failures = failed ? failures + 1 : 0
        return Self.nextDelay(
            failures: failures, popoverOpen: popoverOpen, resting: resting, plan: plan, now: ServerClock.now,
            updateRequired: updateRequired, serverWait: serverWait, lowPower: ProcessInfo.processInfo.isLowPowerModeEnabled
        )
    }

    nonisolated static func nextDelay(
        failures: Int, popoverOpen: Bool, resting: Bool, plan: NextAnswer?, now: Date,
        updateRequired: Bool = false, serverWait: TimeInterval? = nil, lowPower: Bool = false
    ) -> TimeInterval {
        if updateRequired { return Outdated.holdS }
        let floor = failures > 0 ? serverWait.map(Quiet.cap) ?? 0 : 0
        if failures > 0 && failures <= 3 { return max([5, 15, 45][failures - 1], floor) }
        var d: TimeInterval = (popoverOpen ? 30 : resting ? 600 : 300) * (lowPower ? 2 : 1)
        for mark in [plan?.departure?.addingTimeInterval(31), plan?.planChanges, plan?.nextChange].compactMap({ $0 }) where mark > now {
            d = min(d, mark.timeIntervalSince(now))
        }
        return max(d, lowPower ? 60 : 30, floor)
    }

    func stop() { loop?.cancel() }

    private func kick(waiting: Bool = true) { start(waiting: waiting) }

    func mapRefused() {
        guard paired, !updateRequired else { return }
        kick(waiting: popoverOpen)
    }

    var planFetched: Date?
    static let planReuseS: TimeInterval = 300

    func planDue(at now: Date, local: Date = Date()) -> Bool {
        guard let plan, let fetched = planFetched, local.timeIntervalSince(fetched) < Self.planReuseS else { return true }
        let marks = [plan.departure?.addingTimeInterval(31), plan.planChanges, plan.nextChange, plan.staleAt].compactMap { $0 }
        return marks.contains { $0 <= now }
    }

    func wantsFix(at now: Date) -> Bool {
        guard !popoverOpen, resting, let plan else { return true }
        let marks = [plan.planChanges, plan.nextChange, plan.staleAt].compactMap { $0 }
        return marks.contains { $0 <= now }
    }

    struct Flight {
        static let longestS: TimeInterval = 10

        let target: Target
        let nearby: Bool
        var looped: Bool
        let at: Date
        var here: Here?

        func answers(_ target: Target, nearby: Bool, now: Date) -> Bool {
            looped && self.target == target && self.nearby == nearby && (0..<Self.longestS).contains(now.timeIntervalSince(at))
        }
    }

    private var answerOnItsWay: Bool { flight?.answers(target, nearby: showNearby, now: Date()) ?? false }

    @discardableResult
    func refresh(looped: Bool = false, waiting: Bool = true) async -> Fetch {
        let before = session
        guard let token = heldToken() else {
            if !TokenStore.exists, !startingAnon {
                log.notice("no token; showing pairing")
                Kept.clear()
                if paired { clearLocal() } else { Marks.leftOff() }
            }
            return .skipped
        }
        guard flight == nil else {
            if session != before { unhurried?.cancel() }
            if waiting, session == before, flight?.here == nil, answerOnItsWay { hurry() } else { rerun = waiting || rerun == true }
            return .skipped
        }
        dropSecond()
        var mine = Flight(target: target, nearby: showNearby, looped: looped, at: Date())
        flight = mine
        defer { land() }
        log.debug("refreshing against \(Api.base, privacy: .public)")
        let api = Api(token: token)
        if !langSynced { Task { await syncLang(api) } }
        let located = waiting || wantsFix(at: ServerClock.now)
        let gen = session
        let here = await whereToAskFrom(waiting: waiting, located: located, nearby: mine.nearby)
        guard !Task.isCancelled, gen == session else { return .skipped }
        mine.here = here
        flight?.here = here
        if finding { finding = here.rough }
        let result = await ask(api, mine, here, located: located)
        if result == .done, let seeking {
            follow(mine, here, seeking, api)
        } else {
            dropSecond()
            if result == .done { Marks.shown(.cardSettled) }
        }
        return result
    }

    private func land() {
        flight = nil
        settleDay()
        guard let waiting = rerun else { return }
        rerun = nil
        Task { await self.refresh(waiting: waiting) }
    }

    private func whereToAskFrom(waiting: Bool, located: Bool, nearby: Bool) async -> Here {
        guard located else { return Here(nil) }
        guard waiting else {
            let wait = Task { await locator.current(maxAge: popoverOpen ? Self.popoverFixS : Here.knownS) }
            unhurried = wait
            defer { unhurried = nil }
            let fix = await wait.value
            return Here(wait.isCancelled && popoverOpen ? locator.useKnown() : fix)
        }
        let known = locator.useKnown()
        seekNewFix(from: known)
        if nearby, known == nil { return Here(await locator.newFix(within: locator.nearbyS)) }
        return Here(known)
    }

    private func seekNewFix(from known: CLLocation?) {
        guard locator.authorized, seeking == nil, Here.needsNewFix(known) else { return }
        finding = Here(known).rough
        seeking = Task { await locator.newFix() }
    }

    private func hurry() {
        seekNewFix(from: flight?.here.map(\.fix) ?? locator.known)
        unhurried?.cancel()
    }

    private func dropSecond() {
        following?.cancel()
        following = nil
        seeking?.cancel()
        seeking = nil
        if finding { finding = false }
    }

    private func follow(_ first: Flight, _ sent: Here, _ seeking: Task<CLLocation?, Never>, _ api: Api) {
        following = Task {
            let new = await seeking.value
            guard !Task.isCancelled else { return }
            let onPlan = !first.nearby && first.target == .plan
            let onScreen = popoverOpen || onPlan
            var askedForList = dayFetched.map { $0 >= first.at } ?? false
            if sent.isMoved(by: new), onScreen, flight == nil {
                let second = Flight(target: first.target, nearby: first.nearby, looped: false, at: Date())
                flight = second
                defer { land() }
                if onPlan { askDay(api, Here(new)) }
                askedForList = askedForList || onPlan
                _ = await ask(api, second, Here(new), located: true, second: true)
                guard !Task.isCancelled else { return }
            }
            if flight == nil, !askedForList, dayDue { askDay(api, planFrom ?? sent) }
            self.seeking = nil
            finding = false
            Marks.shown(.cardSettled)
        }
    }

    private func ask(_ api: Api, _ mine: Flight, _ here: Here, located: Bool, second: Bool = false) async -> Fetch {
        let gen = session
        let (lat, lon, acc) = (here.lat, here.lon, here.acc)
        loading = true
        defer { loading = false }
        do {
            let onPlan = !mine.nearby && mine.target == .plan
            if mine.nearby {
                let n = try await api.nearby(lat: lat, lon: lon, acc: acc)
                guard gen == session else { return .skipped }
                nearby = n
            } else if mine.target != .plan {
                let a = try await api.next(mine.target, lat: lat, lon: lon, acc: acc)
                guard gen == session else { return .skipped }
                otherAnswers[mine.target] = a
            }
            let holdsDay = second || (here.rough && seeking != nil)
            let asksPlan = onPlan || (!second && planDue(at: ServerClock.now))
            let listFrom = asksPlan ? here : planFrom ?? here
            let behind = dayBehind(listFrom)
            let dayToo = !holdsDay && onPlan && error == nil && (dayDue || behind)
            if dayToo { askDay(api, here) }
            if asksPlan {
                let p = try await api.next(.plan, lat: lat, lon: lon, acc: acc)
                guard gen == session else { return .skipped }
                if let token = api.token { took(p, from: here, token: token) }
                Marks.shown(.launchFreshCard)
                let newPlaces = p.places ?? []
                if newPlaces != places { places = newPlaces }
                if case .place(let key) = target, !places.contains(where: { $0.key == key }) { target = .plan }
                if !located && p.mode != "rest" { rerun = rerun ?? false }
            }
            if error != nil { error = nil }
            if answerError != nil { answerError = nil }
            if updateRequired { updateRequired = false }
            serverWait = nil
            updated = ServerClock.now
            catchUpClock()
            if !holdsDay, !dayToo, dayDue || behind { askDay(api, listFrom) }
            return .done
        } catch  where gen != session {
            return .skipped
        } catch let e as ApiError where e.status == 401 && TokenStore.read() != api.token {
            return .skipped
        } catch let e as ApiError where e.status == 401 {
            if anonymous && (signInRequest != nil || chooseSetup != nil) { return .failed }
            let reason =
                anonymous
                ? L("This Mac's setup was removed after a long time unused. Start again or sign in.")
                : L("This Mac was signed out of your account. Sign in again to carry on.")
            TokenStore.write(nil)
            clearLocal()
            signedOutReason = reason
            return .skipped
        } catch let e as ApiError where e.updateRequired {
            log.notice("426: this version is too old for the server")
            updateRequired = true
            error = nil
            answerError = L("Update terminus to continue")
            return .failed
        } catch  where second {
            return .skipped
        } catch let e as ApiError {
            log.error("api error \(e.status): \(e.message, privacy: .public)")
            serverWait = e.retryAfter
            error = e.message
            answerError = e.message
            return .failed
        } catch is DecodingError {
            error = update != nil ? L("Update terminus to continue") : L("terminus sent something this version can't read.")
            answerError = error
            return .failed
        } catch {
            if Task.isCancelled || (error as? URLError)?.code == .cancelled { return .skipped }
            log.error("refresh failed: \(error.localizedDescription, privacy: .public)")
            self.error = L("Offline")
            answerError = self.error
            return .failed
        }
    }

    private var dayAsking: (session: Int, task: Task<Void, Never>)?
    private var dayOnItsWay: Task<Void, Never>? { dayAsking.flatMap { $0.session == session ? $0.task : nil } }

    private var dayDue: Bool {
        guard dayOnItsWay == nil else { return false }
        let age = dayFetched.map { Date().timeIntervalSince($0) } ?? .infinity
        if dayFailures > 0 { return age >= Self.dayRetryS[min(dayFailures, Self.dayRetryS.count) - 1] }
        return (popoverOpen && age > 120) || age > 3600 || day?.date != OfflineDay.sgtDate(ServerClock.now)
    }

    private static let dayRetryS: [TimeInterval] = [0, 60, 120]

    private func dayBehind(_ here: Here) -> Bool { !here.rough && dayFrom?.rough == true }

    @discardableResult
    private func askDay(_ api: Api, _ here: Here) -> Task<Void, Never> {
        let gen = session
        dayAsking?.task.cancel()
        dayWaiting = nil
        dayFetched = Date()
        dayFrom = here
        let task = Task {
            let d = try? await api.day(lat: here.lat, lon: here.lon, acc: here.acc)
            guard gen == session, !Task.isCancelled else { return }
            dayAsking = nil
            guard let d, let token = api.token else {
                dayFailed = true
                dayFailures += 1
                if let dayPlace, let planFrom, !planAnswersAButton, !dayPlace.isNear(planFrom) { listIsForElsewhere = true }
                return
            }
            dayWaiting = (d, here, token)
            settleDay()
        }
        dayAsking = (gen, task)
        return task
    }

    private func settleDay() {
        if dayWaiting == nil, let ahead = dayAhead, planFrom?.isNear(ahead.from) == true {
            dayAhead = nil
            if Date().timeIntervalSince(ahead.at) < Self.popoverFixS {
                dayAsking?.task.cancel()
                dayAsking = nil
                dayWaiting = (ahead.day, ahead.from, ahead.token)
                dayFrom = ahead.from
            }
        }
        guard let (list, from, token) = dayWaiting else { return }
        if cardAgrees(with: from) {
            dayWaiting = nil
            took(list, from: from, token: token)
        } else if flight == nil, today == nil, let planFrom {
            askDay(Api(token: token), planFrom)
            dayAhead = (list, from, token, Date())
        }
    }

    private func cardAgrees(with list: Here) -> Bool {
        guard plan != nil else { return true }
        guard let planFrom else { return today == nil }
        return planFrom.isNear(list)
    }

    private var flight: Flight?
    private static let popoverFixS: TimeInterval = 120
    private var rerun: Bool?
    private var unhurried: Task<CLLocation?, Never>?
    private var seeking: Task<CLLocation?, Never>?
    private var following: Task<Void, Never>?

    private func observeSleep() {
        let ws = NSWorkspace.shared.notificationCenter
        let dist = DistributedNotificationCenter.default()
        let events: [(NotificationCenter, Notification.Name, Pause, Bool)] = [
            (ws, NSWorkspace.willSleepNotification, .sleep, true),
            (ws, NSWorkspace.didWakeNotification, .sleep, false),
            (ws, NSWorkspace.screensDidSleepNotification, .screens, true),
            (ws, NSWorkspace.screensDidWakeNotification, .screens, false),
            (dist, .init("com.apple.screenIsLocked"), .lock, true),
            (dist, .init("com.apple.screenIsUnlocked"), .lock, false),
        ]
        for (center, name, flag, on) in events {
            center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.set(flag, on) }
            }
        }
    }

    private enum Pause { case sleep, screens, lock }

    private func set(_ flag: Pause, _ on: Bool) {
        let was = paused
        switch flag {
        case .sleep: asleep = on
        case .screens: screensAsleep = on
        case .lock: locked = on
        }
        if !on && flag != .lock { locked = Self.screenLocked() }
        if paused {
            Marks.paused()
            resumeTask?.cancel()
            LeaveNotifier.shared.unconfirmed(since: lastChecked)
        } else if was {
            catchUpClock()
            resumeTask?.cancel()
            resumeTask = Task {
                try? await Task.sleep(for: .seconds(2))
                guard !Task.isCancelled, !paused else { return }
                catchUpClock()
                kick(waiting: popoverOpen)
            }
        }
    }

    private static func screenLocked() -> Bool {
        (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool ?? false
    }

    private let pathMonitor = NWPathMonitor()
    private(set) var online = true

    private func observeNetwork() {
        pathMonitor.pathUpdateHandler = { [weak self] path in
            let up = path.status == .satisfied
            Timings.on(path)
            Task { @MainActor in
                guard let self else { return }
                if up && !self.online { self.kick(waiting: self.popoverOpen) }
                self.online = up
            }
        }
        pathMonitor.start(queue: .global(qos: .utility))
    }
}

func macModelName(productName: String?, hwModel: String?) -> String {
    if let p = productName?.trimmingCharacters(in: .whitespaces), !p.isEmpty { return String(p.prefix(40)) }
    let families: [(String, String)] = [
        ("MacBookPro", "MacBook Pro"), ("MacBookAir", "MacBook Air"), ("MacBook", "MacBook"), ("Macmini", "Mac mini"),
        ("MacPro", "Mac Pro"), ("iMacPro", "iMac Pro"), ("iMac", "iMac"),
    ]
    let model = hwModel ?? ""
    return families.sorted { $0.0.count > $1.0.count }.first { model.hasPrefix($0.0) }?.1 ?? "Mac"
}
