import Foundation
import WidgetKit

enum WatchPlan {
    static func kept() -> (NextAnswer, Date)? {
        WidgetStore.plan().map { ($0.0, $0.1.addingTimeInterval(ServerClock.skew)) }
    }

    static func due(now: Date = ServerClock.now) -> Bool {
        let k = kept()
        return WidgetTiming.due(k?.0, fetchedAt: k?.1, now: now)
    }

    static func justFailed(now: Date = Date()) -> Bool {
        WidgetStore.failedAt.map { (0..<WidgetTiming.minReload).contains(now.timeIntervalSince($0)) } ?? false
    }

    static func refreshIfDue() async {
        guard !justFailed(), TokenStore.read() != nil, Date() >= Quiet.until(.app), due() else { return }
        await refresh()
    }

    enum Refreshed: Sendable {
        case kept(asked: ContinuousClock.Instant)
        case missed(any Error)
        case unchanged
    }

    private static let fetching = Mutex<Task<Refreshed, Never>?>(nil)

    @discardableResult
    static func refresh() async -> Refreshed {
        if let (_, at) = WidgetStore.plan(), -at.timeIntervalSinceNow < WidgetStore.recent, WidgetStore.error == nil { return .unchanged }
        let task = fetching.withLock { t in
            if let t { return t }
            let new = Task {
                let refreshed = await fetch()
                fetching.withLock { $0 = nil }
                return refreshed
            }
            t = new
            return new
        }
        return await task.value
    }

    private static func fetch() async -> Refreshed {
        guard let token = TokenStore.read() else { return .unchanged }
        let asked = ContinuousClock.now
        let loc = WidgetStore.location
        let presses = WidgetStore.pressCards
        let check = WidgetStore.checking(token)
        let written = Mutex<String?>(nil)
        do {
            let a = try await Api(token: token, fast: inExtension).next(.plan, lat: loc?.lat, lon: loc?.lon, acc: loc?.acc) { r in
                written.withLock { $0 = r.value(forHTTPHeaderField: "content-language") }
            }
            guard TokenStore.read() == token, presses == WidgetStore.pressCards else { return .unchanged }
            WidgetStore.keep(a)
            follow(written.withLock { $0 })
            return .kept(asked: asked)
        } catch let e as ApiError where e.status == 401 {
            WatchSession.rejected(token)
            return .unchanged
        } catch let e as ApiError {
            WidgetStore.failed(check, saying: e.message)
            return .missed(e)
        } catch is DecodingError {
            WidgetStore.failed(check, saying: L("Unexpected response from terminus"))
            return .unchanged
        } catch {
            if !Task.isCancelled { WidgetStore.failed(check, saying: L("Offline")) }
            return .missed(error)
        }
    }

    @discardableResult
    static func follow(_ contentLanguage: String?) -> Bool {
        guard let c = contentLanguage else { return false }
        let pref = c.hasPrefix("zh") ? "zh" : "en"
        guard Lang.pref != pref else { return false }
        Lang.pref = pref
        return true
    }

    nonisolated(unsafe) static var reload: @Sendable () -> Void = { WidgetCenter.shared.reloadAllTimelines() }

    static func redraw() { reload() }

    struct Drawn: Equatable {
        private let answerAt = WidgetStore.answerAt
        private let error = WidgetStore.error
        private let failed = WidgetStore.plan()?.0.refreshFailed
        private let lang = Lang.pref
    }

    static var inExtension: Bool { Bundle.main.bundlePath.hasSuffix(".appex") }
}

enum WatchSession {
    private static var d: UserDefaults { Shared.defaults }

    static var signedOutReason: String? {
        get { d.string(forKey: "watch.signedOutReason") }
        set { d.set(newValue, forKey: "watch.signedOutReason") }
    }

    static var out: WatchHandoff.Out? {
        get { d.string(forKey: "watch.out").flatMap(WatchHandoff.Out.init) }
        set { d.set(newValue?.rawValue, forKey: "watch.out") }
    }

    static var state: WatchHandoff.State { WatchHandoff.State(signedIn: TokenStore.read() != nil, out: out) }

    static func signedIn(token: String, lang: String, clock: String) -> Bool {
        clearLocal()
        guard TokenStore.save(token) else {
            WatchPlan.redraw()
            return false
        }
        Lang.pref = lang
        Clock.pref = clock
        signedOutReason = nil
        out = nil
        WatchPlan.redraw()
        return true
    }

    static func rejected(_ token: String) {
        guard TokenStore.read() == token else { return }
        clearLocal()
        signedOutReason = signedOutHere
        out = .server
        WatchPlan.redraw()
    }

    static func signOut() {
        let token = TokenStore.read()
        clearLocal()
        signedOutReason = nil
        out = .you
        WatchPlan.redraw()
        if let token { SignOuts.send(token) }
    }

    private static func clearLocal() {
        TokenStore.clear()
        WidgetStore.forget()
        Shared.lastAnswer = nil
        Shared.lastDay = nil
    }
}
