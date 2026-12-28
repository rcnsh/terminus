import Foundation
import Testing
import XCTest

@testable import Terminus

private func at(_ s: String) -> Date { parseISODate(s + "+08:00")! }

private func golden(_ name: String, failed: Bool = false) throws -> (NextAnswer, Date) {
    var a = try NextAnswer.decode(Data(contentsOf: fixtures.appendingPathComponent("answers/\(name).json")))
    a.refreshFailed = failed
    return (a, try #require(a.saidAt))
}

private struct Kept: KeptAnswer {
    var hasCard = true
    var saidAt: Date? = at("2026-10-07T23:50:00")
    var staleAt: Date?
    var rideEnds: Date?
    var refreshFailed = false
}

@Suite struct FreshnessTests {
    @Test func aCardGoesOldAtItsOwnMoment() {
        let a = Kept(staleAt: at("2026-10-07T23:55:00"))
        #expect(a.age(at: at("2026-10-07T23:54:59")) == .current)
        #expect(a.age(at: at("2026-10-07T23:55:00")) == .old)
        #expect(a.age(at: at("2026-10-07T23:59:59")) == .old)
        #expect(a.age(at: at("2026-10-08T00:00:00")) == .earlierDay)
    }

    @Test func midnightEndsACardWithNoMomentOfItsOwnOrALaterOne() {
        for staleAt in [nil, at("2026-10-08T06:00:00")] {
            let a = Kept(staleAt: staleAt)
            #expect(a.age(at: at("2026-10-07T23:59:59")) == .current)
            #expect(a.age(at: at("2026-10-08T00:00:00")) == .earlierDay)
        }
    }

    @Test func aRideAcrossMidnightLastsFifteenMinutesPastItsArrival() {
        let a = Kept(rideEnds: at("2026-10-08T00:05:00"))
        #expect(a.age(at: at("2026-10-08T00:19:59")) == .current)
        #expect(a.age(at: at("2026-10-08T00:20:00")) == .earlierDay)
        #expect(Kept(rideEnds: at("2026-10-07T23:30:00")).goneAt == at("2026-10-08T00:00:00"), "one that ended before midnight")
    }

    @Test func anAnswerWithoutACardIsOldAndOneWithoutATimeIsNeverYesterdays() {
        #expect(Kept(hasCard: false).age(at: at("2026-10-07T23:50:00")) == .old)
        #expect(Kept(saidAt: nil).age(at: at("2026-10-09T12:00:00")) == .current)
    }

    @Test func aFailedRefreshTakesLiveAwayAndLeavesTheAge() {
        let stale = at("2026-10-07T23:55:00")
        for (now, age) in [
            (stale - 1, Freshness.Age.current), (stale, .old), (at("2026-10-08T00:00:00"), .earlierDay),
        ] {
            for failed in [false, true] {
                let f = Kept(staleAt: stale, refreshFailed: failed).freshness(at: now)
                #expect(f == Freshness(age: age, refreshFailed: failed))
                #expect(f.saysLive(true) == (age == .current && !failed))
                #expect(!f.saysLive(false))
            }
        }
    }

    @Test func nowKeepsAFailedCardUntilItIsOldAndThenShowsTheDaysPlan() throws {
        let (a, now) = try golden("class-late", failed: true)
        let stale = try #require(a.staleAt)
        let json = #"{"date":"2026-08-27","items":[{"kind":"class","key":"k","label":"GEA1000","startsAt":"2026-08-27T03:00:00Z"}]}"#
        let day = try JSONDecoder().decode(DayPlan.self, from: Data(json.utf8))
        func shows(_ now: Date) -> NowShows {
            .of(nearby: false, answer: a, onPlan: true, paired: true, error: L("Offline"), loading: false, day: day, now: now)
        }
        guard case .journey = shows(now), case .journey = shows(stale - 1) else { return #expect(Bool(false), "the card left early") }
        #expect(shows(now).road(now: now).bus?.live == false)
        guard case .offline = shows(stale) else { return #expect(Bool(false), "an old card hid the day's plan") }
    }

    @Test func theRoadShowsALiveBusOnlyWhileItsCardIsTrusted() throws {
        for failed in [false, true] {
            let (trip, now) = try golden("class-late", failed: failed)
            let shows = NowShows.of(
                nearby: false, answer: trip, onPlan: true, paired: true, error: nil, loading: false, day: nil, now: now)
            #expect(shows.road(now: now).bus?.live == !failed)
            for name in ["class-late", "riding-live"] {
                let (a, now) = try golden(name, failed: failed)
                let f = WidgetFace.of(paired: true, mode: .timetable, answer: a, error: nil, offline: nil, now: now)
                #expect(f.road.bus?.live == !failed, "\(name)")
            }
        }
    }

    @Test func aRetryAfterAFailureDoesNotBringLiveBackToTheWidget() throws {
        func face(failed: Bool, _ error: String?) throws -> WidgetFace {
            let (a, now) = try golden("class-late", failed: failed)
            return WidgetFace.of(paired: true, mode: .timetable, answer: a, error: error, offline: nil, now: now)
        }
        #expect(try face(failed: false, WidgetFace.updating).pill?.good == true)
        #expect(try face(failed: true, WidgetFace.updating).pill == nil)
        #expect(try face(failed: true, nil).headline == face(failed: false, nil).headline)
    }

    @Test(arguments: ["class-late", "place", "zh/class-late", "zh/place"]) func speechSaysLiveOnlyWhenTheCardDoes(name: String) throws {
        let (fresh, now) = try golden(name)
        let (failed, _) = try golden(name, failed: true)
        let stale = try #require(fresh.staleAt)
        let live = Spoken.sentences(L("Live"))
        #expect(Spoken.summary(fresh, now: now).hasSuffix(live))
        #expect(!Spoken.summary(failed, now: now).contains(L("Live")))
        #expect(!Spoken.summary(fresh, now: stale).contains(L("Live")))
        let without = Spoken.summary(fresh, now: now).dropLast(live.count).trimmingCharacters(in: .whitespaces)
        #expect(Spoken.summary(failed, now: now) == without, "everything else is still said")
        let widget = Spoken.summary(fresh, now: now, problem: L("Offline"))
        #expect(!widget.contains(L("Live")) && widget.hasSuffix(Spoken.sentences(L("Offline"))))
        #expect(Spoken.summary(fresh, now: now, problem: WidgetFace.updating) == Spoken.summary(fresh, now: now))
    }

    @Test func speechCallsACardFromBeforeMidnightOldThoughItNamesNoMoment() throws {
        let data = try Data(contentsOf: fixtures.appendingPathComponent("answers/class-late.json"))
        var raw = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        var card = try #require(raw["card"] as? [String: Any])
        card["staleAt"] = nil
        raw["card"] = card
        let a = try NextAnswer.decode(JSONSerialization.data(withJSONObject: raw))
        let midnight = at("2026-08-28T00:00:00")
        #expect(!Spoken.summary(a, now: midnight - 1).contains(L("These times are old")))
        #expect(Spoken.summary(a, now: midnight).contains(L("These times are old")))
    }
}

@MainActor final class KeptFailureTests: XCTestCase {
    private let slot = "places.medium"
    private let home = WidgetMode.to(id: "place:home", label: "Home")

    override func setUp() async throws {
        AppModel.shared.clearLocal()
        await FakeServer.signIn()
    }

    override func tearDown() async throws {
        FakeServer.fail(FakeServer.next, nil)
        await FakeServer.signOut()
    }

    func testTheKeptPlanRemembersAFailureThroughARetryAndAReopening() throws {
        WidgetStore.keep(try golden("class-late").0)
        XCTAssertEqual(WidgetStore.plan()?.0.refreshFailed, false)
        WidgetStore.error = WidgetFace.updating
        XCTAssertEqual(WidgetStore.plan()?.0.refreshFailed, false)
        WidgetStore.error = L("Offline")
        XCTAssertEqual(WidgetStore.plan()?.0.refreshFailed, true)
        WidgetStore.error = WidgetFace.updating
        XCTAssertEqual(WidgetStore.plan()?.0.refreshFailed, true)
        WidgetStore.keep(try golden("class-late").0)
        XCTAssertEqual(WidgetStore.plan()?.0.refreshFailed, false)
    }

    func testAPlacesWidgetRemembersAFailureThroughARetry() async {
        await WidgetStore.choose(home, slot: slot)
        XCTAssertEqual(WidgetStore.slot(slot).answer?.refreshFailed, false)
        FakeServer.fail(FakeServer.next, .notConnectedToInternet)
        await WidgetStore.fetch(slot: slot)
        XCTAssertEqual(WidgetStore.slot(slot).answer?.refreshFailed, true)
        FakeServer.fail(FakeServer.next, nil)
        FakeServer.hold(FakeServer.next)
        let again = Task { await WidgetStore.choose(home, slot: slot) }
        await FakeServer.until("asked again") { FakeServer.waiting(FakeServer.next) == 1 }
        XCTAssertEqual(WidgetStore.slot(slot).error, WidgetFace.updating)
        XCTAssertEqual(WidgetStore.slot(slot).answer?.refreshFailed, true)
        FakeServer.release(FakeServer.next)
        await again.value
        XCTAssertEqual(WidgetStore.slot(slot).answer?.refreshFailed, false)
    }

    func testAWidgetSavedByTheLastVersionKeepsItsPlace() throws {
        let old =
            #"{"mode":"place:home","label":"Home","error":"Offline","json":"\#(Data(#"{"label":"D2"}"#.utf8).base64EncodedString())"}"#
        let kept = try JSONDecoder().decode(WidgetStore.Slot.self, from: Data(old.utf8))
        XCTAssertEqual(kept.mode, "place:home")
        XCTAssertEqual(kept.answer?.refreshFailed, true)
    }
}
