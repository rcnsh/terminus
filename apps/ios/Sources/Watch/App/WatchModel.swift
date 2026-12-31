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
    private(set) var nearbyFromHome = false
    private(set) var nearbyAt: Date?
    private(set) var loading = false
    private(set) var error: String?
    private(set) var signalling = false
    private(set) var choice: BusChoice?
    private(set) var link = Wire.up
    private(set) var whenBack: Task<Void, Never>?
    var savedTimes: SavedTimes? { .of(link, answer, choice: choice, on: view.target) }
    private(set) var pairing = false
    private var redeeming = false
    private var signOuts = 0
    private var waitingCode: WatchHandoff.Code?
    private(set) var pairError: String?
    private var session = 0
    private var placeChoices: [String: Int] = [:]
    private var shownAsked: [Target: ContinuousClock.Instant] = [:]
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
        let asked = ContinuousClock.now
        switch v {
        case .plan:
            let before = Lang.pref
            let drawn = WatchPlan.Drawn()
            let refreshed = await WatchPlan.refresh()
            guard gen == session, !isWhenBack || !Task.isCancelled else { return }
            if TokenStore.read() != token { return syncSignedOut() }
            plan = WidgetStore.plan()?.0
            if view == v { error = WidgetStore.error }
            switch refreshed {
            case .missed(let e): notReached(e, isWhenBack: isWhenBack)
            case .kept(let asked):
                reached()
                shownAsked[.plan] = asked
                if let plan { choice = choice?.heard(plan, on: .plan, asked: asked) }
            case .unchanged: break
            }
            if Lang.pref != before { lang = Lang.pref }
            if WatchPlan.Drawn() != drawn { WatchPlan.redraw() }
        case .nearby:
            do {
                let (stops, _) = try await Api(token: token).nearby(lat: loc?.lat, lon: loc?.lon, acc: loc?.acc)
                guard gen == session else { return }
                reached()
                guard view == v else { return }
                nearby = stops
                nearbyFromHome = !stops.isEmpty && (loc == nil || !Api.takesPlace(acc: loc?.acc))
                nearbyAt = ServerClock.now
                error = nil
            } catch {
                handle(error, token: token, gen: gen, on: v, isWhenBack: isWhenBack)
            }
        case .place(let key, _):
            let choices = placeChoices[key]
            do {
                let a = try await Api(token: token).next(.place(key: key), lat: loc?.lat, lon: loc?.lon, acc: loc?.acc)
                guard gen == session else { return }
                reached()
                guard choices == placeChoices[key] else { return }
                placeAnswers[key] = a
                shownAsked[.place(key: key)] = asked
                if view == v { error = nil }
                choice = choice?.heard(a, on: .place(key: key), asked: asked)
            } catch {
                let cancelled = error is CancellationError || (error as? URLError)?.code == .cancelled
                if gen == session, choices == placeChoices[key], !cancelled { placeAnswers[key]?.refreshFailed = true }
                handle(error, token: token, gen: gen, on: v, isWhenBack: isWhenBack)
            }
        }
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

    private func handle(_ e: Error, token: String, gen: Int, on v: View, isWhenBack: Bool = false) {
        guard gen == session else { return }
        if let e = e as? ApiError, e.status == 401 {
            WatchSession.rejected(token)
            syncSignedOut()
        } else if !(e is CancellationError), (e as? URLError)?.code != .cancelled {
            notReached(e, isWhenBack: isWhenBack)
            if view == v { error = failureMessage(e, otherwise: L("Offline")) }
        }
    }

    private static let noConnection: Set<URLError.Code> = [.notConnectedToInternet, .dataNotAllowed, .internationalRoamingOff]

    private func reached() {
        link = .up
        whenBack?.cancel()
        whenBack = nil
    }

    private func notReached(_ e: Error, isWhenBack: Bool = false) {
        let code = (e as? URLError)?.code
        guard code != .cancelled, !(e is CancellationError) else { return }
        link = code.map(Self.noConnection.contains) == true ? .down : .up
        if !isWhenBack, link == .down || code == .networkConnectionLost { refreshWhenBack() }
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
        let one = BusChoice(target: target, trip: trip, to: to, was: answer?.card?.compare?.chosen)
        choice = one
        Task {
            let loc = WidgetStore.location
            let pressed = ContinuousClock.now
            do {
                let ended = try await one.settled(
                    by: {
                        let a = try await Api(token: token).step(trip: trip, to: to, lat: loc?.lat, lon: loc?.lon, acc: loc?.acc)
                        if gen == session { show(a, on: target, asked: pressed) }
                        return a
                    },
                    readBack: {
                        guard gen == session else { throw CancellationError() }
                        let (check, asked) = (WidgetStore.checking(token), ContinuousClock.now)
                        do {
                            let a = try await Api(token: token, fast: true).next(target, lat: loc?.lat, lon: loc?.lon, acc: loc?.acc)
                            if gen == session, isNews(target, asked: asked) { show(a, on: target, asked: asked) }
                            return a
                        } catch {
                            if gen == session, isNews(target, asked: asked) { couldNotCheck(target, error, check) }
                            throw error
                        }
                    }, checking: { if gen == session { choice = $0 } })
                guard gen == session else { return }
                (choice, signalling) = (.ended(ended, over: choice), false)
            } catch {
                guard gen == session else { return }
                (choice, signalling) = (nil, false)
                handle(error, token: token, gen: gen, on: v)
            }
        }
    }

    func forgetChoice() { if choice?.isLost == true { choice = nil } }

    private func isNews(_ target: Target, asked: ContinuousClock.Instant) -> Bool { shownAsked[target].map { $0 < asked } ?? true }

    private func show(_ a: NextAnswer, on target: Target, asked: ContinuousClock.Instant) {
        reached()
        shownAsked[target] = asked
        if case .place(let key) = target {
            placeChoices[key, default: 0] += 1
            placeAnswers[key] = a
        } else {
            WidgetStore.pressCards += 1
            WidgetStore.keep(a)
            plan = a
            WatchPlan.redraw()
        }
    }

    private func couldNotCheck(_ target: Target, _ e: Error, _ check: WidgetStore.Check) {
        guard (e as? ApiError)?.status != 401 else { return }
        notReached(e)
        let said = failureMessage(e, otherwise: L("Offline"))
        if case .place(let key) = target {
            placeAnswers[key]?.refreshFailed = true
        } else {
            WidgetStore.failed(check, saying: said)
            WidgetStore.pressCards += 1
            plan = WidgetStore.plan()?.0 ?? plan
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
        choice = nil
        reached()
        paired = true
        signedOutReason = nil
        lang = Lang.pref
        view = .plan
        plan = nil
        placeAnswers = [:]
        shownAsked = [:]
        nearby = nil
        nearbyFromHome = false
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
        choice = nil
        reached()
        paired = false
        signedOutReason = WatchSession.signedOutReason
        view = .plan
        plan = nil
        placeAnswers = [:]
        shownAsked = [:]
        nearby = nil
        nearbyFromHome = false
        error = nil
        PhoneLink.shared.report()
    }

    func reopened() {
        if paired && TokenStore.read() == nil { syncSignedOut() }
        if paired { plan = WidgetStore.plan()?.0 ?? plan }
        if lang != Lang.pref { lang = Lang.pref }
    }

    private var watchName: String { "Apple Watch" }
}
