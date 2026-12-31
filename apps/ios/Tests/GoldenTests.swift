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

@Test func theComparisonListsEveryBusAndSendsEachOneBackAsItCame() throws {
    let data = try Data(contentsOf: answers.appendingPathComponent("class-bus.json"))
    let compare = try #require(try JSONDecoder().decode(NextAnswer.self, from: data).card?.compare)
    let json = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    let sent = try #require(((json["card"] as? [String: Any])?["compare"] as? [String: Any])?["rows"] as? [[String: Any]])
    #expect(compare.trip == "4:600:UTOWN")
    #expect(compare.rows.count == sent.count)
    #expect(compare.rows.map(\.to?.fields) == sent.map { $0["to"] as? [String: String] })
    let index = compare.rows.firstIndex { $0.selected }
    let at = try #require(index)
    #expect(compare.rows[at].label == "Recommended" && compare.rows[at].recommended && compare.rows[at].to == nil)
    let later = compare.rows[at + 1]
    #expect(later.label == "Later" && later.leave == "~09:44" && later.bus.board == "~09:50" && later.slack == "1 min early")
    #expect(Set(compare.rows.map(\.id)).count == compare.rows.count)
    let onward = try JSONDecoder().decode(NextAnswer.self, from: Data(contentsOf: answers.appendingPathComponent("cross-road.json")))
    #expect(onward.card?.compare?.rows.contains { $0.onward == "off at TCOMS · 4 min walk" } == true)
    #expect(compare.stop == "PGP" && compare.walk == "5 min walk")
    #expect(onward.card?.compare?.stop == "Opp KR MRT")
    let zh = try JSONDecoder().decode(NextAnswer.self, from: Data(contentsOf: answers.appendingPathComponent("zh/class-bus.json")))
    #expect(zh.card?.compare?.rows.first?.label == "较早")
}

@Test func busesLeaveTheComparisonOneByOneEvenAfterAFailedRefresh() throws {
    var answer = try JSONDecoder().decode(NextAnswer.self, from: Data(contentsOf: answers.appendingPathComponent("class-bus.json")))
    answer.refreshFailed = true
    let compare = try #require(answer.card?.compare)
    let first = try #require(compare.rows.first?.leaveAt)
    #expect(compare.open(at: first.addingTimeInterval(-1))?.rows == compare.rows)
    #expect(compare.nextChange(after: first.addingTimeInterval(-1)) == first)
    #expect(compare.open(at: first)?.rows == Array(compare.rows.dropFirst()))
    let selected = compare.rows.first { $0.selected }
    let shown = try #require(selected)
    #expect(shown.leaveText(at: first) == "~09:36")
    let leaves = try #require(shown.leaveAt)
    #expect(shown.leaveText(at: leaves) == L("Now"))
    #expect(compare.open(at: .distantFuture) == nil)
    let alone = try JSONDecoder().decode(NextAnswer.self, from: Data(contentsOf: answers.appendingPathComponent("home-headway.json")))
    #expect(alone.card?.compare == nil, "one bus and nothing to undo is no comparison")
}

@Test func aChosenBusIsSpokenInsteadOfTheRecommendedOne() throws {
    let data = try Data(contentsOf: answers.appendingPathComponent("place.json"))
    let now = try #require(parseISODate("2026-08-27T01:00:00Z"))
    let recommended = Spoken.summary(try NextAnswer.decode(data), now: now)
    var json = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    let detail = try #require(json["detail"] as? String)
    #expect(recommended.contains("KR MRT"))
    #expect(!recommended.contains("or D2"), "the backup is in the list")
    var card = try #require(json["card"] as? [String: Any])
    card["primaryDetail"] = detail
    json["card"] = card
    json["detail"] = detail + " · or D2 in 14 min"
    let legacy = try NextAnswer.decode(JSONSerialization.data(withJSONObject: json))
    #expect(Spoken.summary(legacy, now: now) == recommended)
    var compare = try #require(card["compare"] as? [String: Any])
    var rows = try #require(compare["rows"] as? [[String: Any]])
    rows[0]["selected"] = false
    rows[1]["selected"] = true
    compare["rows"] = rows
    card["compare"] = compare
    card["journey"] = rows[1]["journey"]
    json["card"] = card
    let chosen = try NextAnswer.decode(JSONSerialization.data(withJSONObject: json))
    let said = Spoken.summary(chosen, now: now)
    #expect(!said.contains(Spoken.sentences(detail).prefix(20)))
    #expect(said.contains(try #require(chosen.card?.journey?.arriveText)), "\(said)")
}

@Test func aComparisonThatDoesNotSayWhichBusIsShownIsLeftOut() throws {
    func rows(_ selected: [Bool]) throws -> Compare {
        let rows = selected.map {
            #"{"label":"Later","selected":\#($0),"to":{"svc":"D2","stop":"PGP","board":"b"},"journey":{"bus":{"svc":"D2"}}}"#
        }
        return try JSONDecoder().decode(
            Compare.self, from: Data(#"{"trip":"t","rows":[\#(rows.joined(separator: ",")),{"label":5}]}"#.utf8))
    }
    #expect(try rows([true, false]).rows.count == 2)
    #expect(throws: DecodingError.self) { try rows([false, false]) }
    #expect(throws: DecodingError.self) { try rows([true, true]) }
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
    #expect((card.onFoot != nil) == present("onFoot"), "card.onFoot")
    if present("compare") { #expect(card.compare != nil, "card.compare") } else { #expect(card.compare == nil, "card.compare") }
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
