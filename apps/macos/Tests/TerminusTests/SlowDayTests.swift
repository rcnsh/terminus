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

    @MainActor @Test func aKeptDayIsAskedForAgainOnceTheServerIsBack() async throws {
        let token = "a-token-only-tests-send"
        #expect(TokenStore.write(token))
        let kept = #"{"date":"\#(OfflineDay.sgtDate(ServerClock.now))","items":[]}"#
        Kept.save(.day, Data(kept.utf8), for: token)
        FakeServer.start()
        FakeServer.answer("/api/me/next", status: 500)
        FakeServer.answer("/api/me/day", status: 500)
        let app = AppModel(snapshot: true)
        defer { quit(app) }
        app.paired = true
        app.showKept()
        #expect(app.day != nil)
        let asked = { FakeServer.asked.filter { $0 == "/api/me/day" }.count }
        await app.refresh()
        try? await Task.sleep(for: .milliseconds(200))
        #expect(app.error != nil && asked() == 1)
        FakeServer.answer("/api/me/next", status: 200)
        FakeServer.answer("/api/me/day", status: 200)
        await app.refresh()
        await until { asked() == 2 }
        #expect(app.error == nil && asked() == 2)
    }
}
