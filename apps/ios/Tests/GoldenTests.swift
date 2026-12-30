import Foundation
import Testing

@testable import Terminus

private let answers = fixtures.appendingPathComponent("answers")

func goldenNames() -> [String] {
    let names = { (sub: String) in
        ((try? FileManager.default.contentsOfDirectory(atPath: answers.appendingPathComponent(sub).path)) ?? [])
            .filter { $0.hasSuffix(".json") }
            .map { (sub.isEmpty ? "" : "\(sub)/") + String($0.dropLast(5)) }
    }
    return (names("") + names("zh")).sorted()
}

@Test func aNearbyStopKnowsItsOpposite() throws {
    struct R: Decodable { let stops: [NearbyStop] }
    let data = try Data(contentsOf: answers.appendingPathComponent("nearby-list.json"))
    let foyer = try #require(try JSONDecoder().decode(R.self, from: data).stops.first { $0.stop.code == "PGPR" })
    #expect(foyer.opposite == "PGP")
    #expect(foyer.oppositeAcross == false)
    #expect(foyer.oppositeName == "Prince George's Park")
}

@Test func comparisonRowsExpireIndependentlyEvenAfterAFailedRefresh() throws {
    var answer = try NextAnswer.decode(Data(contentsOf: answers.appendingPathComponent("class-bus.json")))
    answer.refreshFailed = true
    let card = try #require(answer.card)
    let first = try #require(parseISODate("2026-08-27T01:32:40Z"))
    #expect(card.alternatives.available(at: first.addingTimeInterval(-1)).count == 2)
    #expect(card.alternatives.available(at: first).map(\.leave) == ["Leave later · ~09:44"])
    #expect(card.alternatives.available(at: first.addingTimeInterval(720)).isEmpty)
    #expect(card.alternatives.count == 2)
}

@Test func compareBusesWithoutReplacingTheJourney() throws {
    for name in ["class-bus", "zh/class-bus"] {
        let data = try Data(contentsOf: answers.appendingPathComponent("\(name).json"))
        let rows = try #require(try NextAnswer.decode(data).card?.alternatives)
        #expect(rows.count == 2)
        #expect(rows.first?.leave.contains("09:32") == true)
        #expect(rows.last?.arrive.contains("09:59") == true)
        #expect(rows.last?.route.contains("PGP") == true)
    }
}

@Test(arguments: goldenNames())
func everyGoldenAnswerDecodes(name: String) throws {
    let data = try Data(contentsOf: answers.appendingPathComponent("\(name).json"))
    let json = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    if json["stops"] != nil {
        struct R: Decodable { let stops: [NearbyStop] }
        let stops = try JSONDecoder().decode(R.self, from: data).stops
        #expect(stops.count == (json["stops"] as? [Any])?.count)
        return
    }
    if json["items"] != nil {
        let day = try JSONDecoder().decode(DayPlan.self, from: data)
        #expect(day.items.count == (json["items"] as? [Any])?.count)
        return
    }
    let a = try NextAnswer.decode(data)
    let card = try #require(a.card, "\(name) has a card")
    let sent = try #require(json["card"] as? [String: Any])
    let present = { (key: String) in sent[key] != nil && !(sent[key] is NSNull) }
    if present("journey") { #expect(card.journey != nil, "card.journey") }
    if present("ride") { #expect(card.ride != nil, "card.ride") }
    if present("upcoming") { #expect(card.upcoming != nil, "card.upcoming") }
    if present("walkTo") { #expect(card.walkTo != nil, "card.walkTo") }
    if present("alternatives") { #expect(!card.alternatives.isEmpty, "card.alternatives") }
    if (sent["journey"] as? [String: Any])?["change"] is [String: Any] { #expect(card.journey?.change != nil, "journey.change") }
    if (sent["ride"] as? [String: Any])?["change"] is [String: Any] { #expect(card.ride?.change != nil, "ride.change") }
    #expect(card.actions.count == (sent["actions"] as? [Any])?.count ?? 0, "card.actions")
    #expect(a.places.count == (json["places"] as? [Any])?.count ?? 0, "places")
}

@Test(arguments: goldenNames())
func everyGoldenIsSpokenInSentences(name: String) throws {
    let data = try Data(contentsOf: answers.appendingPathComponent("\(name).json"))
    guard let a = try? NextAnswer.decode(data), a.card != nil else { return }
    let said = Spoken.summary(a, now: parseISODate(a.asOf ?? "") ?? Date(), withHead: true)
    #expect(!said.isEmpty, "\(name) says something")
    #expect(!said.contains(" · "), "\(name): \(said)")
}

@Test func theCountdownSaysAMinuteAgoFromTheStart() {
    #expect(JourneyText.leaves(left: 61) == "Leaves in 1 min 1 s")
    #expect(JourneyText.leaves(left: 1) == "Leaves in 1 s")
    #expect(JourneyText.leaves(left: 0) == "Left 1 min ago")
    #expect(JourneyText.leaves(left: -1) == "Left 1 min ago")
    #expect(JourneyText.leaves(left: -61) == "Left 2 min ago")
}

@Test func aCountdownUnderAMinuteCountsOnlySeconds() {
    #expect(JourneyText.inTime(45) == "in 45 s")
    #expect(JourneyText.inTime(59) == "in 59 s")
    #expect(JourneyText.inTime(60) == "in 1 min 0 s")
    #expect(JourneyText.inTime(119) == "in 1 min 59 s")
    #expect(JourneyText.inTime(120) == "in 2 min")
}

@Test func theReportSheetOffersTheReasonsThatFit() throws {
    let offered = { (name: String) in
        ReportSheet.reasons(fitting: try NextAnswer.decode(Data(contentsOf: answers.appendingPathComponent("\(name).json"))).card?.reasons)
    }
    let all = ["never-came", "times-off", "wrong-stop", "walk-longer", "wrong-class"]
    #expect(try offered("class-bus") == all)
    #expect(try offered("riding") == ["times-off", "wrong-stop", "walk-longer", "wrong-class"], "on the bus there's none to come")
    #expect(try offered("rest") == [], "a day that's done has no bus or trip")
    #expect(ReportSheet.reasons(fitting: nil) == all, "with no card, every reason")
}

@Test func theReportSheetKnowsWhenTimesAreNUSs() throws {
    let card = { (name: String) in try NextAnswer.decode(Data(contentsOf: answers.appendingPathComponent("\(name).json"))).card }
    #expect(try card("class-late")?.fromNus == true)
    #expect(try card("public-wins")?.fromNus == false, "a public bus's times are LTA's")
    #expect(try card("scheduled")?.fromNus == false, "an estimate is ours")
}
