import XCTest

@testable import Terminus

final class PathClockTests: XCTestCase {
    func testAnEndPairsWithItsOwnStart() {
        var clock = PathClock()
        clock.begin(.tab(.settings), at: 10)
        let first = clock.waiting(.tab(.settings))!
        clock.begin(.tab(.settings), at: 12)
        XCTAssertNil(clock.end(.tab(.settings), id: first.id, at: 12.1), "a frame asked for by an earlier tap ends nothing")
        let second = clock.waiting(.tab(.settings))!
        XCTAssertEqual(clock.end(.tab(.settings), id: second.id, at: 12.25)!.ms, 250, accuracy: 0.001)
        XCTAssertNil(clock.waiting(.tab(.settings)), "a path ends once")
    }

    func testTheFirstTimeInAProcessIsCold() {
        var clock = PathClock()
        clock.begin(.tab(.settings), at: 0)
        XCTAssertEqual(clock.waiting(.tab(.settings))?.start, .cold)
        _ = clock.end(.tab(.settings), id: clock.waiting(.tab(.settings))!.id, at: 0.5)
        clock.begin(.tab(.settings), at: 1)
        XCTAssertEqual(clock.waiting(.tab(.settings))?.start, .warm)
        clock.begin(.tab(.buses), at: 2)
        XCTAssertEqual(clock.waiting(.tab(.buses))?.start, .cold)
        clock.begin(.firstFrame, at: 3, start: .warm)
        XCTAssertEqual(clock.waiting(.firstFrame)?.start, .warm)
    }

    func testAVisitLeftBeforeItLoadedDoesNotMakeTheNextOneWarm() {
        var clock = PathClock()
        clock.begin(.tab(.settings), at: 0)
        clock.drop(.tab(.settings))
        clock.begin(.tab(.settings), at: 1)
        XCTAssertEqual(clock.waiting(.tab(.settings))?.start, .cold)
        clock.dropAll()
        clock.begin(.tab(.settings), at: 2)
        XCTAssertEqual(clock.waiting(.tab(.settings))?.start, .cold)
    }

    func testAVisitAQuestionInterruptedStillMakesTheNextOneWarm() {
        var clock = PathClock()
        clock.begin(.tab(.settings), at: 0)
        clock.dropAll()
        clock.seen(.tab(.settings))
        clock.begin(.tab(.settings), at: 1)
        XCTAssertEqual(clock.waiting(.tab(.settings))?.start, .warm)
        clock.begin(.tab(.buses), at: 2)
        clock.seen(.tab(.buses))
        clock.drop(.tab(.buses))
        clock.begin(.tab(.buses), at: 3)
        XCTAssertEqual(clock.waiting(.tab(.buses))?.start, .cold, "only a visit nothing was timing counts as seen")
    }

    func testTheCardFromBeforeSetupIsNotTheFirstCard() {
        var clock = PathClock()
        let tap = Date()
        func after(_ ms: Double) -> Date { tap.addingTimeInterval(ms / 1000) }
        clock.begin(.setupCard, at: 100, cards: .notYet)
        XCTAssertNil(clock.waiting(.setupCard, asked: after(-5_000)), "the free card shown 535 ms after the tap")
        XCTAssertNil(clock.waiting(.setupCard, asked: after(495)), "asked while setup was still saving")
        clock.counts(.askedSince(after(1_400)), for: .setupCard)
        XCTAssertNil(clock.waiting(.setupCard, asked: after(495)))
        let wait = clock.waiting(.setupCard, asked: after(1_401))!
        XCTAssertEqual(clock.end(.setupCard, id: wait.id, at: 101.616)!.ms, 1_616, accuracy: 0.001)
    }

    func testAKeptCardIsTheFirstCardButNotAFreshOne() {
        var clock = PathClock()
        let opened = Date()
        clock.begin(.firstCard, at: 0, start: .cold)
        clock.begin(.freshCard, at: 0, start: .cold, cards: .askedSince(opened))
        XCTAssertNotNil(clock.waiting(.firstCard, asked: .distantPast))
        XCTAssertNil(clock.waiting(.freshCard, asked: .distantPast))
        XCTAssertNil(clock.waiting(.freshCard))
        XCTAssertNotNil(clock.waiting(.freshCard, asked: opened.addingTimeInterval(0.1)))
    }

    func testADroppedOrEndlessPathGivesNothing() {
        var clock = PathClock()
        clock.begin(.mapBus, at: 0)
        clock.drop(.mapBus)
        XCTAssertNil(clock.waiting(.mapBus))
        clock.begin(.mapBus, at: 0)
        let wait = clock.waiting(.mapBus)!
        XCTAssertNil(clock.end(.mapBus, id: wait.id, at: 121))
        clock.begin(.mapFrame, at: 0)
        clock.dropAll()
        XCTAssertNil(clock.waiting(.mapFrame))
    }

    func testAnAnswerKnowsWhenItWasAsked() throws {
        let data = Data(#"{"label":"D2"}"#.utf8)
        XCTAssertEqual(try NextAnswer.decode(data).asked, .distantPast)
        let asked = Date()
        XCTAssertEqual(try NextAnswer.decode(data, asked: asked).asked, asked)
    }

    func testALaunchInTheBackgroundIsNotAWait() {
        let launch = Launch(process: 100, finished: 100.5, prewarmed: false)
        XCTAssertEqual(launch.began, 100)
        XCTAssertTrue(launch.opened(at: 100.6))
        XCTAssertFalse(launch.opened(at: 400))
    }

    func testAPrewarmedLaunchIsNotTimed() {
        XCTAssertNil(Launch(process: 100, finished: 190.2, prewarmed: true).began)
    }

    func testTheFirstBusIsOneOfTheChosenService() {
        XCTAssertEqual(FirstBus.of(drawn: ["A1"], chosen: "A1", givenFor: 0.1), .drawn)
        XCTAssertEqual(FirstBus.of(drawn: ["D2"], chosen: "A1", givenFor: 0.1), .notYet)
        XCTAssertEqual(FirstBus.of(drawn: [], chosen: "A1", givenFor: 0.9), .notYet)
        XCTAssertEqual(FirstBus.of(drawn: ["D2"], chosen: "A1", givenFor: 1), .outOfView)
        XCTAssertEqual(FirstBus.of(drawn: ["D2"], chosen: nil, givenFor: 1), .outOfView)
    }

    func testTheLogLineIsWhatTheRunnerReads() {
        let line = PerfLog.line(
            "tab_switch_buses", ms: 123.44, start: .cold, until: Date(timeIntervalSince1970: 1_000), [("path", "x")])
        XCTAssertEqual(line, "perf tab_switch_buses 123.4 cold from=999876.6 until=1000000.0 path=x")
    }
}

@MainActor final class OpenWaitTests: XCTestCase {
    private let waits: [TimedPath] = [
        .firstFrame, .firstCard, .freshCard, .getStarted, .setupCard, .tab(.now), .tab(.buses), .tab(.settings), .mapFrame,
        .mapStreets, .mapBus, .profileSave, .placeCard,
    ]

    private func beginAll() { for path in waits { Timings.begin(path) } }

    private func stillOpen() -> [TimedPath] { waits.filter(Timings.waiting) }

    override func setUp() async throws { Timings.dropAll() }
    override func tearDown() async throws { Timings.dropAll() }

    func testAClearedSessionLeavesNoWaitOpen() {
        beginAll()
        AppModel.shared.clearLocal()
        XCTAssertEqual(stillOpen(), [])
    }

    func testAQuestionOverTheAppOrLeavingItLeavesNoWaitOpen() {
        for name in [UIApplication.willResignActiveNotification, UIApplication.didEnterBackgroundNotification] {
            beginAll()
            NotificationCenter.default.post(name: name, object: UIApplication.shared)
            XCTAssertEqual(stillOpen(), [], name.rawValue)
        }
        NotificationCenter.default.post(name: UIApplication.willEnterForegroundNotification, object: UIApplication.shared)
    }

    func testLeavingATabDropsItsWaitsAlone() {
        AppModel.shared.tab = .map
        beginAll()
        AppModel.shared.tab = .settings
        XCTAssertEqual(stillOpen(), waits.filter { ![.mapFrame, .mapStreets, .mapBus].contains($0) })
        AppModel.shared.tab = .now
        XCTAssertFalse(Timings.waiting(.tab(.settings)))
    }

    private func saver(_ answer: @escaping @Sendable (Data) throws -> Data) -> ProfileSaver {
        let wire = ProfileWire(fetch: { _ in (Data("{}".utf8), "1") }, save: { _, body, _ in (try answer(body), "2") })
        let s = ProfileSaver(wire: wire, wait: .milliseconds(5)) { "t" }
        s.loaded(ProfileDoc(["walkPace": "normal"]), tag: "1")
        return s
    }

    func testOnlyASaveTheUserMadeIsTimed() async {
        let s = saver { $0 }
        s.edit(by: .app) { $0.lang = "zh" }
        XCTAssertFalse(Timings.waiting(.profileSave))
        s.edit { $0.walkPace = "fast" }
        XCTAssertTrue(Timings.waiting(.profileSave), "a user's change on top of the app's own")
        await s.flush()
        XCTAssertFalse(Timings.waiting(.profileSave))
    }

    func testASaveThatFailsOrIsForgottenLeavesNoWaitOpen() async {
        let refused = saver { _ in throw URLError(.timedOut) }
        refused.edit { $0.walkPace = "fast" }
        await refused.flush()
        XCTAssertFalse(Timings.waiting(.profileSave))
        let unreadable = saver { _ in Data("not json".utf8) }
        unreadable.edit { $0.walkPace = "fast" }
        await unreadable.flush()
        XCTAssertFalse(Timings.waiting(.profileSave))
        let reset = saver { $0 }
        reset.edit { $0.walkPace = "fast" }
        reset.reset()
        XCTAssertFalse(Timings.waiting(.profileSave))
    }
}
