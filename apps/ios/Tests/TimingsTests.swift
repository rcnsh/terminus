import XCTest

@testable import Terminus

final class PathClockTests: XCTestCase {
    func testAnEndPairsWithItsOwnStart() {
        var clock = PathClock()
        clock.begin(.tab(.nearby), at: 10)
        let first = clock.waiting(.tab(.nearby))!
        clock.begin(.tab(.nearby), at: 12)
        XCTAssertNil(clock.end(.tab(.nearby), id: first.id, at: 12.1), "a frame asked for by an earlier tap ends nothing")
        let second = clock.waiting(.tab(.nearby))!
        XCTAssertEqual(clock.end(.tab(.nearby), id: second.id, at: 12.25)!.ms, 250, accuracy: 0.001)
        XCTAssertNil(clock.waiting(.tab(.nearby)), "a path ends once")
    }

    func testTheFirstTimeInAProcessIsCold() {
        var clock = PathClock()
        clock.begin(.tab(.nearby), at: 0)
        XCTAssertEqual(clock.waiting(.tab(.nearby))?.start, .cold)
        clock.begin(.tab(.nearby), at: 1)
        XCTAssertEqual(clock.waiting(.tab(.nearby))?.start, .warm)
        clock.begin(.tab(.buses), at: 2)
        XCTAssertEqual(clock.waiting(.tab(.buses))?.start, .cold)
        clock.begin(.firstFrame, at: 3, start: .warm)
        XCTAssertEqual(clock.waiting(.firstFrame)?.start, .warm)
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
        let launch = Launch(process: 100, code: 100.3, finished: 100.5, prewarmed: false)
        XCTAssertEqual(launch.began, 100)
        XCTAssertTrue(launch.opened(at: 100.6))
        XCTAssertFalse(launch.opened(at: 400))
        XCTAssertEqual(Launch(process: 100, code: 190, finished: 190.2, prewarmed: true).began, 190)
    }

    func testTheLogLineIsWhatTheRunnerReads() {
        let line = PerfLog.line(
            "tab_switch_nearby", ms: 123.44, start: .cold, until: Date(timeIntervalSince1970: 1_000), [("path", "x")])
        XCTAssertEqual(line, "perf tab_switch_nearby 123.4 cold from=999876.6 until=1000000.0 path=x")
    }
}
