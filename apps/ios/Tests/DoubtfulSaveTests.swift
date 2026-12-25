import XCTest

@testable import Terminus

final class DoubtfulServer: @unchecked Sendable {
    private struct State {
        var stored: [String: Any]
        var tag = 1
        var failures: [(error: any Error, saves: Bool)] = []
        var readFails: (any Error)?
        var onRead: (@MainActor @Sendable () -> Void)?
        var puts: [(body: [String: Any], match: String?)] = []
        var kept: [[String: Any]] = []
        var gets = 0
    }

    private let lock = NSLock()
    private var state: State

    init(_ profile: [String: Any]) { state = State(stored: profile) }

    private func locked<T>(_ f: (inout State) throws -> T) rethrows -> T {
        lock.lock()
        defer { lock.unlock() }
        return try f(&state)
    }

    func fail(_ error: any Error, saves: Bool) { locked { $0.failures.append((error, saves)) } }
    func failReads(_ error: any Error) { locked { $0.readFails = error } }
    func whenRead(_ f: @escaping @MainActor @Sendable () -> Void) { locked { $0.onRead = f } }
    func changeElsewhere(_ key: String, _ value: Any) {
        locked {
            $0.stored[key] = value
            $0.tag += 1
        }
    }
    var puts: [(body: [String: Any], match: String?)] { locked { $0.puts } }
    var kept: [[String: Any]] { locked { $0.kept } }
    var gets: Int { locked { $0.gets } }

    var wire: ProfileWire {
        ProfileWire(
            fetch: { _ in
                let seen = self.locked { s in
                    s.gets += 1
                    return s.onRead
                }
                if let seen { await MainActor.run(body: seen) }
                return try self.locked { s in
                    if let e = s.readFails { throw e }
                    return (try JSONSerialization.data(withJSONObject: s.stored), "\(s.tag)")
                }
            },
            save: { _, body, match in
                try self.locked { s in
                    let sent = try JSONSerialization.jsonObject(with: body) as! [String: Any]
                    s.puts.append((sent, match))
                    if let match, match != "\(s.tag)" { throw ApiError(status: 412, message: "changed") }
                    let failure = s.failures.isEmpty ? nil : s.failures.removeFirst()
                    if failure?.saves != false {
                        s.stored = sent
                        s.tag += 1
                        s.kept.append(sent)
                    }
                    if let failure { throw failure.error }
                    return (body, "\(s.tag)")
                }
            })
    }
}

@MainActor final class DoubtfulSaveTests: XCTestCase {
    private let start: [String: Any] = ["walkPace": "normal", "homeWalkMin": 5]
    private var said: [ProfileSaver.Progress] = []

    private let doubtful: [any Error] = [
        ApiError(status: 500, message: "It broke"), ApiError(status: 502, message: "It broke"),
        ApiError(status: 503, message: "It broke", retryAfter: 30), URLError(.timedOut), URLError(.networkConnectionLost),
        URLError(.cannotParseResponse),
    ]

    private func saver(_ server: DoubtfulServer) -> ProfileSaver {
        said = []
        let s = ProfileSaver(wire: server.wire, wait: .milliseconds(20))
        s.token = { "t" }
        s.progress = { [weak self] in self?.said.append($0) }
        s.loaded(ProfileDoc(start), tag: "1")
        return s
    }

    private func why(_ e: any Error) -> ProfileSaver.Progress { .failed(L("Not saved. %@", failureMessage(e))) }

    func testOneReadFindsTheSaveTheServerMade() async {
        for e in doubtful {
            let server = DoubtfulServer(start)
            server.fail(e, saves: true)
            let s = saver(server)
            s.edit { $0.homeWalkMin += 1 }
            await s.flush()
            XCTAssertEqual(said, [.saved], "\(e)")
            XCTAssertEqual(s.doc?.homeWalkMin, 6, "\(e)")
            XCTAssertEqual([server.puts.count, server.gets], [1, 1], "\(e)")
        }
    }

    func testOneReadFindsItWasNotSavedAndTheNextChangeStartsFromWhatWasRead() async {
        for e in doubtful {
            let server = DoubtfulServer(start)
            server.fail(e, saves: false)
            let s = saver(server)
            server.whenRead { server.changeElsewhere("clock", "24") }
            s.edit { $0.homeWalkMin += 1 }
            await s.flush()
            XCTAssertEqual(said, [why(e)], "\(e)")
            XCTAssertEqual(s.doc?.homeWalkMin, 5, "\(e)")
            XCTAssertEqual(s.doc?.clock, "24", "the other device's change shows: \(e)")
            XCTAssertEqual([server.puts.count, server.gets], [1, 1], "\(e)")
            s.edit { $0.homeWalkMin += 1 }
            await s.flush()
            XCTAssertEqual(server.puts.map(\.match), ["1", "2"], "\(e)")
            XCTAssertEqual(server.gets, 1, "\(e)")
            XCTAssertEqual(s.doc?.homeWalkMin, 6, "\(e)")
        }
    }

    func testAReadThatFailsLeavesTheSavesOwnReason() async {
        for read in [URLError(.notConnectedToInternet), ApiError(status: 500, message: "The read broke")] as [any Error] {
            let server = DoubtfulServer(start)
            let e = ApiError(status: 502, message: "The save broke")
            server.fail(e, saves: false)
            server.failReads(read)
            let s = saver(server)
            s.edit { $0.homeWalkMin += 1 }
            await s.flush()
            XCTAssertEqual(said, [why(e)])
            XCTAssertEqual(s.doc?.homeWalkMin, 5)
            XCTAssertEqual([server.puts.count, server.gets], [1, 1])
        }
    }

    func testARefusalOrARequestThatNeverLeftIsNotLookedInto() async {
        let sure: [any Error] = [
            ApiError(status: 400, message: "No"), ApiError(status: 413, message: "No"), ApiError(status: 429, message: "No"),
            URLError(.notConnectedToInternet), URLError(.cannotFindHost), URLError(.cannotConnectToHost), URLError(.secureConnectionFailed),
        ]
        for e in sure {
            let server = DoubtfulServer(start)
            server.fail(e, saves: false)
            let s = saver(server)
            s.edit { $0.homeWalkMin += 1 }
            await s.flush()
            XCTAssertEqual(said, [why(e)], "\(e)")
            XCTAssertEqual([server.puts.count, server.gets], [1, 0], "\(e)")
            XCTAssertEqual(s.doc?.homeWalkMin, 5, "\(e)")
        }
    }

    func testTheReadEndsASaveMadeAgainAfterAConflict() async {
        let server = DoubtfulServer(start)
        let s = saver(server)
        server.changeElsewhere("clock", "24")
        server.fail(ApiError(status: 502, message: "It broke"), saves: true)
        s.edit { $0.homeWalkMin += 1 }
        await s.flush()
        XCTAssertEqual(said, [.saved])
        XCTAssertEqual(s.doc?.homeWalkMin, 6)
        XCTAssertEqual(s.doc?.clock, "24")
        XCTAssertEqual([server.puts.count, server.gets], [2, 2])
    }

    func testAChangeMadeDuringTheReadIsSentOnceAfterIt() async {
        let server = DoubtfulServer(start)
        server.fail(ApiError(status: 500, message: "It broke"), saves: false)
        let s = saver(server)
        server.whenRead { s.edit(as: .whole) { $0.walkPace = "fast" } }
        s.edit { $0.homeWalkMin += 1 }
        await s.flush()
        XCTAssertEqual(server.puts.count, 2)
        XCTAssertEqual(server.puts.last?.body["walkPace"] as? String, "fast")
        XCTAssertEqual(server.puts.last?.body["homeWalkMin"] as? Int, 5)
        XCTAssertEqual(s.doc?.walkPace, "fast")
    }

    func testAnAccountThatChangesDuringTheReadIsToldNothing() async {
        for saves in [true, false] {
            let server = DoubtfulServer(start)
            server.fail(ApiError(status: 500, message: "It broke"), saves: saves)
            let s = saver(server)
            server.whenRead {
                s.reset()
                s.token = { "someone-else" }
                s.loaded(ProfileDoc(["walkPace": "slow", "homeWalkMin": 9]), tag: "b1")
            }
            s.edit { $0.homeWalkMin += 1 }
            await FakeServer.until("read") { server.gets == 1 }
            try? await Task.sleep(for: .milliseconds(100))
            XCTAssertEqual(said, [])
            XCTAssertEqual(s.doc?.homeWalkMin, 9)
            XCTAssertEqual(s.doc?.walkPace, "slow")
        }
    }

    func testAOneOffTripOfYesterdayIsNoReasonToSayNotSaved() {
        let now = parseISODate("2026-10-07T00:10:00+08:00")!
        func trip(_ date: String) -> [String: Any] { ["date": date, "arriveByMin": 600, "to": "PGP"] }
        let sent = ProfileDoc(["homeWalkMin": 6, "once": [trip("2026-10-06"), trip("2026-10-07")]])
        XCTAssertTrue(ProfileDoc(["homeWalkMin": 6, "once": [trip("2026-10-07")]]).holds(sent, now: now))
        XCTAssertFalse(ProfileDoc(["homeWalkMin": 6, "once": [[String: Any]]()]).holds(sent, now: now), "today's is missing")
        XCTAssertTrue(ProfileDoc(["once": [trip("2026-10-06")]]).holds(ProfileDoc(["once": [[String: Any]]()]), now: now))
    }
}

@MainActor final class DoubtfulPinTests: XCTestCase {
    private let save = "PUT /api/me/profile"

    override func tearDown() async throws { FakeServer.stop() }

    private func pin(_ reply: FakeServer.Reply, then read: String) async -> Result<[String], any Error> {
        FakeServer.start([FakeServer.profile: .init(body: #"{"pinnedStops":[]}"#, headers: ["etag": "\"1\""]), save: reply])
        FakeServer.hold(save)
        let saving = Task { () -> Result<[String], any Error> in
            do {
                let saved = try await Api(token: "t").changeProfile { $0["pinnedStops"] = ["COM3"] }
                return .success(saved["pinnedStops"] as? [String] ?? [])
            } catch { return .failure(error) }
        }
        await FakeServer.until("sent") { FakeServer.asked(save).count == 1 }
        FakeServer.reply(FakeServer.profile, .init(body: read, headers: ["etag": "\"2\""]))
        FakeServer.release(save)
        return await saving.value
    }

    func testAPinTheServerKeptIsKept() async throws {
        for reply in [FakeServer.Reply(status: 502), .init(status: 503, headers: ["retry-after": "1"]), .init(body: "{\"pinned")] {
            let out = await pin(reply, then: #"{"pinnedStops":["COM3"]}"#)
            XCTAssertEqual(try out.get(), ["COM3"])
            XCTAssertEqual(FakeServer.asked, [FakeServer.profile, save, FakeServer.profile])
        }
    }

    func testAPinTheServerDidNotKeepFailsWithTheSavesReason() async {
        let out = await pin(.init(status: 502, body: #"{"error":"the save broke"}"#), then: #"{"pinnedStops":[]}"#)
        XCTAssertThrowsError(try out.get()) { XCTAssertEqual(($0 as? ApiError)?.message, "The save broke.") }
        XCTAssertEqual(FakeServer.asked, [FakeServer.profile, save, FakeServer.profile])
    }

    func testARefusedPinIsNotLookedInto() async {
        let out = await pin(.init(status: 400, body: #"{"error":"no"}"#), then: #"{"pinnedStops":["COM3"]}"#)
        XCTAssertThrowsError(try out.get())
        XCTAssertEqual(FakeServer.asked, [FakeServer.profile, save])
    }
}
