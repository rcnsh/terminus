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
    var needsSetup = AppData.settings.bool(forKey: "needsSetup") {
        didSet { AppData.settings.set(needsSetup, forKey: "needsSetup") }
    }
    private var signInTask: Task<Void, Never>?
    private var signInRequest: SignInRequest?
    private var unanswered: SignInRequest?
    private var signInsOnTheirWay = 0
    private var codeOnItsWay = false
    private var pollOnItsWay = false

    var anonymous = AppData.settings.bool(forKey: "anonymous") {
        didSet { AppData.settings.set(anonymous, forKey: "anonymous") }
    }
    var chooseSetup: (token: String, email: String)?
    private(set) var deleting = false
    var deleteError: String?
    private var anonToken: String?
    private enum LostReply: Equatable {
        case delete, answer
        case code(String)
    }
    private var lostReply: LostReply? { didSet { lostNotes += 1 } }
    private var lostNotes = 0
    private var signInNotKept = false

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
    private var dayWaiting: (day: DayPlan, from: Here, token: String, asked: Int)?
    private var dayAhead: (day: DayPlan, from: Here, token: String, asked: Int, at: Date)?
    private var planFrom: Here?
    private var planAnswersAButton = false
    private var cardsTaken = 0
    private var presses = 0
    private var newestAnswered = 0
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
    private var leaving: [(item: DayPlan.Item, whole: [DayPlan.Item])] = []
    private var goneBefore: [String: (date: String?, asked: Int)] = [:]
    private var undone: Set<String> = []
    private var putBackByHand: Set<String> = []
    private var awayBefore: (date: String?, asked: Int)?
    private var awayPress = 0
    private var dayPresses = 0
    private var newestRemoval: [String: Int] = [:]
    private var newestUndo: [String: Int] = [:]
    private struct PutBack {
        let item: DayPlan.Item
        let row: [String: Any]?
        let whole: [DayPlan.Item]
        let date: String?
        var asked = Int.max
        var isOnlyHere = false
    }
    private var takenOut: [String: PutBack] = [:]
    private var putBack: [String: PutBack] = [:]
    private var listsAsked = 0
    private var dayAsked = 0
    private var newestList: [DayPlan.Item] = []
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
        endLeftQuestion()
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
        if aged || nextDay || listIsOld(at: now) != listIsOld(at: clock) || menuTitle(at: now) != menuTitle(at: clock) { clock = now }
    }

    func untilOld(at now: Date) -> TimeInterval {
        [
            plan?.wentOldAt, shown?.wentOldAt, plan?.goneAt, shown?.goneAt, day?.answeredAt?.addingTimeInterval(Self.listOldS),
            OfflineDay.midnight(after: now),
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
            day = list.body
            day?.answeredAt = list.at
            newestList = list.body.items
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
        cardsTaken += 1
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

    private func overtaken(_ press: Int) -> Bool {
        guard press < newestAnswered else {
            newestAnswered = press
            return false
        }
        planFetched = nil
        Task { await refresh(waiting: false) }
        return true
    }

    private func isListForElsewhere(cardFrom here: Here) -> Bool {
        guard !planAnswersAButton else { return listIsForElsewhere }
        guard let dayPlace else { return listIsForElsewhere || (answerError != nil && day != nil && !here.rough) }
        if dayPlace.isNear(here) { return false }
        let itsOwnIsComing = dayOnItsWay != nil && dayFrom?.isNear(here) == true
        return listIsForElsewhere || answerError != nil || dayFailed || itsOwnIsComing
    }

    private func took(_ d: DayPlan, from here: Here, token: String, asked: Int) {
        dayAsked = asked
        putBack = putBack.filter { $0.value.asked > asked }
        day = withWhatWasPutBack(d)
        newestList = day?.items ?? []
        hideWhatIsOut()
        dayPlace = here
        listIsForElsewhere = false
        dayFailures = 0
        dayFailed = false
        dayKept = false
        keepDay(for: token)
    }

    private func withWhatWasPutBack(_ list: DayPlan, only pressed: String? = nil) -> DayPlan {
        var list = list
        for (key, back) in putBack where pressed == nil || key == pressed {
            let isMissing = back.date == list.date && !list.items.contains { $0.key == key }
            putBack[key]?.isOnlyHere = isMissing
            guard isMissing else { continue }
            list.items.putBack(back.item, asIn: back.whole)
            let next = list.items.drop { $0.key != key }.dropFirst().first?.key
            if let raw = list.raw, let row = back.row { list.raw = DayPlan.raw(raw, with: row, before: next) }
        }
        return list
    }

    private func takeOutAgain(_ key: String) {
        newestUndo[key] = nil
        guard putBack.removeValue(forKey: key)?.isOnlyHere == true else { return }
        newestList.removeAll { $0.key == key }
        day?.items.removeAll { $0.key == key }
        if let raw = day?.raw { day?.raw = DayPlan.raw(raw) { gone, _ in gone == key } }
    }

    private func isOut(_ key: String, _ removable: Bool) -> Bool {
        awayToday && removable && newestUndo[key, default: 0] <= awayPress || counts(goneBefore[key]) && !undone.contains(key)
    }
    private func isOut(_ item: DayPlan.Item) -> Bool { isOut(item.key, item.removable == true) }
    private func hideWhatIsOut() {
        guard let left = day?.items.filter({ !isOut($0) }) else { return }
        day?.items = left
    }
    private var awayToday: Bool { counts(awayBefore) }
    private func counts(_ press: (date: String?, asked: Int)?) -> Bool {
        press.map { $0.asked > dayAsked && $0.date == day?.date } ?? false
    }

    private func answered(_ action: CardAction, on date: String?, press: Int, for token: String) {
        guard action.id == "away" || action.id == "back" else { return }
        let wasAway = awayToday
        awayBefore = action.id == "away" ? (date, listsAsked + 1) : nil
        awayPress = press
        if awayBefore != nil {
            for key in putBack.keys where newestUndo[key, default: 0] <= press { putBack[key]?.asked = listsAsked + 1 }
        }
        if wasAway, !awayToday { day?.items = newestList }
        hideWhatIsOut()
        keepDay(for: token)
    }

    private func keepDay(for token: String) {
        if day?.raw == nil { day?.raw = Kept.rawBody(.day) }
        guard let day, let raw = day.raw else { return }
        Kept.save(
            .day, goneBefore.isEmpty && awayBefore == nil ? raw : DayPlan.raw(raw, without: isOut), for: token,
            now: day.answeredAt ?? ServerClock.now)
    }

    func pair(_ code: String) {
        guard !pairing else { return }
        pairing = true
        Marks.starting(popoverOpen: popoverOpen, paired: paired)
        pairError = nil
        signedOutReason = nil
        let gen = session
        Task {
            do {
                let token = try await Api(token: nil).pair(code: code, name: deviceName)
                guard gen == session else {
                    pairing = false
                    giveBack(token)
                    return
                }
                guard TokenStore.write(token) else {
                    Marks.startFailed()
                    pairing = false
                    giveBack(token)
                    pairError =
                        TokenStore.inTheWay
                        ? Self.notKept : L("Couldn't save the pairing on this Mac. Check that there's enough disk space, then pair again.")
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
        guard day?.items.contains(where: { $0.key == item.key }) == true, let token = sameToken(), var whole = day?.items else { return }
        leaving.removeAll { $0.item.key == item.key }
        for row in leaving { whole.putBack(row.item, asIn: row.whole) }
        leaving.append((item, whole))
        let date = day?.date
        goneBefore[item.key] = (date, .max)
        undone.remove(item.key)
        putBackByHand.remove(item.key)
        dayPresses += 1
        let mine = dayPresses
        newestRemoval[item.key] = mine
        removeFailed = nil
        removedAt = day?.items.firstIndex { $0.key == item.key } ?? 0
        removedBefore = day.flatMap { $0.items.indices.contains(removedAt + 1) ? $0.items[removedAt + 1].key : nil }
        day?.items.removeAll { $0.key == item.key }
        keepDay(for: token)
        let earlier = takenOut[item.key].flatMap { $0.date == date ? $0.row : nil }
        takenOut[item.key] = PutBack(item: item, row: DayPlan.row(item.key, of: day?.raw) ?? earlier, whole: whole, date: date)
        putBack[item.key] = nil
        removed = item
        removedTask?.cancel()
        removedTask = Task {
            try? await Task.sleep(for: .seconds(6))
            if !Task.isCancelled { removed = nil }
        }
        let gen = session
        let askedSoFar = listsAsked
        Task {
            let failed = await send(token: token, showingError: false) { api in
                let a = try await api.signal(CardAction(id: "skipped", label: "", trip: item.key))
                if gen == self.session, self.newestRemoval[item.key] == mine, self.goneBefore[item.key] != nil {
                    self.goneBefore[item.key] = (date, self.listsAsked + 1)
                }
                return a
            }
            guard gen == session, newestRemoval[item.key] == mine else { return }
            leaving.removeAll { $0.item.key == item.key }
            if let message = failed {
                if removed?.key == item.key {
                    removed = nil
                    removedTask?.cancel()
                }
                goneBefore[item.key] = nil
                let isListed = newestList.contains { $0.key == item.key }
                let list = isListed ? newestList : whole
                let skippedSince = awayBefore.map { $0.date == date && $0.asked > askedSoFar } ?? false
                if day?.date == date, isListed || !skippedSince {
                    day?.items.putBack(list.first { $0.key == item.key } ?? item, asIn: list)
                }
                hideWhatIsOut()
                keepDay(for: token)
                guard !putBackByHand.contains(item.key), !skippedSince else { return }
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
        undone.insert(item.key)
        putBackByHand.insert(item.key)
        dayPresses += 1
        newestUndo[item.key] = dayPresses
        putBack[item.key] = takenOut[item.key]
        if var list = day {
            list.items = newestList
            list = withWhatWasPutBack(list, only: item.key)
            newestList = list.items
            day?.raw = list.raw
        }
        if !isOut(item), let row = newestList.first(where: { $0.key == item.key }) { day?.items.putBack(row, asIn: newestList) }
        keepDay(for: token)
        let (gen, mine) = (session, newestRemoval[item.key])
        Task {
            let failed = await send(token: token) { api in
                let a = try await api.signal(CardAction(id: "reset", label: "", trip: item.key))
                let isNewest = gen == self.session && self.newestRemoval[item.key] == mine
                if isNewest, self.awayBefore == nil || self.newestUndo[item.key, default: 0] > self.awayPress {
                    self.putBack[item.key]?.asked = self.listsAsked + 1
                }
                return a
            }
            guard gen == session, newestRemoval[item.key] == mine else { return }
            undone.remove(item.key)
            if failed == nil { goneBefore[item.key] = nil } else { takeOutAgain(item.key) }
            hideWhatIsOut()
            keepDay(for: token)
        }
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
    private func send(_ action: CardAction, token: String, press: Int = 0) async -> String? {
        let gen = session
        let date = OfflineDay.sgtDate(ServerClock.now)
        return await send(token: token) { api in
            let a = try await api.signal(action)
            if gen == self.session { self.answered(action, on: date, press: press, for: token) }
            return a
        }
    }

    @discardableResult
    private func send(token: String, showingError: Bool = true, _ request: (Api) async throws -> NextAnswer) async -> String? {
        let gen = session
        dropSecond()
        do {
            let api = Api(token: token)
            presses += 1
            let (mine, notes) = (presses, lostNotes)
            let a = try await request(api)
            guard gen == session else { return nil }
            stillAnswers(askedAt: notes)
            if !overtaken(mine) { took(a, from: Here(nil), token: token, answersAButton: true) }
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
        dayPresses += 1
        let press = dayPresses
        Task {
            defer { signalling = false }
            await send(action, token: token, press: press)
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
        dropSignIn()
        signedOutReason = nil
        let gen = session
        Task {
            defer { startingAnon = false }
            do {
                let made = try await Api(token: nil).anon(name: deviceName)
                guard gen == session else { return giveBack(made.token) }
                guard TokenStore.write(made.token) else {
                    giveBack(made.token)
                    notStarted()
                    signInError = Self.notKept
                    return
                }
                Marks.ended(.startAccountReady)
                forgetAccount()
                newAccount = made
                if let profile = made.profile { follow(profile, Api(token: made.token)) }
                anonymous = true
                needsSetup = true
                paired = true
                if locator.undecided { locator.ask() }
                kick()
            } catch {
                guard gen == session else { return }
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
        guard !deleting, asked == nil || asked == session else { return }
        let before = session
        guard let token = sameToken() else {
            if session == before, TokenStore.exists { deleteError = Self.notKept }
            return
        }
        deleteError = nil
        deleting = true
        if chooseSetup == nil { dropSignIn() } else { signingIn = true }
        let gen = session
        Task {
            defer {
                if gen == session {
                    deleting = false
                    if chooseSetup != nil { signingIn = false }
                }
            }
            while signInsOnTheirWay > 0 { try? await Task.sleep(for: .milliseconds(20)) }
            guard gen == session else { return }
            if chooseSetup != nil { signingIn = true }
            var sent = false
            do {
                let there = try await isStillThere(token)
                guard gen == session else { return }
                guard there else { return wasGoneBeforeTheDelete() }
                sent = true
                try await Api(token: token).deleteAccount()
                guard currentToken() == token else { return }
                TokenStore.write(nil)
                clearLocal()
            } catch {
                guard currentToken() == token, gen == session else { return }
                guard (error as? ApiError)?.status == 401 else {
                    if sent, mayHaveLanded(error) { lostReply = .delete }
                    deleteError = failureMessage(error)
                    self.error = deleteError
                    return
                }
                wasGoneBeforeTheDelete()
            }
        }
    }

    private func wasGoneBeforeTheDelete() {
        if lostReply == .answer { finishChoice() } else { signedOut(deleting: true) }
    }

    private func signedOut(deleting: Bool = false) {
        let reason: String? =
            if signInNotKept {
                Self.notKept
            } else if lostReply == .delete {
                nil
            } else if case .code(let email) = lostReply {
                deleting
                    ? L(
                        "Your account couldn't be deleted, because it is now under %@. Sign in with that email, then delete it on the account page.",
                        email) : L("Your setup is now under %@, so sign in with that email again to carry on.", email)
            } else if anonymous {
                L("This Mac's setup was removed after a long time unused. Start again or sign in.")
            } else {
                L("This Mac was signed out of your account. Sign in again to carry on.")
            }
        TokenStore.write(nil)
        clearLocal()
        signedOutReason = reason
    }

    private func mayHaveLanded(_ error: Error) -> Bool {
        !(400..<500).contains((error as? ApiError)?.status ?? 0)
    }

    private func stillAnswers(askedAt notes: Int) {
        guard let lostReply, lostReply != .answer, notes == lostNotes else { return }
        guard signInRequest == nil, signInsOnTheirWay == 0, !deleting else { return }
        self.lostReply = nil
    }

    private func isStillThere(_ token: String) async throws -> Bool {
        guard lostReply != nil else { return true }
        guard try await works(token) else { return false }
        lostReply = nil
        return true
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
            presses += 1
            let mine = presses
            let a = try await api.once(target, atMin: atMin, lat: here.lat, lon: here.lon, acc: here.acc)
            guard gen == session else { return nil }
            if !overtaken(mine) { took(a, from: here, token: token) }
            updated = ServerClock.now
            select(.plan)
            await askDay(api, here).value
            return nil
        } catch {
            guard gen == session else { return nil }
            return failureMessage(error, otherwise: L("Couldn't add it. Check your connection."))
        }
    }

    func askForCode(email: String) {
        guard !signingIn, looksLikeEmail(email) else { return }
        signIn(email: email.trimmingCharacters(in: .whitespaces))
    }

    func signIn(email: String) {
        guard !deleting else { return }
        Marks.startFailed()
        dropSignIn()
        if paired, !TokenStore.exists { clearLocal() }
        signedOutReason = nil
        let before = session
        let held = paired ? sameToken() : nil
        guard held != nil || !paired else {
            if session == before { signInError = Self.notKept }
            return
        }
        signingIn = true
        anonToken = held
        let gen = session
        signInTask = Task {
            do {
                if let held, !(try await isStillThere(held)) {
                    if Task.isCancelled { return }
                    let movedElsewhere = if case .code(let under) = lostReply { under.lowercased() != email.lowercased() } else { false }
                    signedOut()
                    let why = signedOutReason
                    if !movedElsewhere { signIn(email: email) }
                    signedOutReason = why
                    return
                }
                if Task.isCancelled { return }
                let r = try await Api(token: held).signInStart(email: email, name: deviceName)
                if Task.isCancelled { return }
                signingIn = false
                signInRequest = r
                unanswered = r
                signInWaiting = (email, r.match)
                await pollSignIn(r, for: held, in: gen)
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
        codeOnItsWay = true
        Marks.starting(popoverOpen: popoverOpen, paired: paired)
        signInError = nil
        let (held, gen, email) = (anonToken, session, signInWaiting?.email ?? "")
        signInsOnTheirWay += 1
        Task {
            defer { signInsOnTheirWay -= 1 }
            do {
                let p = try await Api(token: nil).signInCode(r, code: code)
                guard signInRequest == r else { return cameLate(p, for: held, in: gen) }
                codeOnItsWay = false
                if p.status == "approved" { return signedIn(p) }
                Marks.startFailed()
                if p.status == "expired" { codeExpired() } else { signingIn = false }
            } catch {
                noteLost(error, r, for: email, under: held, in: gen)
                guard signInRequest == r else { return }
                codeOnItsWay = false
                Marks.startFailed()
                let state = (error as? ApiError)?.state
                if state == "expired" { return codeExpired() }
                if state == "denied" { dropSignIn() }
                signingIn = false
                signInError = failureMessage(error)
            }
        }
    }

    private func noteLost(_ error: Error, _ r: SignInRequest, for email: String, under held: String?, in gen: Int) {
        if held != nil, gen == session, r == unanswered, mayHaveLanded(error) { lostReply = .code(email) }
    }

    private func cameLate(_ p: SignInPoll, for held: String?, in gen: Int) {
        let endedOurs = held != nil && p.outcome != "choose" && p.outcome != "created"
        guard p.token != nil, endedOurs, isStillHere(gen), TokenStore.exists else { return giveBack(p.token) }
        anonToken = held
        finishSignIn(p)
    }

    private func codeExpired() {
        if !pollOnItsWay { requestExpired() }
    }

    private func requestExpired() {
        guard case .code = lostReply, let held = anonToken else { return sayExpired() }
        signInTask?.cancel()
        signInRequest = nil
        signingIn = true
        signInTask = Task {
            let there = try? await isStillThere(held)
            if Task.isCancelled { return }
            if there == false { signedOut() } else { sayExpired() }
        }
    }

    private func sayExpired() {
        dropSignIn()
        signInError = L("That request expired. Send a new one.")
    }

    private func signedIn(_ p: SignInPoll) {
        guard isStillHere(session) else {
            dropSignIn()
            giveBack(p.token)
            return
        }
        signInTask?.cancel()
        signInRequest = nil
        unanswered = nil
        signingIn = false
        codeOnItsWay = false
        lostReply = nil
        if p.outcome == "choose", let token = p.token, anonToken != nil {
            signInWaiting = nil
            chooseSetup = (token, p.email ?? "")
            TokenStore.inQuestion = token
            return
        }
        finishSignIn(p)
    }

    func keepSetup(mac: Bool) {
        _ = currentToken()
        guard let c = chooseSetup, !signingIn else { return }
        let anon = anonToken
        let gen = session
        signInError = nil
        signingIn = true
        TokenStore.inQuestion = nil
        signInsOnTheirWay += 1
        Task {
            defer { signInsOnTheirWay -= 1 }
            if let anon {
                do {
                    if lostReply == .delete { _ = try await isStillThere(anon) }
                    try await Api(token: c.token).merge(anon: anon, keepDevice: mac)
                } catch let e as ApiError where e.status == 400 {
                } catch {
                    guard gen == session, chooseSetup?.token == c.token else { return }
                    if (error as? ApiError)?.status == 401 { return requestExpired() }
                    if lostReply != .delete, mayHaveLanded(error) { lostReply = .answer }
                    if lostReply != .answer { TokenStore.inQuestion = c.token }
                    signingIn = false
                    signInError = failureMessage(error)
                    return
                }
            }
            guard gen == session, chooseSetup?.token == c.token else { return }
            guard isStillHere(gen) else {
                dropSignIn()
                return
            }
            finishChoice()
        }
    }

    private func finishChoice() {
        guard let c = chooseSetup else { return }
        signingIn = false
        chooseSetup = nil
        TokenStore.inQuestion = nil
        lostReply = nil
        finishSignIn(SignInPoll(status: "approved", token: c.token, email: c.email, outcome: "signed-in"))
    }

    private func works(_ token: String) async throws -> Bool {
        do {
            _ = try await Api(token: token).me()
            return true
        } catch let e as ApiError where e.status == 401 {
            return false
        }
    }

    private func cancelChoice(_ new: String, keeping anon: String) {
        guard !signingIn else { return }
        let gen = session
        signInError = nil
        signingIn = true
        Task {
            do {
                let macs = try await works(anon)
                let joined = macs ? false : try await works(new)
                guard gen == session, chooseSetup?.token == new else { return }
                if joined { finishChoice() } else { dropSignIn() }
            } catch {
                guard gen == session, chooseSetup?.token == new else { return }
                signingIn = false
                signInError = failureMessage(error)
            }
        }
    }

    private static var notKept: String {
        guard TokenStore.inTheWay else {
            return L("Couldn't save the sign-in on this Mac. Check that there's enough disk space, then try again.")
        }
        return L(
            "Couldn't save the sign-in on this Mac, because an old file is in the way. In Finder, delete %@, then try again.",
            (TokenStore.fileURL.path as NSString).abbreviatingWithTildeInPath)
    }

    private func finishSignIn(_ p: SignInPoll) {
        let joins = p.outcome != "created" && anonToken != nil
        anonToken = nil
        signInWaiting = nil
        guard let token = p.token else {
            Marks.startFailed()
            signInError = L("That sign-in was already used. Send a new one.")
            return
        }
        guard TokenStore.write(token) else {
            Marks.startFailed()
            giveBack(token)
            signInError = Self.notKept
            signInNotKept = paired
            return
        }
        let wasDeleting = deleting
        if joins { forgetAccount() } else { startOver() }
        if wasDeleting {
            deleteError = L(
                "Your account wasn't deleted, because this Mac had just signed in as %@. To delete it, open the account page.",
                p.email ?? "")
        }
        needsSetup = p.outcome == "created"
        anonymous = false
        paired = true
        if locator.undecided { locator.ask() }
        kick()
    }

    func cancelSignIn() {
        Marks.startFailed()
        if lostReply == .answer, let new = chooseSetup?.token, let anonToken { return cancelChoice(new, keeping: anonToken) }
        dropSignIn()
    }

    private func dropSignIn() {
        signInTask?.cancel()
        signInRequest = nil
        signInWaiting = nil
        signingIn = false
        codeOnItsWay = false
        pollOnItsWay = false
        signInError = nil
        anonToken = nil
        if lostReply == .answer { lostReply = nil }
        guard let asked = chooseSetup?.token else { return }
        chooseSetup = nil
        TokenStore.inQuestion = nil
        giveBack(asked)
    }

    @ObservationIgnored var giveBackAfterS: [TimeInterval] = [0, 5, 60, 600, 3600]

    private func giveBack(_ token: String?, signingOut: Bool = false) {
        guard let token else { return }
        let waits = giveBackAfterS
        Task {
            for wait in waits {
                try? await Task.sleep(for: .seconds(max(wait, Quiet.until(.signIn).timeIntervalSinceNow, 0)))
                if await end(token, signingOut: signingOut) { return }
            }
        }
    }

    private func end(_ token: String, signingOut: Bool = false) async -> Bool {
        if signingOut || TokenStore.read() != token {
            guard (try? await Api(token: token).logout()) != nil else { return false }
        }
        if TokenStore.inQuestion == token { TokenStore.inQuestion = nil }
        return true
    }

    func endLeftQuestion() { giveBack(TokenStore.inQuestion) }

    func settleQuestion() async {
        while signInsOnTheirWay > 0 { try? await Task.sleep(for: .milliseconds(20)) }
        guard let asked = chooseSetup?.token else { return }
        if lostReply == .answer, let anonToken {
            let macs = try? await works(anonToken)
            guard let macs, chooseSetup?.token == asked else { return }
            if !macs { return finishChoice() }
        }
        chooseSetup = nil
        dropSignIn()
        TokenStore.inQuestion = asked
        _ = await end(asked)
    }

    private func isStillHere(_ gen: Int) -> Bool {
        _ = currentToken()
        return gen == session && (anonToken == nil || TokenStore.exists)
    }

    @ObservationIgnored var signInPollS: TimeInterval = 3

    private func pollSignIn(_ r: SignInRequest, for held: String?, in gen: Int) async {
        let until = Date().addingTimeInterval(15 * 60)
        let email = signInWaiting?.email ?? ""
        while Date() < until || codeOnItsWay {
            try? await Task.sleep(for: .seconds(signInPollS))
            if Task.isCancelled || signInRequest != r { return }
            pollOnItsWay = true
            signInsOnTheirWay += 1
            var p: SignInPoll?
            do { p = try await Task { try await Api(token: nil).signInPoll(r) }.value } catch {
                noteLost(error, r, for: email, under: held, in: gen)
            }
            signInsOnTheirWay -= 1
            if Task.isCancelled || signInRequest != r {
                if let p { cameLate(p, for: held, in: gen) }
                return
            }
            pollOnItsWay = false
            let codeWasExpired = signingIn && !codeOnItsWay
            switch p?.status {
            case "approved":
                if let p { signedIn(p) }
                return
            case "denied":
                dropSignIn()
                signInError = L("The sign-in was cancelled from the email. If that was you, send a new one.")
                return
            case _ where codeWasExpired:
                return requestExpired()
            case nil, "pending":
                continue
            case _ where codeOnItsWay:
                continue
            default:
                return requestExpired()
            }
        }
        if signInRequest == r { requestExpired() }
    }

    var canSignOut: Bool { paired && !anonymous }

    func hasNoEmail(_ me: Me?) -> Bool { anonymous || me?.anonymous == true }

    func unpair(askedIn asked: Int? = nil) {
        let before = asked ?? session
        let last = lastToken
        let token = currentToken() ?? last
        guard session == before else { return }
        stop()
        TokenStore.write(nil)
        clearLocal()
        giveBack(token, signingOut: true)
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
        paired = false
        target = .plan
        showNearby = false
    }

    func forgetAccount() {
        session += 1
        dropSignIn()
        lastToken = nil
        signInNotKept = false
        lostReply = nil
        deleting = false
        deleteError = nil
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
        dayAsked = 0
        dayPlace = nil
        dayFailures = 0
        listIsForElsewhere = false
        removed = nil
        removedTask?.cancel()
        removeFailed = nil
        leaving = []
        goneBefore = [:]
        undone = []
        putBackByHand = []
        awayBefore = nil
        newestRemoval = [:]
        newestUndo = [:]
        takenOut = [:]
        putBack = [:]
        newestList = []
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
        reportSending = true
        let gen = session
        Task {
            defer { reportSending = false }
            do {
                try await Api(token: token).report(reason: reason, note: note, answer: reported)
                guard gen == session else { return }
                reporting = false
                reportSent = true
                reportClear?.cancel()
                reportClear = Task {
                    try? await Task.sleep(for: .seconds(6))
                    if !Task.isCancelled { reportSent = false }
                }
            } catch {
                guard gen == session else { return }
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
            await settleQuestion()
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
                        if error == nil { error = L("Offline") }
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

    private func next(_ t: Target, _ api: Api, _ here: Here, second: Bool) async throws -> NextAnswer {
        let (gen, cards) = (session, cardsTaken)
        do {
            return try await api.next(t, lat: here.lat, lon: here.lon, acc: here.acc)
        } catch {
            let cancelled = Task.isCancelled || error is CancellationError || (error as? URLError)?.code == .cancelled
            let overtaken = t == .plan && cards != cardsTaken
            if gen == session, !second, !cancelled, !overtaken { couldNotCheck(t) }
            throw error
        }
    }

    private func couldNotCheck(_ t: Target) {
        guard answers[t]?.refreshFailed == false else { return }
        answers[t]?.refreshFailed = true
        if t == .plan, let plan, let token = lastToken { Kept.couldNotCheck(plan, for: token) }
    }

    private func ask(_ api: Api, _ mine: Flight, _ here: Here, located: Bool, second: Bool = false) async -> Fetch {
        let (gen, notes) = (session, lostNotes)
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
                let a = try await next(mine.target, api, here, second: second)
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
                let before = cardsTaken
                let p = try await next(.plan, api, here, second: second)
                guard gen == session else { return .skipped }
                if cardsTaken != before {
                    rerun = rerun ?? false
                } else if let token = api.token {
                    took(p, from: here, token: token)
                }
                Marks.shown(.launchFreshCard)
                let newPlaces = p.places ?? []
                if newPlaces != places { places = newPlaces }
                if case .place(let key) = target, !places.contains(where: { $0.key == key }) { target = .plan }
                if !located && p.mode != "rest" { rerun = rerun ?? false }
            }
            stillAnswers(askedAt: notes)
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
            let joining = lostReply != .delete && anonToken == api.token && (signInRequest != nil || chooseSetup != nil)
            if deleting || signInsOnTheirWay > 0 || joining { return .failed }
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
        let (gen, notes) = (session, lostNotes)
        dayAsking?.task.cancel()
        dayWaiting = nil
        dayFetched = Date()
        dayFrom = here
        listsAsked += 1
        let asked = listsAsked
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
