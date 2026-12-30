import CoreLocation
import XCTest

@testable import Terminus

@MainActor private final class FakePlaces: PlaceSource {
    typealias Waiting = [CheckedContinuation<CLLocation?, Never>]

    var known: CLLocation?
    var fixComing = true
    private(set) var new: Waiting = []
    private(set) var grace: Waiting = []
    private(set) var soon: Waiting = []

    func now() async -> (known: CLLocation?, new: Task<CLLocation?, Never>?) {
        guard fixComing else { return (known, nil) }
        return (known, Task { await withCheckedContinuation { self.new.append($0) } })
    }

    func graceFix() async -> CLLocation? { await withCheckedContinuation { grace.append($0) } }
    func soonFix() async -> CLLocation? { await withCheckedContinuation { soon.append($0) } }

    func land(_ fix: CLLocation?) { end(&new, with: fix) }
    func graceEnds(with fix: CLLocation?) { end(&grace, with: fix) }
    func soonEnds(with fix: CLLocation?) { end(&soon, with: fix) }

    func giveUp() {
        land(nil)
        graceEnds(with: nil)
        soonEnds(with: nil)
    }

    private func end(_ waiting: inout Waiting, with fix: CLLocation?) {
        let all = waiting
        waiting = []
        for one in all { one.resume(returning: fix) }
    }
}

@MainActor private final class Asked {
    struct Sent: Equatable {
        let metres: Int?
        let turn: PlacedAsk.Turn
    }

    private(set) var sent: [Sent] = []
    var settled: [PlacedAsk.Settled] = []
    var holds = false
    private var held: [CheckedContinuation<Void, Never>] = []

    func ask(_ place: CLLocation?, _ turn: PlacedAsk.Turn) async {
        sent.append(Sent(metres: place.map { Int((($0.coordinate.latitude - pgp.lat) * 111_195).rounded()) }, turn: turn))
        if holds { await withCheckedContinuation { held.append($0) } }
    }

    func answer() {
        let all = held
        held = []
        for one in all { one.resume() }
    }
}

@MainActor final class PlacedAskTests: XCTestCase {
    private var places = FakePlaces()
    private var asked = Asked()
    private var time = Date()
    private var placed = PlacedAsk()
    private let far = 200
    private let first = PlacedAsk.Turn.first(fixComing: true)
    private let alone = PlacedAsk.Turn.first(fixComing: false)

    override func setUp() async throws {
        places = FakePlaces()
        asked = Asked()
        time = Date()
        placed = PlacedAsk(source: { [places] in places }, clock: { [unowned self] in time })
    }

    override func tearDown() async throws {
        asked.holds = false
        placed.drop()
        asked.answer()
        places.giveUp()
        await turns()
    }

    private func load(restart: Bool = false, _ timing: PlacedAsk.Timing = .atOnce) async {
        await placed.load(restart: restart, timing) { [asked] in
            await asked.ask($0, $1)
        } settled: { [asked] in
            asked.settled.append($0)
        }
    }

    private func loading(restart: Bool = false, _ timing: PlacedAsk.Timing = .atOnce) -> Task<Void, Never> {
        Task { await load(restart: restart, timing) }
    }

    private func turns() async {
        for _ in 0..<100 { await Task.yield() }
    }

    private func until(_ what: String, line: UInt = #line, _ done: () -> Bool) async {
        for _ in 0..<10_000 {
            if done() { return }
            await Task.yield()
        }
        XCTFail("never: \(what)", line: line)
    }

    private func sent(_ metres: Int?, _ turn: PlacedAsk.Turn) -> Asked.Sent { .init(metres: metres, turn: turn) }

    func testSomeoneWaitingIsAskedAtOnceWithThePlaceKnown() async {
        places.known = fix(ago: 100)
        await load()
        XCTAssertEqual(asked.sent, [sent(0, first)], "before any fix")
        XCTAssertTrue(placed.following)
        XCTAssertFalse(placed.loading)
        XCTAssertEqual(asked.settled, [])
    }

    func testAFixThatMovedAsksOnceMore() async {
        places.known = fix(ago: 100)
        await load()
        places.land(fix(metresAway: Double(far)))
        await until("settled") { !asked.settled.isEmpty }
        XCTAssertEqual(asked.sent, [sent(0, first), sent(far, .second)])
        XCTAssertEqual(asked.settled, [.moved])
        XCTAssertFalse(placed.following)
    }

    func testAFixThatDidNotMoveAsksNothingMore() async {
        let fixes: [(String, CLLocation?, PlacedAsk.Settled)] = [
            ("near", fix(metresAway: 30), .stayed(fixWithinGrace: true)),
            ("vague", fix(metresAway: Double(far), acc: 500), .stayed(fixWithinGrace: true)),
            ("none", nil, .stayed(fixWithinGrace: false)),
        ]
        for (what, new, settled) in fixes {
            asked.settled = []
            places.known = fix(ago: 100)
            await load(restart: true)
            places.land(new)
            await until("settled: \(what)") { !asked.settled.isEmpty }
            XCTAssertEqual(asked.sent.last, sent(0, first), what)
            XCTAssertEqual(asked.settled, [settled], what)
            XCTAssertFalse(placed.following, what)
        }
        XCTAssertEqual(asked.sent.count, fixes.count)
    }

    func testAFixThatLandsAfterTheGraceIsNotOneToKeep() async {
        places.known = fix(ago: 100)
        await load()
        time += Locator.graceS + 0.1
        places.land(fix(metresAway: 30))
        await until("settled") { !asked.settled.isEmpty }
        XCTAssertEqual(asked.settled, [.stayed(fixWithinGrace: false)])
    }

    func testAnAskWithNoUsablePlaceSaysItIsFindingUntilItSettles() async {
        let knowns: [(String, CLLocation?, Bool)] = [
            ("none", nil, true), ("vague", fix(acc: 500, ago: 100), true), ("placed", fix(ago: 100), false),
        ]
        for (what, known, finding) in knowns {
            asked.settled = []
            places.known = known
            await load(restart: true)
            XCTAssertEqual(placed.finding, finding, what)
            places.land(fix(metresAway: 10))
            await until("settled: \(what)") { !asked.settled.isEmpty }
            XCTAssertFalse(placed.finding, what)
            XCTAssertEqual(asked.settled, [finding ? .moved : .stayed(fixWithinGrace: true)], what)
        }
    }

    func testWithNoFixComingItAsksOnceAndFollowsNothing() async {
        places.known = fix(ago: 20)
        places.fixComing = false
        await load()
        XCTAssertEqual(asked.sent, [sent(0, alone)])
        XCTAssertFalse(placed.following)
        XCTAssertFalse(placed.finding)
    }

    func testAskedWhenPlacedItWaitsBrieflyBehindFinding() async {
        let open = loading(.whenPlaced)
        await until("waiting") { places.grace.count == 1 }
        XCTAssertEqual(asked.sent, [], "nothing without a place yet")
        XCTAssertTrue(placed.finding)
        XCTAssertTrue(placed.loading)
        places.graceEnds(with: fix())
        await open.value
        XCTAssertEqual(asked.sent, [sent(0, alone)])
        XCTAssertFalse(placed.finding)
        XCTAssertFalse(placed.following, "the fix it waited for is the one it sent")
    }

    func testAskedWhenPlacedItGoesWithoutAPlaceAfterTheWaitAndFollowsQuietly() async {
        let open = loading(.whenPlaced)
        await until("waiting") { places.grace.count == 1 }
        places.graceEnds(with: nil)
        await open.value
        XCTAssertEqual(asked.sent, [sent(nil, first)])
        XCTAssertFalse(placed.finding, "the wait is over")
        XCTAssertTrue(placed.following)
        places.land(fix())
        await until("settled") { !asked.settled.isEmpty }
        XCTAssertEqual(asked.sent, [sent(nil, first), sent(0, .second)])
    }

    func testAskedWhenPlacedAKnownPlaceGoesAtOnceAndQuietly() async {
        places.known = fix(acc: 500, ago: 100)
        await load(.whenPlaced)
        XCTAssertEqual(places.grace.count, 0)
        XCTAssertEqual(asked.sent, [sent(0, first)])
        XCTAssertFalse(placed.finding)
        XCTAssertTrue(placed.following)
    }

    func testARefreshNobodyWaitsForWaitsForTheFixAndAsksOnce() async {
        places.known = fix(ago: 100)
        let poll = loading(.afterTheFix)
        await until("waiting") { places.soon.count == 1 }
        XCTAssertEqual(asked.sent, [])
        XCTAssertTrue(placed.loading)
        places.soonEnds(with: fix(metresAway: Double(far)))
        await poll.value
        XCTAssertEqual(asked.sent, [sent(far, alone)])
        XCTAssertFalse(placed.following)
        XCTAssertFalse(placed.finding)
    }

    func testALoadJoinsOneAlreadyAsked() async {
        places.known = fix(ago: 100)
        for timing in [PlacedAsk.Timing.atOnce, .whenPlaced, .afterTheFix] {
            asked.holds = true
            let before = asked.sent.count
            let one = loading(restart: true)
            await until("asked") { asked.sent.count == before + 1 }
            let other = loading(timing)
            await turns()
            XCTAssertEqual(asked.sent.count, before + 1, "\(timing)")
            asked.holds = false
            asked.answer()
            places.soonEnds(with: nil)
            await one.value
            await other.value
            XCTAssertEqual(asked.sent.count, before + 1, "\(timing)")
        }
    }

    func testSomeoneWaitingReplacesARefreshStillWaitingForItsFix() async {
        places.known = fix(ago: 100)
        let poll = loading(.afterTheFix)
        await until("waiting") { places.soon.count == 1 }
        let quiet = loading(.afterTheFix)
        await turns()
        XCTAssertEqual(places.soon.count, 1, "another refresh joins the wait")
        let pull = loading()
        await until("asked at once") { asked.sent.count == 1 }
        XCTAssertEqual(asked.sent, [sent(0, first)], "at once")
        places.soonEnds(with: fix(metresAway: Double(far)))
        await poll.value
        await quiet.value
        await pull.value
        await turns()
        XCTAssertEqual(asked.sent, [sent(0, first)], "the refresh asks nothing more")
        XCTAssertTrue(placed.following)
    }

    func testARestartReplacesTheLoadAndTheSecondAskItWasFollowing() async {
        places.known = fix(ago: 100)
        await load()
        XCTAssertNotNil(asked.sent.first)
        await load(restart: true)
        places.land(fix(metresAway: Double(far)))
        await until("settled") { !asked.settled.isEmpty }
        await turns()
        XCTAssertEqual(asked.sent, [sent(0, first), sent(0, first), sent(far, .second)], "one second ask, the newer load's")
        XCTAssertEqual(asked.settled, [.moved])
    }

    func testALoadReplacedBeforeItStartsAsksNothing() async {
        places.known = fix(ago: 100)
        let one = loading(restart: true)
        let other = loading(restart: true)
        await one.value
        await other.value
        XCTAssertEqual(asked.sent, [sent(0, first)])
        XCTAssertFalse(placed.loading)
    }

    func testStoppingDropsTheSecondAsk() async {
        await load()
        XCTAssertTrue(placed.finding)
        placed.stopFollowing()
        XCTAssertFalse(placed.finding)
        XCTAssertFalse(placed.following)
        places.land(fix())
        await turns()
        XCTAssertEqual(asked.sent, [sent(nil, first)])
        XCTAssertEqual(asked.settled, [])
    }

    func testStoppingWhileTheSecondAskIsOutSettlesNothing() async {
        await load()
        asked.holds = true
        places.land(fix())
        await until("asked again") { asked.sent.count == 2 }
        XCTAssertTrue(placed.loading)
        placed.stopFollowing()
        asked.answer()
        await until("answered") { !placed.loading }
        await turns()
        XCTAssertEqual(asked.settled, [])
        XCTAssertFalse(placed.finding)
    }

    func testDroppingEndsTheLoadAndWhatItFollowed() async {
        let poll = loading(.afterTheFix)
        await until("waiting") { places.soon.count == 1 }
        placed.drop()
        XCTAssertNil(placed.inProgress)
        places.soonEnds(with: fix())
        await poll.value
        XCTAssertEqual(asked.sent, [])
        XCTAssertFalse(placed.loading)
        places.known = fix(ago: 100)
        await load()
        placed.drop()
        places.land(fix(metresAway: Double(far)))
        await turns()
        XCTAssertEqual(asked.sent, [sent(0, first)])
        XCTAssertFalse(placed.following)
    }

    func testItIsLoadingWhileEitherAskIsOut() async {
        asked.holds = true
        let open = loading()
        await until("asked") { asked.sent.count == 1 }
        XCTAssertTrue(placed.loading)
        asked.answer()
        await open.value
        XCTAssertFalse(placed.loading, "between the two")
        places.land(fix())
        await until("asked again") { asked.sent.count == 2 }
        XCTAssertTrue(placed.loading)
        XCTAssertTrue(placed.finding)
        asked.answer()
        await until("settled") { !asked.settled.isEmpty }
        XCTAssertFalse(placed.loading)
        XCTAssertFalse(placed.finding)
    }

    func testALoadInProgressIsToldFromANewerOne() async throws {
        XCTAssertNil(placed.inProgress)
        asked.holds = true
        let open = loading()
        await until("asked") { asked.sent.count == 1 }
        let earlier = try XCTUnwrap(placed.inProgress)
        XCTAssertTrue(placed.nothingNewer(than: earlier))
        let joined = loading()
        await turns()
        XCTAssertTrue(placed.nothingNewer(than: earlier), "joining starts nothing")
        asked.answer()
        await open.value
        await joined.value
        XCTAssertTrue(placed.nothingNewer(than: earlier), "it ended")
        let before = asked.sent.count
        let newer = loading()
        await until("asked again") { asked.sent.count == before + 1 }
        XCTAssertFalse(placed.nothingNewer(than: earlier))
        asked.answer()
        await newer.value
    }
}
