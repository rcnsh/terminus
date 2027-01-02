import Foundation
import Observation

@MainActor @Observable
final class WatchModel {
    static let shared = WatchModel()

    enum View: Hashable {
        case plan
        case nearby
        case place(key: String, label: String)

        var label: String {
            switch self {
            case .plan: L("Next")
            case .nearby: L("Nearby")
            case .place(_, let label): label
            }
        }

        var target: Target? {
            switch self {
            case .plan: .plan
            case .nearby: nil
            case .place(let key, _): .place(key: key)
            }
        }
    }

    private(set) var paired = TokenStore.read() != nil
    private(set) var signedOutReason = WatchSession.signedOutReason
    var view: View = .plan
    private(set) var placeAnswers: [String: NextAnswer] = [:]
    private(set) var plan: NextAnswer?
    private(set) var nearby: [NearbyStop]?
    private(set) var nearHome: NearHome?
    private var nearbyShown = CardOrder.Place.start
    private(set) var nearbyAt: Date?
    private(set) var loading = false
    private(set) var error: String?
    private(set) var signalling = false
    private(set) var choice: BusChoice?
    private(set) var lostChoice: String?
    private var toldOf: BusChoice?
    private(set) var link = Wire.up
    private(set) var whenBack: Task<Void, Never>?
    var savedTimes: SavedTimes? { .of(link, answer, choice: choice, on: view.target) }
    private(set) var pairing = false
    private var redeeming = false
    private var signOuts = 0
    private var waitingCode: WatchHandoff.Code?
    private(set) var pairError: String?
    private var session = 0
    private var cards = CardOrder()
    private var reachedAt = CardOrder.Place.start
    private var lostAt = CardOrder.Place.start
    private(set) var lang = Lang.pref

    init() {
        plan = paired ? WidgetStore.plan()?.0 : nil
    }

    var places: [Place] { plan?.places ?? [] }

    var answer: NextAnswer? {
        switch view {
        case .plan: plan
        case .nearby: nil
        case .place(let key, _): placeAnswers[key]
        }
    }

    private func shown(on target: Target) -> NextAnswer? {
        if case .place(let key) = target { placeAnswers[key] } else { plan }
    }

    var shows: NowShows {
        let now = ServerClock.now
        return NowShows.of(
            nearby: view == .nearby, answer: answer, onPlan: view == .plan, paired: paired, error: error, loading: loading, day: nil,
            now: now)
    }

    var oldWords: String { error == nil ? L("Updating times…") : L("These times are old") }

    func choose(_ v: View) {
        guard v != view else { return }
        view = v
        error = nil
    }

    func load() async { await load(isWhenBack: false) }

    private func load(isWhenBack: Bool) async {
        guard paired, let token = TokenStore.read() else { return }
        let gen = session
        let v = view
        loading = true
        defer { if gen == session { loading = false } }
        let loc = await WatchLocation.fix()
        guard !isWhenBack || !Task.isCancelled else { return }
        let asked = CardOrder.next()
        switch v {
        case .plan:
            let before = Lang.pref
            let drawn = WatchPlan.Drawn()
            let refreshed = await WatchPlan.refresh(after: max(lostAt, choice?.lostAt ?? .start))
            guard gen == session, !isWhenBack || !Task.isCancelled else { return }
            if TokenStore.read() != token { return syncSignedOut() }
            if case .missed(let e, let asked) = refreshed { notReached(e, asked: asked, isWhenBack: isWhenBack) }
            showKept()
            if view == v { error = WidgetStore.error }
            if Lang.pref != before { lang = Lang.pref }
            if WatchPlan.Drawn() != drawn { WatchPlan.redraw() }
        case .nearby:
            do {
                let from = loc.flatMap { $0.isWornOut ? nil : $0 }
                let (reply, _) = try await Api(token: token).nearby(lat: from?.lat, lon: from?.lon, acc: from?.acc)
                guard gen == session else { return }
                reached(asked)
                guard view == v, asked > nearbyShown else { return }
                nearbyShown = asked
                nearby = reply.stops
                nearHome = reply.home
                nearbyAt = ServerClock.now
                error = nil
            } catch {
                handle(error, asked: asked, token: token, gen: gen, on: asked > nearbyShown ? v : nil, isWhenBack: isWhenBack)
            }
        case .place(let key, _):
            let target = Target.place(key: key)
            do {
                let a = try await Api(token: token).next(target, lat: loc?.lat, lon: loc?.lon, acc: loc?.acc)
                guard gen == session else { return }
                reached(asked)
                guard cards.takes(asked, on: target) else { return }
                placeAnswers[key] = a
                if view == v { error = nil }
                hear(a, on: target, asked: asked)
            } catch {
                let cancelled = error is CancellationError || (error as? URLError)?.code == .cancelled
                let isNews = cards.isNews(asked, on: target)
                if gen == session, isNews, !cancelled { placeAnswers[key]?.refreshFailed = true }
                handle(error, asked: asked, token: token, gen: gen, on: isNews ? v : nil, isWhenBack: isWhenBack)
            }
        }
    }

    private static let roomForTheNextReply: TimeInterval = 15
    static let nearbyOldS = NearbyShared.refetch + roomForTheNextReply

    func counted(_ stops: [NearbyStop], _ now: Date) -> [NearbyStop] {
        stops.map { $0.aged(got: nearbyAt, now: now, old: Self.nearbyOldS) }
    }

    func nextLoad(now: Date = ServerClock.now) -> TimeInterval {
        let wait: TimeInterval
        switch view {
        case .nearby:
            wait = NearbyShared.refetch
        case .plan:
            if let (a, at) = WatchPlan.kept() {
                wait = WidgetTiming.nextRefreshAt(a, fetchedAt: at, now: now).timeIntervalSince(now)
            } else {
                wait = WidgetTiming.fallback
            }
        case .place(let key, _):
            wait =
                placeAnswers[key].map { WidgetTiming.nextRefreshAt($0, fetchedAt: now, now: now).timeIntervalSince(now) }
                ?? WidgetTiming.fallback
        }
        return max(wait, Quiet.wait(), WidgetTiming.minGap)
    }

    func follow() async {
        while !Task.isCancelled {
            await load()
            try? await Task.sleep(for: .seconds(nextLoad()))
        }
    }

    private func handle(_ e: Error, asked: CardOrder.Place, token: String, gen: Int, on v: View?, isWhenBack: Bool = false) {
        guard gen == session else { return }
        if let e = e as? ApiError, e.status == 401 {
            WatchSession.rejected(token)
            syncSignedOut()
        } else if !(e is CancellationError), (e as? URLError)?.code != .cancelled {
            notReached(e, asked: asked, isWhenBack: isWhenBack)
            if view == v { error = failureMessage(e, otherwise: L("Offline")) }
        }
    }

    private static let noConnection: Set<URLError.Code> = [.notConnectedToInternet, .dataNotAllowed, .internationalRoamingOff]

    private func reached(_ asked: CardOrder.Place) {
        guard asked > lostAt else { return }
        reachedAt = max(reachedAt, asked)
        stopWaiting()
    }

    private func stopWaiting() {
        link = .up
        whenBack?.cancel()
        whenBack = nil
    }

    private func notReached(_ e: Error, asked: CardOrder.Place, isWhenBack: Bool = false) {
        let code = (e as? URLError)?.code
        guard code != .cancelled, !(e is CancellationError), asked > max(reachedAt, lostAt) else { return }
        link = code.map(Self.noConnection.contains) == true ? .down : .up
        guard link == .down || code == .networkConnectionLost else { return }
        lostAt = asked
        if !isWhenBack { refreshWhenBack() }
    }

    private func refreshWhenBack() {
        whenBack?.cancel()
        whenBack = Task {
            if let token = TokenStore.read(), (try? await Api(token: token).waitForConnection()) != nil, !Task.isCancelled {
                await load(isWhenBack: true)
            }
            if !Task.isCancelled { whenBack = nil }
        }
    }

    func choose(_ to: StepTarget?, trip: String) {
        guard let token = TokenStore.read(), !signalling, savedTimes == nil else { return }
        signalling = true
        error = nil
        let gen = session
        let v = view
        let target = trip.hasPrefix("place:") || trip.hasPrefix("to:") ? v.target ?? .plan : .plan
        let one = BusChoice(target: target, trip: trip, to: to, from: answer?.card?.compare)
        (choice, lostChoice) = (one, nil)
        Task {
            let loc = WidgetStore.location
            do {
                let ended = try await one.settled(
                    by: {
                        let a = try await Api(token: token).step(trip: trip, to: to, lat: loc?.lat, lon: loc?.lon, acc: loc?.acc)
                        guard gen == session else { return a }
                        return show(a, on: target, savedBy: one) ? a : nil
                    },
                    readBack: {
                        guard gen == session else { throw CancellationError() }
                        let check = WidgetStore.checking(token)
                        do {
                            let a = try await Api(token: token, fast: true).next(target, lat: loc?.lat, lon: loc?.lon, acc: loc?.acc)
                            guard gen == session else { return a }
                            return show(a, on: target, asked: check.asked) ? a : nil
                        } catch {
                            if gen == session { couldNotCheck(target, error, check) }
                            throw error
                        }
                    }, shown: { shown(on: target) },
                    checking: { if gen == session { choice = $0 } })
                guard gen == session, one.isStillSent(as: choice) else { return }
                ends(ended)
                signalling = false
            } catch {
                guard gen == session else { return }
                (choice, signalling) = (nil, false)
                handle(error, asked: one.asked, token: token, gen: gen, on: v)
            }
        }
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

    func lostElsewhere() -> String? {
        guard let choice, choice.isLost, choice != toldOf else { return nil }
        toldOf = choice
        return choice.target == view.target ? nil : choice.said(over: shown(on: choice.target)?.card?.compare)
    }

    private func hear(_ a: NextAnswer, on target: Target, asked: CardOrder.Place) {
        guard let was = choice else { return }
        ends(was.heard(a, on: target, asked: asked))
        if was.isSending, choice?.isSending != true { signalling = false }
    }

    private func showKept() {
        plan = WidgetStore.plan()?.0
        guard let plan, WidgetStore.askedAt > lostAt else { return }
        reached(WidgetStore.askedAt)
        hear(plan, on: .plan, asked: WidgetStore.askedAt)
    }

    private func show(_ a: NextAnswer, on target: Target, savedBy one: BusChoice) -> Bool {
        reached(one.asked)
        if case .place(let key) = target {
            guard cards.takes(save: one.asked, on: target).place != nil else { return false }
            placeAnswers[key] = a
        } else {
            WidgetStore.keep(a)
            plan = WidgetStore.plan()?.0
            WatchPlan.redraw()
        }
        answered(on: target)
        return true
    }

    private func show(_ a: NextAnswer, on target: Target, asked: CardOrder.Place) -> Bool {
        reached(asked)
        if case .place(let key) = target {
            guard cards.takes(asked, on: target) else { return false }
            placeAnswers[key] = a
            answered(on: target)
            hear(a, on: target, asked: asked)
            return true
        } else {
            let isKept = WidgetStore.keep(a, asked: asked)
            showKept()
            if isKept {
                answered(on: target)
                WatchPlan.redraw()
            }
            return isKept
        }
    }

    private func answered(on target: Target) { if view.target == target { error = nil } }

    private func couldNotCheck(_ target: Target, _ e: Error, _ check: WidgetStore.Check) {
        guard (e as? ApiError)?.status != 401 else { return }
        notReached(e, asked: check.asked)
        let said = failureMessage(e, otherwise: L("Offline"))
        if case .place(let key) = target {
            guard cards.isNews(check.asked, on: target) else { return }
            placeAnswers[key]?.refreshFailed = true
        } else {
            WidgetStore.failed(check, saying: said)
            showKept()
            guard check.asked > WidgetStore.askedAt else { return }
        }
        if view.target == target { error = said }
    }

    func redeem(_ c: WatchHandoff.Code) async {
        guard !redeeming else {
            waitingCode = c
            return
        }
        redeeming = true
        defer { (redeeming, pairing) = (false, false) }
        var next: WatchHandoff.Code? = c
        while let c = next {
            pairing = true
            pairError = nil
            let old = TokenStore.read()
            let before = signOuts
            do {
                let token = try await Api(token: nil).pair(code: c.code, name: watchName).token
                if before == signOuts {
                    let kept = takeUp(token, c)
                    if let old, old != token { SignOuts.send(old) }
                    if kept {
                        await load()
                    } else {
                        SignOuts.send(token)
                        pairError = L("Couldn't save. Try again.")
                    }
                } else {
                    SignOuts.send(token)
                }
            } catch {
                if before == signOuts { pairError = failureMessage(error) }
            }
            next = waitingCode
            waitingCode = nil
        }
    }

    private func takeUp(_ token: String, _ c: WatchHandoff.Code) -> Bool {
        guard WatchSession.signedIn(token: token, lang: c.lang, clock: c.clock) else {
            syncSignedOut()
            return false
        }
        session += 1
        signalling = false
        (choice, lostChoice) = (nil, nil)
        stopWaiting()
        paired = true
        signedOutReason = nil
        lang = Lang.pref
        view = .plan
        plan = nil
        placeAnswers = [:]
        nearby = nil
        nearHome = nil
        error = nil
        PhoneLink.shared.report()
        return true
    }

    func signOut() {
        signOuts += 1
        waitingCode = nil
        pairing = false
        WatchSession.signOut()
        syncSignedOut()
    }

    func syncSignedOut() {
        guard TokenStore.read() == nil else { return }
        session += 1
        signalling = false
        (choice, lostChoice) = (nil, nil)
        stopWaiting()
        paired = false
        signedOutReason = WatchSession.signedOutReason
        view = .plan
        plan = nil
        placeAnswers = [:]
        nearby = nil
        nearHome = nil
        error = nil
        PhoneLink.shared.report()
    }

    func reopened() {
        if paired && TokenStore.read() == nil { syncSignedOut() }
        if paired, WidgetStore.plan() != nil { showKept() }
        if view == .plan, WidgetStore.error == nil { error = nil }
        if lang != Lang.pref { lang = Lang.pref }
    }

    private var watchName: String { "Apple Watch" }
}
