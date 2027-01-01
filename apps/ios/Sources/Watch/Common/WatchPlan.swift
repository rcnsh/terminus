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
        case asked
        case missed(any Error, asked: CardOrder.Place)
    }

    private static let fetching = Mutex<(asked: CardOrder.Place, task: Task<Refreshed, Never>)?>(nil)

    @discardableResult
    static func refresh(after: CardOrder.Place = .start) async -> Refreshed {
        if let (_, at) = WidgetStore.plan(), WidgetStore.isRecent(at), WidgetStore.error == nil,
            WidgetStore.askedAt > after
        {
            return .asked
        }
        let task = fetching.withLock { now in
            if let now, now.asked > after { return now.task }
            let asked = CardOrder.next()
            let task = Task {
                let refreshed = await fetch(asked)
                fetching.withLock { if $0?.asked == asked { $0 = nil } }
                return refreshed
            }
            now = (asked, task)
            return task
        }
        return await task.value
    }

    private static func fetch(_ asked: CardOrder.Place) async -> Refreshed {
        guard let token = TokenStore.read() else { return .asked }
        let loc = WidgetStore.location
        let check = WidgetStore.checking(token, asked: asked)
        let written = Mutex<String?>(nil)
        do {
            let a = try await Api(token: token, fast: inExtension).next(.plan, lat: loc?.lat, lon: loc?.lon, acc: loc?.acc) { r in
                written.withLock { $0 = r.value(forHTTPHeaderField: "content-language") }
            }
            guard TokenStore.read() == token, WidgetStore.keep(a, asked: asked) else { return .asked }
            follow(written.withLock { $0 })
            return .asked
        } catch let e as ApiError where e.status == 401 {
            WatchSession.rejected(token)
            return .asked
        } catch let e as ApiError {
            WidgetStore.failed(check, saying: e.message)
            return .missed(e, asked: asked)
        } catch is DecodingError {
            WidgetStore.failed(check, saying: L("Unexpected response from terminus"))
            return .asked
        } catch {
            if !Task.isCancelled { WidgetStore.failed(check, saying: L("Offline")) }
            return .missed(error, asked: asked)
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
