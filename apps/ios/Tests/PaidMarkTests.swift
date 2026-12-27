import Foundation
import Testing

@testable import Terminus

private func changed(_ name: String, _ edit: (inout [String: Any]) -> Void) throws -> NextAnswer {
    let data = try Data(contentsOf: fixtures.appendingPathComponent("answers/\(name).json"))
    var json = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    edit(&json)
    return try NextAnswer.decode(JSONSerialization.data(withJSONObject: json))
}

@Test func theLiveActivityCarriesTheFareMark() throws {
    func due(_ name: String) throws -> NextAnswer {
        try changed(name) { json in
            var card = json["card"] as? [String: Any] ?? [:]
            card["phase"] = "due"
            json["card"] = card
        }
    }
    let paid = try #require(TripAttributes.ContentState.of(due("public-wins")))
    #expect(paid.svc == "95")
    #expect(paid.paid == true)
    let sent = try JSONEncoder().encode(paid)
    #expect(try JSONDecoder().decode(TripAttributes.ContentState.self, from: sent) == paid)
    #expect(try #require(TripAttributes.ContentState.of(due("class-bus"))).paid == nil)
}

@Test func theWidgetsNameAPaidBusWithItsMark() throws {
    let a = try changed("public-wins") { _ in }
    let now = try #require(a.asOf.flatMap(parseISODate))
    let f = WidgetFace.of(paired: true, mode: .timetable, answer: a, error: nil, offline: nil, now: now)
    #expect(f.busShown == "95 $")
    #expect(busMark("D2", paid: false) == "D2")
}

@Test func theOfflinePlanMarksAPaidBus() throws {
    func how(_ paid: String) throws -> String? {
        let item = try JSONDecoder().decode(
            DayPlan.Item.self,
            from: Data(
                #"{"key":"k","label":"GEA1000","startsAt":"2026-08-27T02:00:00Z","leave":{"at":"2026-08-27T01:30:00Z","svc":"95","stop":"IT"\#(paid)}}"#
                    .utf8))
        return OfflineDay.lines(.init(item: item, step: .leaveBy)).how
    }
    #expect(try how(#","paid":true"#) == L("%@ from %@", "95 ($)", "IT"))
    #expect(try how("") == L("%@ from %@", "95", "IT"))
}
