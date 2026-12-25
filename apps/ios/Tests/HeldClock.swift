import Foundation

@testable import Terminus

final class HeldClock: Swift.Clock {
    struct Instant: InstantProtocol {
        var passed = Swift.Duration.zero
        func advanced(by duration: Swift.Duration) -> Instant { Instant(passed: passed + duration) }
        func duration(to other: Instant) -> Swift.Duration { other.passed - passed }
        static func < (earlier: Instant, later: Instant) -> Bool { earlier.passed < later.passed }
    }

    private struct State {
        var now = Instant()
        var asked = 0
        var waiting: [Int: (until: Instant, wake: CheckedContinuation<Void, any Error>)] = [:]
    }

    private let state = Mutex(State())

    var now: Instant { state.withLock { $0.now } }
    var minimumResolution: Swift.Duration { .zero }
    var waiting: Int { state.withLock { $0.waiting.count } }

    func sleep(until deadline: Instant, tolerance: Swift.Duration?) async throws {
        let mine = state.withLock {
            $0.asked += 1
            return $0.asked
        }
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (wake: CheckedContinuation<Void, any Error>) in
                let ended: Result<Void, any Error>? = state.withLock {
                    if Task.isCancelled { return .failure(CancellationError()) }
                    if deadline <= $0.now { return .success(()) }
                    $0.waiting[mine] = (deadline, wake)
                    return nil
                }
                if let ended { wake.resume(with: ended) }
            }
        } onCancel: {
            state.withLock { $0.waiting.removeValue(forKey: mine) }?.wake.resume(throwing: CancellationError())
        }
    }

    func pass(_ time: Swift.Duration) {
        let due = state.withLock { state in
            state.now = state.now.advanced(by: time)
            let due = state.waiting.filter { $0.value.until <= state.now }
            for key in due.keys { state.waiting[key] = nil }
            return due.values.map(\.wake)
        }
        for wake in due { wake.resume() }
    }
}
