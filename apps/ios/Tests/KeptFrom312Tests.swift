import Foundation
import Testing

@testable import Terminus

private func saved(_ name: String) throws -> Data { try Data(contentsOf: fixtures.appendingPathComponent("kept-3.12/\(name).json")) }

@Test func aCardA312PhoneSavedKeepsItsWords() throws {
    let answer = try NextAnswer.decode(saved("class-bus"))
    let journey = try #require(answer.card?.journey)
    #expect(answer.title == "R2 · 09:06")
    #expect(journey.title == "To GEA1000 @ UTown · starts 10:00")
    #expect(journey.place == "GEA1000")
    #expect(journey.arriveStop == "~09:51")
    let ride = try NextAnswer.decode(saved("riding"))
    let over = try #require(ride.staleAt)
    let face = WidgetFace.of(paired: true, mode: .timetable, answer: ride, error: nil, offline: nil, now: over)
    #expect(face.headline == ride.title)
}

@Test func aDayA312PhoneSavedIsReadOffline() throws {
    let day = try JSONDecoder().decode(DayPlan.self, from: saved("day"))
    #expect(day.items.map(\.title) == ["GEA1000 @ UTown", "Home, from UTown", "CS2030 @ COM4", "Home, from COM 3"])
}

@Test func aWidgetsChoiceA312PhoneSavedIsKept() throws {
    let old = """
        {"mode":"stop:COM3","label":"COM 3","at":780000000,"fetchedAt":780000000,"error":"Offline",
        "json":"\(try saved("class-bus").base64EncodedString())"}
        """
    let slot = try JSONDecoder().decode(WidgetStore.Slot.self, from: Data(old.utf8))
    #expect(slot.mode == "stop:COM3" && slot.label == "COM 3" && slot.refreshFailed == nil)
    #expect(slot.answer?.title == "R2 · 09:06" && slot.answer?.refreshFailed == true)
}
