import Foundation

enum SignOuts {
    nonisolated(unsafe) static var waitsS: [TimeInterval] = [0, 5, 60, 600, 3_600]

    static func send(_ token: String) {
        let waits = waitsS
        Task.detached {
            for wait in waits {
                try? await Task.sleep(for: .seconds(max(wait, Quiet.until(.signIn).timeIntervalSinceNow)))
                if (try? await Api(token: token).logout()) != nil { return }
            }
        }
    }
}
