import Foundation
import Testing

@testable import Terminus

let fixtures = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent()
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

@MainActor @Test func aClassWithNoStopSaysSoOfflineUntilItEnds() throws {
    Lang.pref = "en"
    let day = try lessonDay("answers/day-needs-stop.json", without: ["4:600:UTOWN", "4:840:COM3"])
    let now = "2026-08-27T02:30:00Z"
    let lines = OfflineDay.lines(try pick(day, at: now))
    #expect(lines.head.hasPrefix("starts ") && lines.big == "HSI1000" && lines.how == "Needs a stop")
    #expect(OfflineDay.nextChange(day, now: parseISODate(now)!) == parseISODate("2026-08-27T05:00:00Z"))
}

@MainActor @Test func theLinesSayWhenToLeave() throws {
    Lang.pref = "en"
    let (_, day) = try load()
    let first = try pick(day, at: "2026-08-27T01:00:00Z")
    #expect(OfflineDay.lines(first).head.hasPrefix("GEA1000 @ UTown · starts "))
    #expect(OfflineDay.lines(first).big.hasPrefix("Leave by ~"))
    #expect(OfflineDay.lines(first).how == "R2 from PGP")
    let walk = try pick(day, at: "2026-08-27T05:10:00Z")
    #expect(OfflineDay.lines(walk).how == "Walk")
    let late = try pick(day, at: "2026-08-27T01:40:00Z")
    #expect(OfflineDay.lines(late).big == "Leave now")
    let home = try pick(day, at: "2026-08-27T07:30:00Z")
    #expect(OfflineDay.lines(home).big == "Home, from COM 3")
    #expect(OfflineDay.lines(home).how == nil)
}

private func classDay(_ more: String) throws -> DayPlan {
    let item = #"{"kind":"class","key":"k","title":"GEA1000 @ UTown","status":"next","startsAt":"2026-08-27T02:00:00Z"\#(more)}"#
    return try JSONDecoder().decode(DayPlan.self, from: Data(#"{"date":"2026-08-27","items":[\#(item)]}"#.utf8))
}

@MainActor @Test(arguments: ["", #","leave":null"#, #","onBus":null,"leave":null"#])
func aClassWithNoLeaveByIsShownWithoutTellingAnyoneToLeave(more: String) throws {
    Lang.pref = "en"
    for at in ["2026-08-27T01:00:00Z", "2026-08-27T02:10:00Z"] {
        let p = try pick(classDay(more), at: at)
        #expect(p.step == .noLeave)
        let starts = campusTime(try #require(p.item.starts))
        #expect(OfflineDay.lines(p) == .init(head: "starts \(starts)", big: "GEA1000 @ UTown", how: nil))
    }
}

@MainActor @Test func aboardTheBusTheOfflinePlanSaysSoUntilYouGetOff() throws {
    let line = "On the R2 · off at UTown"
    let day = try classDay(#","line":"\#(line)","onBus":{"svc":"R2","off":"UTown","arrive":"2026-08-27T01:51:30Z"}"#)
    let riding = try pick(day, at: "2026-08-27T01:45:00Z")
    #expect(riding.step == .onBus)
    #expect(OfflineDay.lines(riding).big == "GEA1000 @ UTown")
    #expect(OfflineDay.lines(riding).how == line)
    #expect(OfflineDay.nextChange(day, now: try #require(parseISODate("2026-08-27T01:45:00Z"))) == parseISODate("2026-08-27T01:51:30Z"))
    let off = try pick(day, at: "2026-08-27T01:52:00Z")
    #expect(off.step == .noLeave)
    #expect(OfflineDay.lines(off).how == nil)
}
