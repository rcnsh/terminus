import Foundation

enum SignOuts {
    nonisolated(unsafe) static var waitsS: [TimeInterval] = [0, 5, 60, 600, 3_600]

    private static let trying = Mutex<Set<String>>([])
    private static let asking = Mutex<Set<String>>([])

    static var waiting: Bool { !TokenStore.ended.isEmpty }

    static func send(_ token: String) {
        TokenStore.keepEnded(token)
        trying.withLock { _ = $0.insert(token) }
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
        for token in TokenStore.ended where token != TokenStore.read() { _ = await end(token) }
    }

    private static func end(_ token: String) async -> Bool {
        guard asking.withLock({ $0.insert(token).inserted }) else { return false }
        defer { asking.withLock { _ = $0.remove(token) } }
        guard trying.withLock({ $0.contains(token) }) || TokenStore.ended.contains(token) else { return true }
        guard !waitsForNewToken else { return false }
        do {
            try await Api(token: token).logout()
        } catch let e as ApiError where e.status == 401 {
        } catch {
            return false
        }
        trying.withLock { _ = $0.remove(token) }
        TokenStore.dropEnded(token)
        return true
    }
}
