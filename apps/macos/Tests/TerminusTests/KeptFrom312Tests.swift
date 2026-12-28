import Foundation
import Testing

@testable import Terminus

private let kept = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../fixtures/kept-3.12")
    .standardized

private func saved(_ name: String) throws -> Data { try Data(contentsOf: kept.appendingPathComponent("\(name).json")) }

extension TokenStoreTests {
    @MainActor @Test func theCardAndDayA312MacSavedShowAfterTheUpdate() throws {
        defer {
            _ = TokenStore.write(nil)
            TokenStore.folder = nil
            try? FileManager.default.removeItem(at: dir)
        }
        let token = FakeServer.token
        let now = try #require(parseISODate("2026-08-27T01:01:00Z"))
        #expect(TokenStore.write(token))
        Kept.save(.next, try saved("class-bus"), for: token, skew: 0, now: now.addingTimeInterval(-60))
        Kept.save(.day, try saved("day"), for: token, skew: 0, now: now.addingTimeInterval(-60))
        let app = AppModel(snapshot: true)
        app.paired = true
        app.showKept(now: now)
        let journey = try #require(app.plan?.card?.journey)
        #expect(app.plan?.card?.title == "R2 · 09:06")
        #expect(journey.title == "To GEA1000 @ UTown · starts 10:00")
        #expect(app.day?.items.map(\.title) == ["GEA1000 @ UTown", "Home, from UTown", "CS2030 @ COM4", "Home, from COM 3"])
    }
}
