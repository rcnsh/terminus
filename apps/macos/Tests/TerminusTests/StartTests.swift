import Foundation
import Testing

@testable import Terminus

private let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../..").standardized

extension TokenStoreTests {
    @MainActor private func signedOut(holding: Set<String> = []) -> AppModel {
        FakeServer.start(holding: holding)
        return AppModel(snapshot: true)
    }

    @MainActor @Test func theTapShowsTheMainScreenAndTheAccountIsMadeBehindIt() async {
        let app = signedOut(holding: ["/api/auth/anon"])
        defer { quit(app) }
        app.startWithoutEmail()
        #expect(app.signedInOrStarting && !app.paired)
        await until { FakeServer.asked.contains("/api/auth/anon") }
        await app.refresh()
        #expect(app.signedInOrStarting && FakeServer.asked == ["/api/auth/anon"])
        FakeServer.release("/api/auth/anon")
        await until { app.plan != nil && app.day != nil }
        try? await Task.sleep(for: .milliseconds(200))
        #expect(app.paired && app.anonymous && app.needsSetup && !app.startingAnon)
        #expect(FakeServer.asked.sorted() == ["/api/auth/anon", "/api/me/day", "/api/me/next"])
        app.anonymous = false
        app.needsSetup = false
    }

    @MainActor @Test func anAccountThatCannotBeMadeBringsTheStartScreenBackWithTheReason() async {
        let app = signedOut()
        defer { quit(app) }
        FakeServer.answer("/api/auth/anon", status: 503)
        app.startWithoutEmail()
        app.selectNearby()
        await until { !app.startingAnon }
        #expect(!app.signedInOrStarting && app.signInError != nil)
        #expect(app.target == .plan && !app.showNearby && !TokenStore.exists)
        #expect(FakeServer.asked == ["/api/auth/anon"])
        FakeServer.answer("/api/auth/anon", status: 201)
        app.startWithoutEmail()
        #expect(app.signInError == nil)
        await until { app.paired }
        #expect(app.paired)
        app.anonymous = false
        app.needsSetup = false
    }

    @MainActor @Test func setupOpensOnTheProfileTheAccountCameWith() async throws {
        let app = signedOut()
        defer { quit(app) }
        app.startWithoutEmail()
        await until { app.plan != nil && app.day != nil }
        let new = try #require(app.takeNewAccount())
        #expect(app.takeNewAccount() == nil)
        #expect(new.version == "\"0\"" && new.me?.anonymous == true)
        let setup = SetupModel(session: { app.session })
        await setup.load(new: new)
        #expect(setup.profile?["lang"] as? String == "auto")
        #expect(FakeServer.asked.sorted() == ["/api/auth/anon", "/api/campus", "/api/me/day", "/api/me/next"])
        app.anonymous = false
        app.needsSetup = false
    }

    @MainActor @Test func aChoiceThatFailsAtTheEndOfSetupIsStillSaidWhenThePopoverOpens() async throws {
        let app = await launched(holding: ["/api/me/next"])
        defer { quit(app) }
        struct Down: Error {}
        let campus = try JSONDecoder().decode(Campus.self, from: Data(#"{"stops":[],"residences":[]}"#.utf8))
        let setup = SetupModel(
            profile: ["walkPace": "normal", "seen": ["onboarding"]], campus: campus, session: { app.session },
            failureShows: .milliseconds(20),
            server: { .init(read: { throw Down() }, save: { _, _ in throw Down() }) })
        setup.setPace("fast")
        let finished = Task { await setup.finish(with: app) }
        await until { setup.walkPace == "normal" && setup.saveState == nil && !setup.saving }
        #expect(setup.walkPace == "normal" && setup.saveState == nil)
        FakeServer.release("/api/me/next")
        await finished.value
        await until { app.plan != nil && !app.loading }
        #expect(app.notSaved?.hasPrefix("Not saved.") == true)
        app.popoverOpen = true
        await app.refresh()
        await until { !app.loading }
        #expect(app.notSaved?.hasPrefix("Not saved.") == true)
        app.popoverOpen = false
        #expect(app.notSaved == nil)
    }

    @MainActor @Test func theStartScreenOpensTheConnectionOnceEachTimeItAppears() async {
        let app = signedOut()
        defer { quit(app) }
        app.popoverOpen = true
        await until { !FakeServer.asked.isEmpty }
        try? await Task.sleep(for: .milliseconds(100))
        #expect(FakeServer.asked == ["/favicon.svg"])
    }
}

@Test func theBuildShipsTheServersOwnCampusList() async throws {
    let resources = FileManager.default.temporaryDirectory.appendingPathComponent("resources-\(UUID().uuidString)")
    let kept = resources.appendingPathComponent("kept")
    try FileManager.default.createDirectory(at: kept, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: resources) }
    let copy = Process()
    copy.executableURL = root.appendingPathComponent("apps/macos/Support/setup-files.sh")
    copy.arguments = [resources.path]
    try copy.run()
    copy.waitUntilExit()
    #expect(copy.terminationStatus == 0)
    let shipped = resources.appendingPathComponent("setup")
    for zh in [false, true] {
        let name = "fixtures/setup/campus-\(zh ? "zh" : "en")"
        let list = try #require(MapFiles.readCampus(zh: zh, in: kept, shipped: shipped))
        #expect(try list.data == Data(contentsOf: root.appendingPathComponent("\(name).json")))
        #expect(try list.etag == String(contentsOf: root.appendingPathComponent("\(name).etag"), encoding: .utf8))
        #expect(MapFiles.CampusRead.of(age: list.savedAt.map { Date().timeIntervalSince($0) }) == .keptThenCheck)
        #expect(CampusCopy.parse(list.data)?.campus?.residences.isEmpty == false)
    }
    #expect(try String(contentsOf: root.appendingPathComponent("apps/macos/build.sh"), encoding: .utf8).contains("Support/setup-files.sh"))
}
