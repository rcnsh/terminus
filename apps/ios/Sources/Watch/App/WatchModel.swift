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
    private var nearbyAsks = 0
    private var nearbyShown = 0
    private(set) var nearbyAt: Date?
    private(set) var loading = false
    private(set) var error: String?
    private(set) var signalling = false
    private(set) var pairing = false
    private var redeeming = false
    private var signOuts = 0
    private var waitingCode: WatchHandoff.Code?
    private(set) var pairError: String?
    private var session = 0
    private var placeChoices: [String: Int] = [:]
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

    func load() async {
        guard paired, let token = TokenStore.read() else { return }
        let gen = session
        let v = view
        loading = true
        defer { if gen == session { loading = false } }
        let loc = await WatchLocation.fix()
        switch v {
        case .plan:
            let before = Lang.pref
            let drawn = WatchPlan.Drawn()
            await WatchPlan.refresh()
            guard gen == session else { return }
            if TokenStore.read() != token { return syncSignedOut() }
            plan = WidgetStore.plan()?.0
            if view == v { error = WidgetStore.error }
            if Lang.pref != before { lang = Lang.pref }
            if WatchPlan.Drawn() != drawn { WatchPlan.redraw() }
        case .nearby:
            nearbyAsks += 1
            let mine = nearbyAsks
            do {
                let from = loc.flatMap { $0.isWornOut ? nil : $0 }
                let (reply, _) = try await Api(token: token).nearby(lat: from?.lat, lon: from?.lon, acc: from?.acc)
                guard gen == session, view == v, mine > nearbyShown else { return }
                nearbyShown = mine
                nearby = reply.stops
                nearHome = reply.home
                nearbyAt = ServerClock.now
                error = nil
            } catch {
                guard mine > nearbyShown else { return }
                handle(error, token: token, gen: gen, on: v)
            }
        case .place(let key, _):
            let choices = placeChoices[key]
            do {
                let a = try await Api(token: token).next(.place(key: key), lat: loc?.lat, lon: loc?.lon, acc: loc?.acc)
                guard gen == session, choices == placeChoices[key] else { return }
                placeAnswers[key] = a
                if view == v { error = nil }
            } catch {
                let cancelled = error is CancellationError || (error as? URLError)?.code == .cancelled
                if gen == session, choices == placeChoices[key], !cancelled { placeAnswers[key]?.refreshFailed = true }
                handle(error, token: token, gen: gen, on: v)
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

    private func handle(_ e: Error, token: String, gen: Int, on v: View) {
        guard gen == session else { return }
        if let e = e as? ApiError, e.status == 401 {
            WatchSession.rejected(token)
            syncSignedOut()
        } else if e is CancellationError || (e as? URLError)?.code == .cancelled || view != v {
        } else {
            error = failureMessage(e, otherwise: L("Offline"))
        }
    }

    func choose(_ to: StepTarget?, trip: String) {
        guard let token = TokenStore.read(), !signalling else { return }
        signalling = true
        error = nil
        let gen = session
        let v = view
        Task {
            defer { if gen == session { signalling = false } }
            let loc = WidgetStore.location
            do {
                let a = try await Api(token: token).step(trip: trip, to: to, lat: loc?.lat, lon: loc?.lon, acc: loc?.acc)
                guard gen == session else { return }
                if case .place(let key, _) = v, trip.hasPrefix("place:") || trip.hasPrefix("to:") {
                    placeChoices[key, default: 0] += 1
                    placeAnswers[key] = a
                } else {
                    WidgetStore.pressCards += 1
                    WidgetStore.keep(a)
                    plan = a
                    WatchPlan.redraw()
                }
            } catch {
                handle(error, token: token, gen: gen, on: v)
            }
        }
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
        if paired { plan = WidgetStore.plan()?.0 ?? plan }
        if view == .plan, WidgetStore.error == nil { error = nil }
        if lang != Lang.pref { lang = Lang.pref }
    }

    private var watchName: String { "Apple Watch" }
}
