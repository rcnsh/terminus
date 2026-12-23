import Foundation
import Testing

@testable import Terminus

extension TokenStoreTests {
    @MainActor @Test func aSlowDayHoldsUpNoChoice() async {
        let app = await launched(holding: ["/api/me/day"])
        defer { quit(app) }
        app.popoverOpen = true
        await until { app.plan != nil && FakeServer.asked.contains("/api/me/day") }
        app.selectNearby()
        await until { app.nearby != nil }
        #expect(app.nearby != nil)
        app.select(.place(key: "mrt"))
        await until { app.shown != nil }
        #expect(app.shown != nil && app.day == nil)
    }

    @MainActor @Test func aSlowDayOfTheLastAccountHoldsUpNoCardAndIsNotShown() async {
        let app = await launched(holding: ["/api/me/day"])
        defer { quit(app) }
        await until { app.plan != nil && FakeServer.asked.contains("/api/me/day") }
        app.unpair()
        #expect(TokenStore.write("a-token-only-tests-send"))
        app.paired = true
        app.start(waiting: true)
        await until { app.plan != nil }
        #expect(app.plan != nil && app.day == nil)
        await until { FakeServer.asked.filter { $0 == "/api/me/day" }.count == 2 }
        FakeServer.releaseFirst("/api/me/day", saying: #"{"date":"2000-01-01","items":[]}"#)
        try? await Task.sleep(for: .milliseconds(200))
        #expect(app.day == nil)
        FakeServer.release("/api/me/day")
        await until { app.day != nil }
        #expect(app.day?.date != "2000-01-01")
    }
}
