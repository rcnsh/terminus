import AppKit
import SwiftUI
import Testing

@testable import Terminus

private var tokenA: String { FakeServer.token }
private var tokenB: String { FakeServer.token + "-b" }
private let row =
    #"{"kind":"class","key":"a-row","label":"CLASS OF A","title":"CLASS OF A","status":"next","startsAt":"2026-08-27T02:00:00Z","removable":true}"#

extension TokenStoreTests {
    @MainActor private func signedInWithoutAnEmail() async -> AppModel {
        let today = OfflineDay.sgtDate(ServerClock.now)
        FakeServer.start()
        for (token, name, rows) in [(tokenA, "A", row), (tokenB, "B", "")] {
            FakeServer.answer("/api/me/next", to: token, with: #"{"label":"CARD OF \#(name)","mode":"trip","places":[]}"#)
            FakeServer.answer("/api/me/day", to: token, with: #"{"date":"\#(today)","items":[\#(rows)],"note":"\#(name)"}"#)
            FakeServer.answer("/api/me/profile", to: token, with: #"{"lang":"auto","home":{"stops":["\#(name)"]}}"#)
        }
        let app = AppModel(snapshot: true)
        app.startWithoutEmail()
        await until { app.plan?.label == "CARD OF A" && app.day?.note == "A" && !app.loading }
        app.popoverOpen = true
        app.selectNearby()
        await until { app.nearby != nil && !app.loading }
        app.select(.plan)
        await until { !app.loading }
        return app
    }

    @MainActor private func signInAsB(_ app: AppModel) async {
        FakeServer.hold("/api/me/next", "/api/me/day")
        let before = app.session
        app.chooseSetup = (tokenB, "b@example.com")
        app.keepSetup(mac: false)
        await until { app.session > before }
    }

    @MainActor @Test func signingInToAnotherAccountLeavesNothingOfTheFirst() async throws {
        let app = await signedInWithoutAnEmail()
        defer { quit(app) }
        let rowOfA = try #require(app.day?.items.first)
        app.removed = rowOfA
        await signInAsB(app)
        #expect(app.plan == nil && app.day == nil && app.nearby == nil && app.removed == nil && app.updated == nil)
        #expect(app.takeNewAccount() == nil)
        #expect(names(dir) == ["device-token"])
        app.removeFromToday(rowOfA)
        app.undoRemove()
        FakeServer.release("/api/me/next")
        FakeServer.release("/api/me/day")
        await until { app.plan?.label == "CARD OF B" && app.day?.note == "B" }
        #expect(app.plan?.label == "CARD OF B" && app.day?.note == "B")
        #expect(FakeServer.asked.filter { $0 == "/api/me/signal" } == [])
        await until { FakeServer.senders("/api/me/profile").contains(tokenB) }
        #expect(FakeServer.senders("/api/me/profile").contains(tokenB), "its language is looked up")
    }
}

private func names(_ dir: URL) -> [String] { ((try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []).sorted() }

extension TokenStoreTests {
    @MainActor @Test func setupOpensOnWhatWasSavedInSettingsFirst() async throws {
        let app = await signedInWithoutAnEmail()
        defer { quit(app) }
        FakeServer.answer("/api/campus", to: tokenA, with: try campusReply())
        let settings = SetupModel(session: { app.session })
        let window = NSWindow(
            contentRect: .init(x: 0, y: 0, width: 700, height: 540), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: SettingsWindow(app: app, setup: settings))
        window.orderFront(nil)
        defer { window.close() }
        await until { settings.profile != nil }
        settings.setHomeStops(["PGP"])
        let saved = #"{"lang":"auto","home":{"stops":["PGP"]}}"#
        FakeServer.answer("/api/me/profile", to: tokenA, with: saved)
        await settings.flush()
        #expect(settings.homeStops == ["PGP"])
        let setup = SetupModel(session: { app.session })
        await setup.load(new: app.takeNewAccount())
        #expect(setup.homeStops == ["PGP"])
    }

    private func campusReply() throws -> String {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../fixtures/setup")
            .standardized
        return try String(contentsOf: root.appendingPathComponent("campus-en.json"), encoding: .utf8)
    }
}
