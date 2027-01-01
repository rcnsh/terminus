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
    private(set) var session = 0
    var updateRequired = false

    var wasRemoved = AppData.settings.bool(forKey: "wasRemoved") {
        didSet { AppData.settings.set(wasRemoved, forKey: "wasRemoved") }
    }
    var signedOutReason: String? {
        wasRemoved ? L("This Mac is no longer paired. It was removed on another device, or not used for 150 days.") : nil
    }
    var needsSetup = AppData.settings.bool(forKey: "needsSetup") {
        didSet { AppData.settings.set(needsSetup, forKey: "needsSetup") }
    }
    var startError: String?
    var stopOnMap: String?

    struct PairQuestion: Equatable {
        let code: String
        let name: String
    }
    private(set) var pairPage = false
    private(set) var pairing = false
    private var checking: String?
    private var checks = 0
    var pairBusy: Bool { pairing || checking != nil }
    var pairError: String?
    var alreadyPaired = false
    var pairQuestion: PairQuestion?

    private(set) var leaving = false
    var leaveError: String?
    private var leaveUnheard = false { didSet { lostNotes += 1 } }
    private var lostNotes = 0

    struct AddedPlace: Codable, Hashable {
        let code: String
        let label: String
    }
    static let maxAdded = 5
    var added: [AddedPlace] =
        (AppData.settings.data(forKey: "addedPlaces")).flatMap { try? JSONDecoder().decode([AddedPlace].self, from: $0) } ?? []
    {
        didSet { AppData.settings.set(try? JSONEncoder().encode(added), forKey: "addedPlaces") }
    }

    private(set) var plan: NextAnswer? {
        didSet {
            if let h12 = plan?.card?.h12, h12 != oldValue?.card?.h12 { Clock.answered = h12 }
            restartClock()
        }
    }
    private(set) var planKept = false
    private var otherAnswers: [Target: NextAnswer] = [:] { didSet { restartClock() } }
    var target: Target = .plan {
        didSet {
            if target != oldValue {
                searchError = nil
                if oldValue.isSearch { otherAnswers[oldValue] = nil }
            }
            catchUpClock()
            restartClock()
        }
    }
    var searchError: String?

    enum Picking { case to, from, newFrom }
    var picking: Picking?
    var draftFrom: TripEnd?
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
    var nearHome: NearHome?
    var loading = false
    var places: [Place] = []
    var destinations: [Destination] = []

    var error: String? { didSet { failedOn = nil } }
    var answerError: String?
    private var failedOn: Target?
    private var saysFailure: Bool { failedOn.map { $0 == target } ?? true }
    var problem: String? { saysFailure ? error : nil }
    var answerProblem: String? { saysFailure ? answerError : nil }
    var notSaved: String?
    var updated: Date?

    private var todayState = TodayState(unansweredUndo: .stands)
    var day: DayPlan? {
        get { todayState.day }
        set { todayState.day = newValue }
    }
    var dayFetched: Date?
    private var dayFrom: Here?
    private var dayWaiting: (day: DayPlan, from: Here, token: String, asked: Int)?
    private var dayAhead: (day: DayPlan, from: Here, token: String, asked: Int, at: Date)?
    private var planFrom: Here?
    private var planAnswersAButton = false
    private var dayPlace: Here?
    private var dayFailures = 0
    private var listIsForElsewhere = false
    private var dayFailed = false
    private var dayKept = false
    var removed: [TodayState.Removed] { today == nil ? [] : todayState.removed.filter { $0.until.map { $0 > clock } ?? true } }
    private(set) var skipped: Skipped?
    private var newestSkip = 0
    var removeFailed: (key: String, message: String)?
    private var takenRows: [String: (date: String?, row: [String: Any])] = [:]
    private var removeFailedTask: Task<Void, Never>?

    private(set) var leaveAlerts = LeaveNotifier.shared.enabled

    var settingsPane: SettingsPane?

    var reporting = false
    var reportReason: String?
    var reportFromNus = false
    var reportReasons: [String]?
    var reportNote = ""
    var reportContact = ""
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
                (notSaved, placeFailed) = (nil, nil)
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
        endLeftSessions()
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

    func catchUpClock(at now: Date = ServerClock.now) {
        let aged = [plan, shown].contains { isOld($0, at: now) != isOld($0, at: clock) }
        let nextDay = OfflineDay.sgtDate(now) != OfflineDay.sgtDate(clock)
        let busesChanged = shown?.card?.compare?.nextChange(after: now) != shown?.card?.compare?.nextChange(after: clock)
        let undoEnded = undoEnds.contains { $0 > clock && $0 <= now }
        if let until = skipped?.until, until <= now { skipped = nil }
        if undoEnded || busesChanged || aged || nextDay || listIsOld(at: now) != listIsOld(at: clock)
            || menuTitle(at: now) != menuTitle(at: clock)
        {
            clock = now
        }
    }

    private var undoEnds: [Date] {
        todayState.removed.compactMap(\.until) + [plan, shown].flatMap { $0?.card?.actions?.compactMap(\.ends) ?? [] }
    }

    func untilOld(at now: Date) -> TimeInterval {
        [
            plan?.wentOldAt, shown?.wentOldAt, plan?.goneAt, shown?.goneAt, day?.answeredAt?.addingTimeInterval(Self.listOldS),
            OfflineDay.midnight(after: now), shown?.card?.compare?.nextChange(after: now), undoEnds.filter { $0 > now }.min(),
        ]
        .compactMap { $0?.timeIntervalSince(now) }.filter { $0 > 0 }.map { $0 + 0.1 }.reduce(30, min)
    }

    nonisolated static let listOldS: TimeInterval = 15 * 60

    nonisolated static func isListOld(answeredAt: Date?, at now: Date, under card: NextAnswer?) -> Bool {
        guard let answeredAt, now.timeIntervalSince(answeredAt) < listOldS else { return true }
        guard let card, card.isPast(at: now) else { return false }
        return card.wentOldAt.map { answeredAt < $0 } ?? true
    }

    func listIsOld(at now: Date) -> Bool {
        Self.isListOld(answeredAt: day?.answeredAt, at: now, under: target == .plan ? plan : nil)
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
        guard today.items.isEmpty, removed.isEmpty else { return .rows(today) }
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
        a?.isPast(at: now) ?? false
    }

    func showKept(for token: String? = TokenStore.read(), now: Date? = nil) {
        guard let token else {
            if !TokenStore.exists { startOver() }
            return
        }
        if Kept.isAnotherAccounts(than: token) { startOver() }
        lastToken = token
        let next = Kept.read(.next, as: NextAnswer.self, for: token)
        let list = Kept.read(.day, as: DayPlan.self, for: token)
        guard let skew = next?.skew ?? list?.skew else { return }
        ServerClock.start(skew: skew)
        let now = now ?? ServerClock.now
        clock = now
        if let list {
            var kept = list.body
            kept.answeredAt = list.at
            todayState.start(with: kept)
            dayKept = true
        }
        guard let next else { return }
        guard !next.body.fromEarlierDay(at: now) else { return }
        plan = next.body
        plan?.raw = Kept.rawBody(.next)
        plan?.refreshFailed = next.refreshFailed ?? false
        planKept = true
        places = next.body.places ?? []
        updated = next.at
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

    private func takesPlan(save asked: CardOrder.Place, choosing one: BusChoice? = nil) -> Bool {
        let save = cards.takes(save: asked, on: .plan)
        let isReadBack = save.place == nil && one?.isShown(on: plan) == false
        if save.asksAgain, !isReadBack { askAgain(.plan) }
        return save.place != nil
    }

    private func askAgain(_ t: Target) {
        guard t == .plan || t == target else { return }
        if t == .plan { planFetched = nil }
        Task { await refresh(waiting: false) }
    }

    private func isListForElsewhere(cardFrom here: Here) -> Bool {
        guard !planAnswersAButton else { return listIsForElsewhere }
        guard let dayPlace else { return listIsForElsewhere || (answerError != nil && day != nil && !here.rough) }
        if dayPlace.isNear(here) { return false }
        let itsOwnIsComing = dayOnItsWay != nil && dayFrom?.isNear(here) == true
        return listIsForElsewhere || answerError != nil || dayFailed || itsOwnIsComing
    }

    private func took(_ d: DayPlan, from here: Here, token: String, asked: Int) {
        todayState.show(d, asked: asked)
        endSkip(on: asked)
        dayPlace = here
        listIsForElsewhere = false
        dayFailures = 0
        dayFailed = false
        dayKept = false
        keepDay(for: token)
    }

    private var listDate: String {
        let today = OfflineDay.sgtDate(ServerClock.now)
        return day?.date.map { max($0, today) } ?? today
    }

    private func answered(_ action: CardAction, on date: String, press: Int, for token: String) {
        switch action.id {
        case "skipped": todayState.leaveOut(action.trip, on: date, press: press)
        case "reset":
            holdRow(action.trip, on: date)
            todayState.putBack(action.trip, on: date, press: press)
        case "away": todayState.skipDay(on: date, press: press)
        case "back": todayState.unskipDay()
        default: return
        }
        keepDay(for: token)
    }

    private func readRawDay() {
        if day?.raw == nil { day?.raw = Kept.rawBody(.day) }
    }

    private func holdRow(_ key: String, on date: String?) {
        readRawDay()
        if day?.date == date, let row = DayPlan.row(key, of: day?.raw) {
            takenRows[key] = (date, row)
        } else if takenRows[key]?.date != date {
            takenRows[key] = day?.date == date ? DayPlan.row(key, of: day?.raw, under: "removed").map { (date, $0) } : nil
        }
    }

    private func keepDay(for token: String) {
        readRawDay()
        guard let day, var raw = day.raw else { return }
        let rows = day.items
        for at in rows.indices.reversed() {
            guard let taken = takenRows[rows[at].key], taken.date == day.date, DayPlan.row(rows[at].key, of: raw) == nil else { continue }
            raw = DayPlan.raw(raw, with: taken.row, before: rows.indices.contains(at + 1) ? rows[at + 1].key : nil)
        }
        raw = DayPlan.raw(raw) { todayState.isOut($0, removable: $1) }
        Kept.save(.day, raw, for: token, now: day.answeredAt ?? ServerClock.now)
    }

    func openPairing() {
        forgetPairing()
        pairPage = true
    }

    func closePairing() {
        guard !pairing else { return }
        forgetPairing()
        pairPage = false
    }

    func leavePairing() {
        pairPage = false
        closePairing()
    }

    func codeEdited() {
        guard !pairing else { return }
        forgetPairing()
    }

    private func forgetPairing() {
        checks += 1
        checking = nil
        pairError = nil
        pairQuestion = nil
        alreadyPaired = false
    }

    func checkCode(_ code: String) {
        guard !pairing, !startingAnon, !leaving, code.count == CodeField.length, code != checking else { return }
        forgetPairing()
        let mine = whoPairs()
        guard mine.known else { return }
        checking = code
        let turn = checks
        Task {
            let maker: Result<PairMaker, any Error>
            do { maker = .success(try await Api(token: mine.token).pairCheck(code: code)) } catch { maker = .failure(error) }
            guard turn == checks else { return }
            checking = nil
            switch maker {
            case .success(let m) where m.paired: alreadyPaired = true
            case .success(let m): pairQuestion = PairQuestion(code: code, name: m.name)
            case .failure(let error): pairError = failureMessage(error)
            }
        }
    }

    func pair(_ code: String) {
        guard !pairing, !startingAnon, !leaving else { return }
        forgetPairing()
        let old = whoPairs()
        guard old.known else { return }
        pairing = true
        Marks.starting(popoverOpen: popoverOpen, paired: paired)
        let gen = session
        Task {
            defer { pairing = false }
            do {
                let token = try await Api(token: nil).pair(code: code, name: deviceName, replacing: old.token != nil)
                guard gen == session else { return giveBack(token) }
                var adopted = false
                defer { if !adopted { giveBack(token) } }
                if let previous = old.token {
                    guard TokenStore.keepEnded(token) else {
                        Marks.startFailed()
                        pairError = Self.notKept
                        return
                    }
                    try await Api(token: token).activatePairing()
                    guard gen == session, sameToken() == previous else {
                        if gen == session, pairPage { pairError = Self.notKept }
                        return
                    }
                }
                guard TokenStore.adopt(token, replacing: old.token) else {
                    Marks.startFailed()
                    pairError = Self.notKept
                    return
                }
                adopted = true
                startOver()
                takeUp()
                giveBack(old.token, reason: .replaced)
            } catch {
                Marks.startFailed()
                guard gen == session, pairPage else { return }
                pairError = failureMessage(error)
            }
        }
    }

    private func whoPairs() -> (known: Bool, token: String?) {
        guard paired else { return (true, nil) }
        let before = session
        let token = sameToken()
        if token == nil, session == before { pairError = Self.notKept }
        return (token != nil, token)
    }

    private func takeUp() {
        wasRemoved = false
        pairPage = false
        paired = true
        if locator.undecided { locator.ask() }
        kick()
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

    private var cards = CardOrder()
    var signalling = false
    private(set) var choice: BusChoice?
    private(set) var lostChoice: String?
    var savedTimes: SavedTimes? { .of(link, shown, choice: choice, on: target) }

    func removeFromToday(_ item: DayPlan.Item) {
        guard day?.items.contains(where: { $0.key == item.key }) == true, let token = sameToken(),
            let removal = todayState.remove(item)
        else { return }
        removeFailed = nil
        keepDay(for: token)
        holdRow(item.key, on: removal.date)
        newestSkip = removal.press
        let gen = session
        Task {
            let message = await send(token: token, showingError: false) { api in
                let a = try await api.signal(CardAction(id: "skipped", label: "", trip: item.key))
                if gen == self.session {
                    let until = a.undoEnds(for: item.key)
                    self.todayState.removalTaken(removal, until: until)
                    if self.todayState.stands(removal) {
                        self.say(removedName(item), isOut: item.key, press: removal.press, until: until)
                    }
                }
                return a
            }
            guard gen == session, message != nil else { return }
            let failed = todayState.removalFailed(removal)
            keepDay(for: token)
            if removeFailed?.key == item.key, day?.items.contains(where: { $0.key == item.key }) == true { removeFailed = nil }
            guard let failed, failed.isShown, !failed.wasPutBack, !failed.wasSkippedSince else { return }
            sayFailed(item.key, L("Couldn't remove it. Check your connection."))
        }
    }

    private func sayFailed(_ key: String, _ message: String) {
        removeFailed = (key, message)
        removeFailedTask?.cancel()
        removeFailedTask = Task {
            try? await Task.sleep(for: .seconds(6))
            if !Task.isCancelled { removeFailed = nil }
        }
    }

    private func say(_ name: String, isOut key: String, press: Int, until: Date?) {
        guard press == newestSkip else { return }
        removeFailed = nil
        skipped = Skipped(
            press: press, key: key, text: L("%@ removed from today", name), until: until, card: CardOrder.next(),
            list: todayState.listsAsked)
        restartClock()
    }

    private func forgetSkip(_ key: String) { if skipped?.key == key { skipped = nil } }

    private func endSkip(on list: Int) {
        guard let one = skipped, list > one.list, !removed.contains(where: { $0.id == one.key }) else { return }
        skipped = nil
    }

    func skippedSaid(_ one: Skipped) { if skipped == one { skipped = nil } }

    private(set) var placing: Lesson?
    private(set) var placeFailed: String?

    func place(_ lesson: Lesson, at stop: String) {
        guard placing == nil, let token = sameToken() else { return }
        (placing, placeFailed) = (lesson, nil)
        let gen = session
        Task {
            defer { placing = nil }
            do {
                let isPlaced = try await Api(token: token).place(lesson, at: stop)
                guard gen == session else { return }
                if !isPlaced { placeFailed = L("A class was changed on another device. Check it and try again.") }
                await timetableChanged()
            } catch {
                guard gen == session, !refused(error, token) else { return }
                placeFailed = L("Not saved. %@", failureMessage(error))
            }
        }
    }

    func saved(isUnplacedChanged: Bool) {
        Task { if isUnplacedChanged { await timetableChanged() } else { await refresh(waiting: false) } }
    }

    func timetableChanged() async {
        dayAsking?.task.cancel()
        (dayFetched, dayAsking, dayWaiting, dayAhead) = (nil, nil, nil, nil)
        _ = await refresh(waiting: false)
    }

    private static let tooLate = 409

    func undoSkip(_ key: String) {
        forgetSkip(key)
        guard day?.items.contains(where: { $0.key == key }) != true else { return }
        guard removed.contains(where: { $0.id == key }) else { return signal(CardAction(id: "reset", label: "", trip: key)) }
        guard let token = sameToken() else { return }
        holdRow(key, on: day?.date)
        guard let undo = todayState.undoRemoval(key) else { return }
        removeFailed = nil
        keepDay(for: token)
        let gen = session
        Task {
            var isLate = false
            let failed = await send(token: token, showingError: false) { api in
                let a: NextAnswer
                do {
                    a = try await api.signal(CardAction(id: "reset", label: "", trip: undo.key))
                } catch {
                    isLate = (error as? ApiError)?.status == Self.tooLate
                    throw error
                }
                if gen == self.session {
                    self.todayState.undoTaken(undo)
                    self.keepDay(for: token)
                }
                return a
            }
            guard gen == session, let failed else { return }
            let isNewest = todayState.undoFailed(undo)
            keepDay(for: token)
            if isNewest, day?.items.contains(where: { $0.key == undo.key }) != true {
                sayFailed(undo.key, isLate ? failed : L("Couldn't put it back. Try again."))
            }
            if isLate { await askDay(Api(token: token), Here(nil)).value }
        }
    }

    func choose(_ to: StepTarget?, trip: String) {
        guard !signalling, savedTimes == nil, let token = sameToken() else { return }
        signalling = true
        dropSecond()
        let (t, here, gen, api) = (target, Here(locator.useKnown()), session, Api(token: token))
        let one = BusChoice(target: t, trip: trip, to: to, from: shown?.card?.compare)
        (choice, lostChoice) = (one, nil)
        Task {
            do {
                let ended = try await one.settled(
                    by: {
                        let notes = lostNotes
                        let a = try await api.step(trip: trip, to: to, lat: here.lat, lon: here.lon, acc: here.acc)
                        guard gen == session else { return a }
                        if t == .plan {
                            stillAnswers(askedAt: notes)
                            guard takesPlan(save: one.asked, choosing: one) else { return nil }
                            took(a, from: here, token: token, answersAButton: here.fix == nil)
                        } else {
                            guard cards.takes(save: one.asked, on: t).place != nil else { return nil }
                            otherAnswers[t] = a
                        }
                        landed(on: t)
                        return a
                    },
                    readBack: {
                        guard gen == session else { throw CancellationError() }
                        return try await readBack(t, api, here, token: token)
                    },
                    shown: { t == .plan ? plan : otherAnswers[t] },
                    checking: { if gen == session { choice = $0 } })
                guard gen == session, one.isStillSent(as: choice) else { return }
                ends(ended)
                if choice == nil { await askDay(api, t == .plan ? here : planFrom ?? here).value }
                if gen == session { signalling = false }
            } catch {
                guard gen == session else { return }
                choice = nil
                signalling = false
                _ = refused(error, token)
            }
        }
    }

    private func hear(_ a: NextAnswer, on t: Target, asked: CardOrder.Place) {
        if t == .plan, let one = skipped, asked > one.card, a.hasNoUndo(for: one.key, until: one.until) { skipped = nil }
        guard let was = choice else { return }
        ends(was.heard(a, on: t, asked: asked))
        guard was.isSending, choice?.isSending != true, let token = sameToken() else { return }
        signalling = false
        if choice == nil { askDay(Api(token: token), planFrom ?? Here(nil)) }
    }

    private func landed(on t: Target) {
        guard t == target else { return }
        updated = ServerClock.now
        guard saysFailure else { return }
        error = nil
        answerError = nil
    }

    private func ends(_ ending: BusChoice.Ending) {
        let was = choice
        choice = ending.choice
        if let notice = ending.notice { lostChoice = notice }
        guard let choice, choice.isLost, choice != was, showNearby || choice.target != target else { return }
        lostChoice = choice.said(over: answers[choice.target]?.card?.compare)
    }

    func forgetChoice() { if choice?.isLost == true { choice = nil } }

    func lostChoiceSaid() -> String? {
        defer { lostChoice = nil }
        return lostChoice
    }

    private func readBack(_ t: Target, _ api: Api, _ here: Here, token: String) async throws -> NextAnswer? {
        let (gen, notes, card) = (session, lostNotes, CardOrder.next())
        do {
            let a = try await next(t, api, here, card: card, second: false)
            guard gen == session else { return a }
            guard cards.takes(card, on: t) else {
                if cards.asksAgain(afterDropping: card, on: t) { askAgain(t) }
                return nil
            }
            stillAnswers(askedAt: notes)
            if t == .plan { took(a, from: here, token: token) } else { otherAnswers[t] = a }
            hear(a, on: t, asked: card)
            link = link.fresh
            landed(on: t)
            return a
        } catch {
            if gen == session, t == target, cards.isNews(card, on: t), (error as? ApiError)?.status != 401 {
                self.error = failureMessage(error, otherwise: L("Offline"))
                failedOn = t
            }
            throw error
        }
    }

    @discardableResult
    private func send(_ action: CardAction, token: String, press: Int = 0, otherwise: String? = nil) async -> String? {
        let gen = session
        let date = listDate
        return await send(token: token, showingError: otherwise == nil, otherwise: otherwise) { api in
            let a = try await api.signal(action)
            if gen == self.session { self.answered(action, on: date, press: press, for: token) }
            return a
        }
    }

    @discardableResult
    private func send(
        token: String, showingError: Bool = true, otherwise: String? = nil, _ request: (Api) async throws -> NextAnswer
    ) async -> String? {
        let gen = session
        dropSecond()
        do {
            let api = Api(token: token)
            let (notes, asked) = (lostNotes, CardOrder.next())
            let a = try await request(api)
            guard gen == session else { return nil }
            stillAnswers(askedAt: notes)
            if takesPlan(save: asked) {
                took(a, from: Here(nil), token: token, answersAButton: true)
                hear(a, on: .plan, asked: asked)
            }
            updated = ServerClock.now
            error = nil
            await askDay(api, Here(nil)).value
            return nil
        } catch {
            guard gen == session else { return nil }
            let message = failureMessage(error, otherwise: otherwise ?? L("Offline"))
            if !refused(error, token), showingError { self.error = message }
            return message
        }
    }

    func signal(_ action: CardAction) {
        let date = listDate
        if action.id == "skipped", day?.date ?? date == date,
            let item = day?.items.first(where: { $0.key == action.trip && $0.removable == true })
        {
            removeFromToday(item)
            return
        }
        guard !signalling, let token = sameToken() else { return }
        signalling = true
        let (gen, press, name) = (session, todayState.press(), shown?.dest?.label.components(separatedBy: " @ ").first)
        if action.id == "skipped" { newestSkip = press }
        if action.id == "reset" { forgetSkip(action.trip) }
        Task {
            defer { if gen == session { signalling = false } }
            let lost = ["skipped": L("Couldn't remove it. Check your connection."), "reset": L("Couldn't put it back. Try again.")][
                action.id]
            let failed = await send(action, token: token, press: press, otherwise: lost)
            if gen == session, let failed, lost != nil { sayFailed(action.trip, failed) }
            if gen == session, failed == nil, action.id == "skipped", let name {
                say(name, isOut: action.trip, press: press, until: plan?.undoEnds(for: action.trip))
            }
        }
    }

    private(set) var startingAnon = false
    var pairedOrStarting: Bool { paired || startingAnon }
    private(set) var newAccount: NewAccount?

    func takeNewAccount() -> NewAccount? {
        defer { newAccount = nil }
        return newAccount
    }

    func startSetup() {
        guard !startingAnon, !pairing else { return }
        Marks.starting(popoverOpen: popoverOpen, paired: paired)
        Marks.began(.startAccountReady)
        startingAnon = true
        if !paired { forgetMarks() }
        forgetPairing()
        startError = nil
        let gen = session
        Task {
            defer { startingAnon = false }
            do {
                let made = try await Api(token: nil).anon(name: deviceName)
                guard gen == session else { return giveBack(made.token, reason: .replaced) }
                guard TokenStore.write(made.token) else {
                    giveBack(made.token, reason: .replaced)
                    notStarted()
                    startError = Self.notKept
                    return
                }
                Marks.ended(.startAccountReady)
                forgetAccount()
                newAccount = made
                if let profile = made.profile { follow(profile, Api(token: made.token)) }
                needsSetup = true
                takeUp()
            } catch {
                guard gen == session else { return }
                notStarted()
                startError = failureMessage(error)
            }
        }
    }

    private func notStarted() {
        Marks.gaveUp(.onboardingFirstCard, .startAccountReady)
        target = .plan
        showNearby = false
    }

    func deleteData(askedIn asked: Int? = nil) { leave(deleting: true, askedIn: asked) }

    func unpair(askedIn asked: Int? = nil) { leave(deleting: false, askedIn: asked) }

    private func leave(deleting: Bool, askedIn asked: Int?) {
        guard !leaving, !pairing, !startingAnon, asked == nil || asked == session else { return }
        let gen = session
        func held() -> String? {
            let token = currentToken() ?? (deleting ? nil : lastToken)
            return session == gen ? token : nil
        }
        guard let token = held() else {
            if session == gen, TokenStore.exists { leaveError = Self.notKept }
            return
        }
        leaveError = nil
        leaving = true
        Task {
            defer { if gen == session { leaving = false } }
            var sent = false
            do {
                let there = try await isStillThere(token)
                guard held() == token else { return }
                guard there else { return signedOut() }
                sent = true
                let api = Api(token: token)
                if deleting { try await api.deleteAccount() } else { try await api.logout(replaced: false) }
                guard held() == token else { return }
                stop()
                if !TokenStore.write(nil) { TokenStore.keepEnded(token, reason: .leaving) }
                clearLocal()
            } catch {
                guard held() == token else { return }
                guard deleting, (error as? ApiError)?.status == 401 else {
                    if sent, mayHaveLanded(error) { leaveUnheard = true }
                    leaveError =
                        !deleting && (error as? ApiError)?.status == 409
                        ? L("This Mac is your only device. Pair another device first.") : failureMessage(error)
                    self.error = leaveError
                    return
                }
                signedOut()
            }
        }
    }

    private func refused(_ error: any Error, _ token: String) -> Bool {
        guard (error as? ApiError)?.status == 401 else { return false }
        rejected(token)
        return !paired
    }

    func rejected(_ token: String) {
        guard paired, !leaving, !pairing, sameToken() == token else { return }
        signedOut()
    }

    private func signedOut() {
        let removed = !leaveUnheard
        TokenStore.write(nil)
        clearLocal()
        wasRemoved = removed
    }

    private func mayHaveLanded(_ error: Error) -> Bool {
        !(400..<500).contains((error as? ApiError)?.status ?? 0)
    }

    private func stillAnswers(askedAt notes: Int) {
        guard leaveUnheard, notes == lostNotes, !leaving else { return }
        leaveUnheard = false
    }

    private func isStillThere(_ token: String) async throws -> Bool {
        guard leaveUnheard else { return true }
        do {
            _ = try await Api(token: token).me()
        } catch let e as ApiError where e.status == 401 {
            return false
        } catch let e as ApiError where e.updateRequired {
            return true
        }
        leaveUnheard = false
        return true
    }

    func addPlace(code: String, label: String) {
        guard places.named(label) == nil else { return }
        let others = destinations.otherCodes(of: code)
        let rest = added.filter { !others.contains($0.code) }
        let next = rest.contains { $0.code == code } ? rest : Array(([AddedPlace(code: code, label: label)] + rest).prefix(Self.maxAdded))
        if next != added { added = next }
    }

    func removeAdded(_ p: AddedPlace) {
        added.removeAll { $0.code == p.code }
        if case .code(let c, _) = target.trip?.to, c == p.code { select(.plan) }
    }

    private static var notKept: String {
        guard TokenStore.inTheWay else {
            return L("Couldn't save on this Mac. Check that there's enough disk space, then try again.")
        }
        return L(
            "Couldn't save on this Mac, because an old file is in the way. In Finder, delete %@, then try again.",
            (TokenStore.fileURL.path as NSString).abbreviatingWithTildeInPath)
    }

    @ObservationIgnored var giveBackAfterS: [TimeInterval] = [0, 5, 60, 600, 3600]

    private func giveBack(_ token: String?, reason: TokenStore.EndReason = .discarded) {
        guard let token else { return }
        var saved = TokenStore.keepEnded(token, reason: reason)
        let waits = giveBackAfterS
        Task {
            for wait in waits {
                try? await Task.sleep(for: .seconds(max(wait, Quiet.until(.signIn).timeIntervalSinceNow, 0)))
                if !saved {
                    saved = TokenStore.keepEnded(token, reason: reason)
                    if !saved { log.error("couldn't save an unfinished logout; only this run can finish it") }
                }
                if await end(token, reason: reason) { return }
            }
        }
    }

    private func end(_ token: String, reason: TokenStore.EndReason) async -> Bool {
        let current = TokenStore.read()
        if reason != .leaving, current == nil, TokenStore.exists { return false }
        if reason == .leaving || current != token {
            do {
                try await Api(token: token).logout(replaced: reason == .replaced, discard: reason == .discarded)
            } catch let e as ApiError where e.status == 401 || (reason != .replaced && e.status == 409) {
            } catch {
                return false
            }
        }
        TokenStore.dropEnded(token)
        return true
    }

    func endLeftSessions() {
        for ended in TokenStore.kept { giveBack(ended.token, reason: ended.reason) }
    }

    private var lastToken: String?

    private func heldToken() -> String? {
        if let lastToken, TokenStore.read() == nil, TokenStore.exists { TokenStore.writeAgain(lastToken) }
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
        wasRemoved = false
        updateRequired = false
        pairPage = false
        paired = false
        target = .plan
        showNearby = false
    }

    func forgetAccount() {
        session += 1
        forgetPairing()
        startError = nil
        lastToken = nil
        leaveUnheard = false
        leaving = false
        leaveError = nil
        rerun = nil
        dropSecond()
        profileSynced = false
        newAccount = nil
        Clock.pref = "auto"
        Lang.forgetAccount()
        answers = [:]
        planFrom = nil
        places = []
        if case .place = target { target = .plan }
        if target.isSearch { target = .plan }
        picking = nil
        draftFrom = nil
        planFetched = nil
        planKept = false
        updated = nil
        nearby = nil
        nearHome = nil
        todayState.forgetAccount()
        takenRows = [:]
        dayFailed = false
        dayKept = false
        dayFetched = nil
        dayFrom = nil
        dayWaiting = nil
        dayAhead = nil
        dayPlace = nil
        dayFailures = 0
        listIsForElsewhere = false
        skipped = nil
        removeFailed = nil
        reporting = false
        reported = nil
        (choice, lostChoice) = (nil, nil)
        signalling = false
        error = nil
        answerError = nil
        (notSaved, placeFailed) = (nil, nil)
        LeaveNotifier.shared.clearLeave()
    }

    func openLocationSettings() {
        NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices")!)
    }

    private func checkForUpdate() {
        let d = AppData.settings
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
        reportContact = ""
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
        guard !reportSending, reportReason != nil || !note.isEmpty, let token = sameToken() else { return }
        let reason = reportReason
        let contact = reportContact.trimmingCharacters(in: .whitespacesAndNewlines)
        reportSending = true
        let gen = session
        Task {
            defer { reportSending = false }
            do {
                try await Api(token: token).report(reason: reason, note: note, contact: contact, answer: reported)
                guard gen == session else { return }
                reporting = false
                reportSent = true
                reportClear?.cancel()
                reportClear = Task {
                    try? await Task.sleep(for: .seconds(6))
                    if !Task.isCancelled { reportSent = false }
                }
            } catch {
                guard gen == session, !refused(error, token) else { return }
                reportResult = failureMessage(error, otherwise: L("Couldn't reach terminus. Try again in a moment."))
            }
        }
    }

    func select(_ t: Target) {
        if t != target { reportSent = false }
        if popoverOpen, showNearby || t != target { Marks.began(.tabSwitch, .cardSettled) }
        target = t
        showNearby = false
        picking = nil
        draftFrom = nil
        kick()
    }

    func openSearch() {
        draftFrom = target.trip?.from
        picking = .to
    }

    func goSomewhere(code: String, label: String) {
        picking = nil
        draftFrom = nil
        go(to: .code(code, label: label))
    }

    func go(to end: TripEnd) {
        var to = end
        if case .code(let code, let label) = end {
            if let fav = places.named(label) {
                to = .place(key: fav.key)
            } else {
                addPlace(code: code, label: label)
            }
        }
        let deadline = picking == .to ? target.trip?.arriveBy : nil
        select(Target(Trip(to: to, from: draftFrom, arriveBy: deadline)))
    }

    func setFrom(_ from: TripEnd?) { change { $0.from = from } }

    func setArriveBy(_ at: Date?) { change { $0.arriveBy = at } }

    private func change(_ edit: (inout Trip) -> Void) {
        picking = nil
        guard var trip = target.trip else { return }
        edit(&trip)
        if Target(trip) != target { select(Target(trip)) }
    }

    func name(of end: TripEnd) -> String {
        switch end {
        case .place(let key): places.first { $0.key == key }?.label ?? key
        case .code(_, let label): label
        }
    }

    var automaticFrom: String? { (target.trip?.from == nil ? shown?.searchFrom : nil) ?? plan?.searchFrom }

    func startName(_ from: TripEnd?) -> String { from.map(name(of:)) ?? automaticFrom ?? L("Choose start") }

    var startIsChosen: Bool { !showNearby && target.trip?.from != nil }

    private func dropPastDeadline() {
        guard var trip = target.trip, let by = trip.arriveBy, by <= ServerClock.now else { return }
        trip.arriveBy = nil
        target = Target(trip)
    }

    private func dropMissingPlaces(_ keys: [String]? = nil) {
        func missing(_ end: TripEnd?) -> Bool {
            guard case .place(let key) = end else { return false }
            return keys?.contains(key) ?? !places.contains { $0.key == key }
        }
        if let keys { places.removeAll { keys.contains($0.key) } }
        if missing(draftFrom) { draftFrom = nil }
        guard var trip = target.trip else { return }
        if missing(trip.to) {
            target = .plan
        } else if missing(trip.from) {
            trip.from = nil
            target = Target(trip)
            rerun = true
        }
    }

    func selectNearby() {
        if popoverOpen, !showNearby { Marks.began(.tabSwitch, .cardSettled) }
        showNearby = true
        picking = nil
        draftFrom = nil
        if target.isSearch { target = .plan }
        kick()
    }

    func loadDestinations() {
        guard !isSnapshot, destinations.isEmpty else { return }
        Task {
            let copy = try? await CampusStore.shared.load(self, token: currentToken()) { [weak self] in
                if let d = $0.destinations { self?.destinations = d }
            }
            destinations = copy?.destinations ?? []
        }
    }

    private var profileSynced = false
    private func syncProfile(_ api: Api) async {
        let (gen, clock) = (session, Clock.pref)
        guard !profileSynced, let data = try? await api.profile(), gen == session,
            let p = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        else { return }
        follow(p, api, takingClock: Clock.pref == clock)
    }

    private func follow(_ profile: [String: Any], _ api: Api, takingClock: Bool = true) {
        profileSynced = true
        if takingClock { Clock.pref = profile["clock"] as? String ?? "auto" }
        guard let mine = Lang.followAccount(profile["lang"] as? String ?? "auto") else { return }
        let gen = session
        Task {
            guard (try? await api.changeProfile { $0["lang"] = mine }) != nil, gen == session else { return }
            Lang.noteAccount(mine)
            await refresh(waiting: false)
        }
    }

    func setupDone() async {
        dayFetched = nil
        await refresh()
    }

    func setLang(_ pref: String, then restart: @escaping @MainActor () -> Void = Lang.relaunch) {
        Lang.set(pref)
        let token = sameToken()
        let gen = session
        Task {
            if let token {
                let saved = try? await Api(token: token).changeProfile { $0["lang"] = pref }
                if saved != nil, gen == session { Lang.noteAccount(pref) }
            } else {
                Lang.noteAccount(pref)
            }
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
                    } else {
                        if problem == nil { error = L("Offline") }
                        for t in answers.keys { couldNotCheck(t) }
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
        dropPastDeadline()
        var mine = Flight(target: target, nearby: showNearby, looped: looped, at: Date())
        flight = mine
        defer { land() }
        log.debug("refreshing against \(Api.base, privacy: .public)")
        let api = Api(token: token)
        if !profileSynced { Task { await syncProfile(api) } }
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
            if sent.isMoved(by: new), onScreen, flight == nil, first.nearby || first.target.trip?.from == nil {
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

    private func next(_ t: Target, _ api: Api, _ here: Here, card: CardOrder.Place? = nil, second: Bool) async throws -> NextAnswer {
        let gen = session
        do {
            return try await api.next(t, lat: here.lat, lon: here.lon, acc: here.acc)
        } catch {
            let cancelled = Task.isCancelled || error is CancellationError || (error as? URLError)?.code == .cancelled
            if gen == session, !second, !cancelled, !isOvertaken(card, for: t) { couldNotCheck(t) }
            throw error
        }
    }

    private func isOvertaken(_ card: CardOrder.Place?, for t: Target) -> Bool { card.map { !cards.isNews($0, on: t) } ?? false }

    private func sayCheckFailed(_ message: String, asking last: (target: Target, card: CardOrder.Place)?) {
        if let last, isOvertaken(last.card, for: last.target) { return }
        error = message
        answerError = message
        failedOn = last?.target
    }

    private func couldNotCheck(_ t: Target) {
        guard answers[t]?.refreshFailed == false else { return }
        answers[t]?.refreshFailed = true
        if t == .plan, let plan, let token = lastToken { Kept.couldNotCheck(plan, for: token) }
    }

    private func ask(_ api: Api, _ mine: Flight, _ here: Here, located: Bool, second: Bool = false) async -> Fetch {
        let (gen, notes) = (session, lostNotes)
        loading = true
        defer { loading = false }
        var last: (target: Target, card: CardOrder.Place)?
        do {
            let onPlan = !mine.nearby && mine.target == .plan
            if mine.nearby {
                let from = here.isWornOut ? Here(nil) : here
                let n = try await api.nearby(lat: from.lat, lon: from.lon, acc: from.acc)
                guard gen == session else { return .skipped }
                nearby = n.stops
                nearHome = n.home
            } else if mine.target != .plan {
                let card = CardOrder.next()
                last = (mine.target, card)
                do {
                    let a = try await next(mine.target, api, here, card: card, second: second)
                    guard gen == session else { return .skipped }
                    let wanted = mine.target == target || !mine.target.isSearch
                    if wanted, cards.takes(card, on: mine.target) {
                        otherAnswers[mine.target] = a
                        hear(a, on: mine.target, asked: card)
                    } else if mine.target == target, cards.asksAgain(afterDropping: card, on: mine.target) {
                        rerun = rerun ?? false
                    }
                    if mine.target == target { searchError = nil }
                } catch let e as ApiError where e.status == 400 && mine.target.isSearch {
                    guard gen == session else { return .skipped }
                    if mine.target == target {
                        otherAnswers[mine.target] = nil
                        searchError = e.message
                        if !e.missingPlaces.isEmpty { dropMissingPlaces(e.missingPlaces) }
                    }
                }
            }
            let holdsDay = second || (here.rough && seeking != nil)
            let asksPlan = onPlan || (!second && planDue(at: ServerClock.now))
            let listFrom = asksPlan ? here : planFrom ?? here
            let behind = dayBehind(listFrom)
            let dayToo = !holdsDay && onPlan && error == nil && (dayDue || behind)
            if dayToo { askDay(api, here) }
            if asksPlan {
                let card = CardOrder.next()
                last = (.plan, card)
                let p = try await next(.plan, api, here, card: card, second: second)
                guard gen == session else { return .skipped }
                if !cards.takes(card, on: .plan) {
                    if cards.asksAgain(afterDropping: card, on: .plan) { rerun = rerun ?? false }
                } else if let token = api.token {
                    took(p, from: here, token: token)
                    hear(p, on: .plan, asked: card)
                }
                Marks.shown(.launchFreshCard)
                let newPlaces = p.places ?? []
                if newPlaces != places { places = newPlaces }
                dropMissingPlaces()
                if !located && p.mode != "rest" { rerun = rerun ?? false }
            }
            stillAnswers(askedAt: notes)
            if error != nil { error = nil }
            if answerError != nil { answerError = nil }
            if updateRequired { updateRequired = false }
            serverWait = nil
            link = link.fresh
            updated = ServerClock.now
            catchUpClock()
            if !holdsDay, !dayToo, dayDue || behind { askDay(api, listFrom) }
            return .done
        } catch  where gen != session {
            return .skipped
        } catch let e as ApiError where e.status == 401 && TokenStore.read() != api.token {
            return .skipped
        } catch let e as ApiError where e.status == 401 {
            if leaving || pairing { return .failed }
            signedOut()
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
            sayCheckFailed(e.message, asking: last)
            return .failed
        } catch is DecodingError {
            let message = update != nil ? L("Update terminus to continue") : L("terminus sent something this version can't read.")
            sayCheckFailed(message, asking: last)
            return .failed
        } catch {
            if Task.isCancelled || (error as? URLError)?.code == .cancelled { return .skipped }
            log.error("refresh failed: \(error.localizedDescription, privacy: .public)")
            sayCheckFailed(L("Offline"), asking: last)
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
        let (gen, notes) = (session, lostNotes)
        dayAsking?.task.cancel()
        dayWaiting = nil
        dayFetched = Date()
        dayFrom = here
        todayState.listsAsked += 1
        let asked = todayState.listsAsked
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
            stillAnswers(askedAt: notes)
            dayWaiting = (d, here, token, asked)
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
                dayWaiting = (ahead.day, ahead.from, ahead.token, ahead.asked)
                dayFrom = ahead.from
            }
        }
        guard let (list, from, token, asked) = dayWaiting else { return }
        if cardAgrees(with: from) {
            dayWaiting = nil
            took(list, from: from, token: token, asked: asked)
        } else if flight == nil, today == nil, let planFrom {
            askDay(Api(token: token), planFrom)
            dayAhead = (list, from, token, asked, Date())
        }
    }

    private func cardAgrees(with list: Here) -> Bool {
        guard plan != nil else { return true }
        let failed = flight == nil && answerError != nil
        guard let planFrom else { return today == nil || failed }
        return planFrom.isNear(list) || (failed && today != nil && dayPlace?.isNear(list) == true)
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
    private(set) var link = Wire.up
    var online: Bool { link != .down }

    private func observeNetwork() {
        pathMonitor.pathUpdateHandler = { [weak self] path in
            let up = path.status == .satisfied
            Timings.on(path)
            Task { @MainActor in
                guard let self else { return }
                self.link = self.link.heard(up: up)
                if self.link == .back { self.kick(waiting: self.popoverOpen) }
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
