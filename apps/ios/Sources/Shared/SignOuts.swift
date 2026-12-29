import Foundation

enum SignOuts {
    nonisolated(unsafe) static var waitsS: [TimeInterval] = [0, 5, 60, 600, 3_600]

    private static let trying = Mutex<[String: Bool]>([:])
    private static let asking = Mutex<Set<String>>([])

    static var waiting: Bool { !TokenStore.ended.isEmpty }

    static func stage(_ token: String, replaced: Bool) -> Bool {
        guard asking.withLock({ $0.insert(token).inserted }) else { return false }
        if TokenStore.keepEnded(token, replaced: replaced) { return true }
        asking.withLock { _ = $0.remove(token) }
        return false
    }

    static func finishStaging(_ token: String, retiring: Bool) {
        if !retiring { TokenStore.dropEnded(token) }
        asking.withLock { _ = $0.remove(token) }
        if retiring { retry(token) }
    }

    static func send(_ token: String, replaced: Bool = false) {
        if !TokenStore.keepEnded(token, replaced: replaced) { trying.withLock { $0[token] = replaced } }
        retry(token)
    }

    private static func retry(_ token: String) {
        let waits = waitsS
        Task.detached {
            for wait in waits {
                try? await Task.sleep(for: .seconds(max(wait, Quiet.until(.signIn).timeIntervalSinceNow)))
                if await end(token) { return }
            }
        }
    }

    private static var waitsForNewToken: Bool {
        guard Owner.untried.isNamed else { return false }
        return TokenStore.read() == nil ? !TokenStore.gone : Owner.untried.isHere
    }

    static func worked(_ token: String) {
        guard Owner.untried.names(token) else { return }
        Owner.untried.forget()
        Task.detached { await resume() }
    }

    static func resume() async {
        for token in TokenStore.ended { _ = await end(token) }
    }

    private static func end(_ token: String) async -> Bool {
        guard asking.withLock({ $0.insert(token).inserted }) else { return false }
        defer { asking.withLock { _ = $0.remove(token) } }
        guard let replaced = trying.withLock({ $0[token] }) ?? TokenStore.endedSessions[token] else { return true }
        guard !waitsForNewToken else { return false }
        let current = TokenStore.lookup(at: TokenStore.home(of: token) ?? Api.base)
        if current == .locked { return false }
        if current != .found(token) {
            do {
                try await Api(token: token).logout(replaced: replaced, discard: !replaced)
            } catch let e as ApiError where e.status == 401 || (!replaced && e.status == 409) {
            } catch {
                return false
            }
        }
        trying.withLock { $0[token] = nil }
        TokenStore.dropEnded(token)
        return true
    }
}
