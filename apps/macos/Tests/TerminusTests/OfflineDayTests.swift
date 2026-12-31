import Foundation
import Testing

@testable import Terminus

private let fixtures = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .appendingPathComponent("../../fixtures").standardized

private struct Spec: Decodable {
    struct Case: Decodable {
        let without: [String]?
        let edit: String?
        let at: String
        let key: String?
        let step: String?
    }
    struct NeedsStop: Decodable {
        let day: String
        let cases: [Case]
    }
    let day: String
    let cases: [Case]
    let needsStop: NeedsStop
}

private func load() throws -> (Spec, DayPlan) {
    let spec = try JSONDecoder().decode(Spec.self, from: Data(contentsOf: fixtures.appendingPathComponent("offline-day.json")))
    let day = try JSONDecoder().decode(DayPlan.self, from: Data(contentsOf: fixtures.appendingPathComponent(spec.day)))
    return (spec, day)
}

private func edited(_ name: String) throws -> DayPlan {
    func json(_ file: String) throws -> [String: Any] {
        let data = try Data(contentsOf: fixtures.appendingPathComponent(file))
        return try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }
    let spec = try json("offline-day.json")
    var day = try json(#require(spec["day"] as? String))
    var items = try #require(day["items"] as? [[String: Any]])
    let edit = try #require((spec["edits"] as? [String: [String: Any]])?[name], "\(name)")
    items[0].merge(edit) { $1 }
    day["items"] = items
    return try JSONDecoder().decode(DayPlan.self, from: JSONSerialization.data(withJSONObject: day))
}

@Test func theDayPlanGivesTheNextThingAtEachMoment() throws {
    let (spec, day) = try load()
    #expect(day.date == "2026-08-27")
    for c in spec.cases {
        let now = try #require(parseISODate(c.at))
        let got = OfflineDay.next(try c.edit.map(edited) ?? day, now: now)
        #expect(got?.item.key == c.key, "\(c.edit ?? "as kept") \(c.at)")
        #expect(got?.step.rawValue == c.step, "\(c.edit ?? "as kept") \(c.at)")
    }
}

private func lessonDay(_ name: String, without gone: [String] = []) throws -> DayPlan {
    var day = try JSONDecoder().decode(DayPlan.self, from: Data(contentsOf: fixtures.appendingPathComponent(name)))
    day.items.removeAll { gone.contains($0.key) }
    return day
}

@Test func aClassWithNoStopIsShownOnlyOnceNoTripIsLeft() throws {
    let spec = try load().0.needsStop
    for c in spec.cases {
        let now = try #require(parseISODate(c.at))
        let got = OfflineDay.next(try lessonDay(spec.day, without: c.without ?? []), now: now)
        #expect(got?.item.key == c.key, "\(c.at)")
        #expect(got?.step.rawValue == c.step, "\(c.at)")
    }
}

private func pick(_ day: DayPlan, at iso: String) throws -> OfflineDay.Pick {
    let now = try #require(parseISODate(iso))
    return try #require(OfflineDay.next(day, now: now))
}

@Test func aClassWithNoStopSaysSoOffline() throws {
    let day = try lessonDay("answers/day-needs-stop.json", without: ["4:600:UTOWN", "4:840:COM3"])
    let lesson = try pick(day, at: "2026-08-27T02:30:00Z")
    let lines = OfflineDay.lines(lesson)
    #expect(lines.head.hasPrefix("Starts ") && lines.big == "HSI1000" && lines.how == "Needs a stop")
    #expect(OfflineDay.menuTitle(lesson) == nil)
}

@Test func theMenuBarSaysWhenToLeave() throws {
    let (_, day) = try load()
    let first = try pick(day, at: "2026-08-27T01:00:00Z")
    #expect(OfflineDay.lines(first).head.hasPrefix("GEA1000 @ UTown · starts "))
    #expect(OfflineDay.lines(first).big.hasPrefix("Leave by ~"))
    #expect(OfflineDay.lines(first).how == "R2 from PGP")
    let walk = try pick(day, at: "2026-08-27T05:10:00Z")
    #expect(OfflineDay.lines(walk).how == "Walk")
    #expect(OfflineDay.menuTitle(walk)?.hasPrefix("Leave ~") == true)
    let late = try pick(day, at: "2026-08-27T01:40:00Z")
    #expect(OfflineDay.menuTitle(late) == "Leave now")
    let home = try pick(day, at: "2026-08-27T07:30:00Z")
    #expect(OfflineDay.menuTitle(home) == nil)
    #expect(OfflineDay.lines(home).big == "Home, from COM 3")
    #expect(OfflineDay.lines(home).how == nil)
}

@Test func aBusWithAFareIsMarkedOffline() throws {
    let plan =
        #"{"date":"2026-08-27","items":[{"kind":"class","key":"c","label":"CS1010","title":"CS1010","status":"next","startsAt":"2026-08-27T02:00:00Z","leave":{"at":"2026-08-27T01:30:00Z","svc":"95","stop":"IT","paid":true}}]}"#
    let day = try JSONDecoder().decode(DayPlan.self, from: Data(plan.utf8))
    #expect(OfflineDay.lines(try pick(day, at: "2026-08-27T01:00:00Z")).how == "95 ($) from IT")
}

private func oneClass(_ more: String) throws -> DayPlan {
    let plan =
        #"{"date":"2026-08-27","items":[{"kind":"class","key":"c","label":"CS1010","title":"CS1010 @ COM3","status":"next","startsAt":"2026-08-27T02:00:00Z"\#(more)}]}"#
    return try JSONDecoder().decode(DayPlan.self, from: Data(plan.utf8))
}

@Test(arguments: ["", #","leave":null"#, #","leave":{"at":"soon"}"#]) func aClassWithNoLeaveTimeDoesNotSayToLeave(_ leave: String) throws {
    let class1 = try pick(try oneClass(leave), at: "2026-08-27T01:00:00Z")
    #expect(class1.step == .noLeave)
    let lines = OfflineDay.lines(class1)
    #expect(lines.head.hasPrefix("Starts ") && lines.big == "CS1010 @ COM3" && lines.how == nil)
    #expect(OfflineDay.menuTitle(class1) == nil)
}

@Test func aRiderOnTheBusIsNotToldToLeave() throws {
    let line = "On the D2 · off at UTown"
    let day = try oneClass(#","line":"\#(line)","onBus":{"svc":"D2","off":"UTown","arrive":"2026-08-27T01:40:00Z"}"#)
    let riding = try pick(day, at: "2026-08-27T01:30:00Z")
    let lines = OfflineDay.lines(riding)
    #expect(riding.step == .onBus && lines.big == "CS1010 @ COM3" && lines.how == line && OfflineDay.menuTitle(riding) == nil)
    let there = try pick(day, at: "2026-08-27T01:45:00Z")
    #expect(there.step == .noLeave && OfflineDay.lines(there).how == nil)
    let open = try oneClass(#","line":"\#(line)","onBus":{"svc":"D2","off":null,"arrive":null}"#)
    let begun = try pick(open, at: "2026-08-27T02:05:00Z")
    #expect(begun.step == .noLeave && OfflineDay.lines(begun).big == "CS1010 @ COM3")
}
