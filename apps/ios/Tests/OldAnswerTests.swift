import Foundation
import Testing

@testable import Terminus

private func golden(_ name: String) throws -> (NextAnswer, Date) {
    let a = try NextAnswer.decode(Data(contentsOf: fixtures.appendingPathComponent("answers/\(name).json")))
    return (a, try #require(a.asOf.flatMap(parseISODate)))
}

private let noDeparture = ["heat-walk", "after-last-bus", "feed-down", "zh/heat-walk", "zh/after-last-bus", "zh/feed-down"]

@Test(arguments: noDeparture) func anAnswerWithNoDepartureIsNotSpokenAsLeaving(name: String) throws {
    let (a, now) = try golden(name)
    let parts = a.title.components(separatedBy: " · ")
    #expect(parts.count == 2)
    #expect(a.departure == nil)
    let said = Spoken.summary(a, now: now)
    #expect(!said.contains(Spoken.spell(L("%@, leaves %@", parts[0], parts[1]))), "\(said)")
    #expect(said.contains(parts[0]), "\(said)")
    #expect(said.contains(Spoken.spell(parts[1])), "\(said)")
}

@Test func aBusWithATimeIsSpokenAsLeaving() throws {
    let (a, now) = try golden("stale")
    let parts = a.title.components(separatedBy: " · ")
    #expect(Spoken.summary(a, now: now).contains(Spoken.spell(L("%@, leaves %@", parts[0], parts[1]))))
}

@Test func anOldRideIsItsTitleDimmedWithNothingThatReadsAsNow() throws {
    let rides = goldenNames().compactMap { name -> (String, NextAnswer)? in
        guard let (a, _) = try? golden(name), a.phase == "riding" else { return nil }
        return (name, a)
    }
    #expect(rides.count >= 10)
    for (name, a) in rides {
        let stale = try #require(a.staleAt)
        let ride = try #require(a.card?.ride)
        let f = WidgetFace.of(paired: true, mode: .timetable, answer: a, error: nil, offline: nil, now: stale)
        #expect(f.headline == a.title, "\(name)")
        #expect(f.heading == a.card?.heading, "\(name)")
        #expect(f.dim, "\(name)")
        #expect(f.accent == nil, "\(name)")
        #expect(f.leg == nil, "\(name)")
        #expect(f.road == Road(), "\(name)")
        let fresh = WidgetFace.of(paired: true, mode: .timetable, answer: a, error: nil, offline: nil, now: stale.addingTimeInterval(-1))
        #expect(fresh.leg != nil, "\(name)")
        #expect(ride.color != nil && fresh.leg?.color == ride.color, "\(name)")
        #expect(fresh.road.bus?.color == ride.color.flatMap(hexRGB), "\(name)")
        let said = Spoken.summary(a, now: stale)
        #expect(said.contains(L("These times are old")), "\(said)")
        #expect(!said.contains(campusTime(ride.arriveAt)), "\(said)")
        if let phase = a.card?.phaseText { #expect(!said.contains(phase), "\(said)") }
    }
}

@Test func theInlineWidgetDropsAnOldGlance() throws {
    let (a, now) = try golden("class-bus")
    let glance = try #require(a.card?.glance)
    let face = WidgetFace(headline: "Leave by ~14:00")
    #expect(face.inline(a, now: now) == glance)
    #expect(face.inline(a, now: try #require(a.staleAt)) == "Leave by ~14:00")
    #expect(face.inline(nil, now: now) == "Leave by ~14:00")
}

@Test func aFinishedDayIsCurrentOnlyUntilItsAnswerIsOld() throws {
    for name in ["rest", "free", "arrived"] {
        let (a, now) = try golden(name)
        func shows(old: Bool) -> NowShows {
            .of(nearby: false, answer: a, old: old, onPlan: true, paired: true, error: nil, loading: false, day: nil, now: now)
        }
        guard case .dayDone = shows(old: false) else {
            Issue.record("\(name)")
            continue
        }
        guard case .plain(_, old: true) = shows(old: true) else {
            Issue.record("\(name) is not marked old")
            continue
        }
    }
}

@Test func refreshAsksForWhatTheWidgetShows() {
    #expect(WidgetMode.timetable.refreshSlot("next.large") == nil)
    #expect(WidgetMode.nearby.refreshSlot("next.large") == "next.large")
    #expect(WidgetMode.to(id: "place:home", label: "Home").refreshSlot("places.medium") == "places.medium")
}

@Test func yesterdaysCardLeavesTheWidget() throws {
    for name in ["class-bus", "rest", "free", "riding"] {
        let (a, now) = try golden(name)
        let tomorrow = now.addingTimeInterval(24 * 3_600)
        let f = WidgetFace.of(paired: true, mode: .timetable, answer: a, error: nil, offline: nil, now: tomorrow)
        #expect(f.headline == L("Loading…"), "\(name)")
        #expect(f.tile == nil, "\(name)")
        let failed = WidgetFace.of(paired: true, mode: .timetable, answer: a, error: L("Offline"), offline: nil, now: tomorrow)
        #expect(failed.headline == L("Offline"), "\(name)")
    }
}

func rideAcrossMidnight() throws -> NextAnswer {
    let data = try Data(contentsOf: fixtures.appendingPathComponent("answers/riding.json"))
    var raw = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    var card = try #require(raw["card"] as? [String: Any])
    var ride = try #require(card["ride"] as? [String: Any])
    (ride["board"], ride["arrive"], ride["estimated"]) = ("2026-08-27T15:45:00Z", "2026-08-27T16:05:00Z", nil)
    (card["ride"], card["staleAt"], card["nextChangeAt"]) = (ride, "2026-08-27T16:10:00Z", nil)
    (raw["card"], raw["asOf"], raw["refreshAt"]) = (card, "2026-08-27T15:50:00Z", nil)
    return try NextAnswer.decode(JSONSerialization.data(withJSONObject: raw))
}

@Test func aRideAcrossMidnightStaysUntilItHasArrived() throws {
    let a = try rideAcrossMidnight()
    let on = try #require(parseISODate("2026-08-27T16:03:00Z"))
    let over = try #require(parseISODate("2026-08-27T16:20:00Z"))
    func face(_ t: Date) -> WidgetFace { .of(paired: true, mode: .timetable, answer: a, error: nil, offline: nil, now: t) }
    #expect(face(on).headline == L("Off at %@ %@", "UTown", campusTime(try #require(a.card?.ride).arriveAt)))
    #expect(!Spoken.summary(a, now: on).contains(L("These times are old")))
    #expect(CardShown.of(a, now: on) == .asked(a.asked))
    guard
        case .plain(_, old: false) = NowShows.of(
            nearby: false, answer: a, old: a.isPast(at: on), onPlan: true, paired: true, error: nil, loading: false, day: nil, now: on)
    else {
        Issue.record("the ride left Now at midnight")
        return
    }
    #expect(face(over.addingTimeInterval(-1)).headline != L("Loading…"))
    #expect(face(over).headline == L("Loading…"))
    #expect(CardShown.of(a, now: over) == CardShown.none)
    let said = try #require(a.saidAt)
    #expect(WidgetTiming.redraws(a, now: said, until: said.addingTimeInterval(6 * 3_600)).contains(over.addingTimeInterval(1)))
}

@Test func anEveningsCardIsRedrawnAndAskedForAgainJustAfterMidnight() throws {
    let data = try Data(contentsOf: fixtures.appendingPathComponent("answers/sgt-midnight.json"))
    var raw = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    raw["asOf"] = "2026-08-27T15:30:00Z"
    let a = try NextAnswer.decode(JSONSerialization.data(withJSONObject: raw))
    let now = try #require(a.saidAt)
    let midnight = try #require(parseISODate("2026-08-27T16:00:00Z"))
    let first = try #require(WidgetTiming.redraws(a, now: now, until: now.addingTimeInterval(6 * 3_600)).min())
    #expect(first > midnight && first <= midnight.addingTimeInterval(2))
    func headline(at t: Date) -> String {
        WidgetFace.of(paired: true, mode: .timetable, answer: a, error: nil, offline: nil, now: t).headline
    }
    #expect(headline(at: now) != L("Loading…"))
    #expect(headline(at: first) == L("Loading…"))
    #expect(WidgetTiming.nextRefreshAt(a, fetchedAt: now, now: now) == first)
    let late = midnight.addingTimeInterval(-5)
    #expect(WidgetTiming.nextRefreshAt(a, fetchedAt: late, now: late) == late.addingTimeInterval(WidgetTiming.minGap))
    let after = midnight.addingTimeInterval(60)
    #expect(WidgetTiming.nextRefreshAt(a, fetchedAt: now, now: after) == a.staleAt)
}

@Test func anOldCardNamesTheRefreshButtonOnlyWhereThereIsOne() throws {
    for name in ["class-bus", "place"] {
        let (a, _) = try golden(name)
        let stale = try #require(a.staleAt)
        func sub(_ hasButton: Bool) -> String? {
            WidgetFace.of(paired: true, mode: .timetable, answer: a, error: nil, offline: nil, now: stale, hasButton: hasButton).sub
        }
        #expect(sub(true) == L("Times may be out of date · tap ↻ to refresh"))
        #expect(sub(false) == L("Times may be out of date"))
    }
}

@Test func aMissingCardNamesATapOnlyWhereThereIsAButton() {
    func sub(_ hasButton: Bool) -> String? {
        WidgetFace.of(paired: true, mode: .timetable, answer: nil, error: nil, offline: nil, now: Date(), hasButton: hasButton).sub
    }
    #expect(sub(true) == L("Tap to refresh"))
    #expect(sub(false) == L("Open terminus to refresh"))
}

@Test(arguments: [true, false, nil]) func anEstimatedArrivalIsMarkedOnTheRide(estimated: Bool?) throws {
    let data = try Data(contentsOf: fixtures.appendingPathComponent("answers/riding.json"))
    var raw = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    var card = try #require(raw["card"] as? [String: Any])
    var ride = try #require(card["ride"] as? [String: Any])
    ride["estimated"] = estimated
    card["ride"] = ride
    raw["card"] = card
    let a = try NextAnswer.decode(JSONSerialization.data(withJSONObject: raw))
    let now = try #require(a.asOf.flatMap(parseISODate))
    let clock = campusTime(try #require(a.card?.ride).arriveAt)
    let shown = estimated == true ? L("~%@", clock) : clock
    let f = WidgetFace.of(paired: true, mode: .timetable, answer: a, error: nil, offline: nil, now: now)
    #expect(f.headline == L("Off at %@ %@", "UTown", shown))
    #expect(f.big == shown)
}
