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
    let rides = try goldenNames().compactMap { name -> (String, NextAnswer)? in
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
        let said = Spoken.summary(a, now: stale)
        #expect(said.contains(L("These times are old")), "\(said)")
        #expect(!said.contains(campusTime(ride.arriveAt)), "\(said)")
        if let phase = a.card?.phaseText { #expect(!said.contains(phase), "\(said)") }
    }
}
