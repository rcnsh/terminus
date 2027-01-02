import AppKit
import SwiftUI
import Testing

@testable import Terminus

private var tokenA: String { FakeServer.token }
private var tokenB: String { FakeServer.token + "-b" }
private let link = "https://nusmods.com/timetable/sem-1/share?CS2030=LEC:1"
private let (preview, apply, profilePath) = ("/api/me/import/preview", "/api/me/import/apply", "/api/me/profile")

private func group(_ kind: String, _ count: Int, _ title: String, _ text: String, classes: String = "") -> String {
    #"{"kind":"\#(kind)","count":\#(count),"title":"\#(title)","text":"\#(text)","classes":[\#(classes)]}"#
}

private func previewBody(_ review: String, asks: Bool, _ title: String, _ action: String, _ groups: String...) -> String {
    #"{"review":"\#(review)","needsConfirmation":\#(asks),"title":"\#(title)","action":"\#(action)","term":"Semester 1","groups":[\#(groups.joined(separator: ","))]}"#
}

let previewThatAdds = previewBody("a", asks: false, "Add 2 classes?", "Import", group("added", 2, "Add 2 classes", "CS2030"))

private func replacing(_ review: String = "a", action: String = "Replace") -> String {
    previewBody(
        review, asks: true, "\(action) imported classes?", action,
        group("missing", 1, "1 module not found", "XX9999 has no classes in Semester 1"),
        group("removed", 1, "Remove 1 class", "MA2001", classes: #"{"name":"MA2001","when":"Wed 09:00","where":"LT19"}"#))
}

private func profile(_ labels: String...) -> String {
    let trips = labels.map { #"{"day":1,"arriveByMin":600,"to":"COM3","label":"\#($0)","venue":"COM3"}"# }
    return #"{"lang":"auto","trips":[\#(trips.joined(separator: ","))],"unresolved":[]}"#
}

private func applied(already: Bool = false) -> String {
    #"{"alreadyApplied":\#(already),"profile":\#(profile("CS2030")),"term":"Semester 1","needsReimport":false}"#
}

private final class FrontWindow: NSWindow {
    var isFront = true
    override var isKeyWindow: Bool { isFront }
}

extension TokenStoreTests {
    @MainActor private func opened(previewing: String = replacing()) async throws -> (AppModel, SetupModel) {
        let app = await startedAsA()
        app.popoverOpen = false
        for token in [tokenA, tokenB] { FakeServer.answer("/api/campus", to: token, with: try campusReply()) }
        FakeServer.answer(profilePath, to: tokenA, with: profile("CS2030", "MA2001"))
        FakeServer.answer(preview, to: tokenA, with: previewing)
        FakeServer.answer(apply, to: tokenA, with: applied())
        let setup = SetupModel(app: app)
        await setup.load()
        #expect(labels(setup) == ["CS2030", "MA2001"])
        return (app, setup)
    }

    @MainActor private func labels(_ setup: SetupModel) -> [String] { setup.classes.map(\.trip.label) }

    @MainActor private func settingsWindow(_ app: AppModel, _ setup: SetupModel) -> FrontWindow {
        let window = FrontWindow(
            contentRect: .init(x: 0, y: 0, width: 800, height: 600), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: SettingsWindow(app: app, setup: setup))
        window.orderFrontRegardless()
        return window
    }

    @MainActor private func show(_ pane: SettingsPane, in window: NSWindow, _ app: AppModel) async throws {
        app.settingsPane = pane
        await until { app.settingsPane == nil && window.title == pane.title }
        try await Task.sleep(for: .milliseconds(300))
    }

    private func sent(_ path: String) -> Int { FakeServer.senders("POST \(path)").count }

    @MainActor @Test func aLinkThatRemovesAClassSavesNothingUntilItIsConfirmed() async throws {
        let (app, setup) = try await opened()
        defer { quit(app) }
        await setup.importer.start(link)
        let review = try #require(setup.importer.review)
        #expect(review.preview.title == "Replace imported classes?" && review.preview.action == "Replace")
        #expect(review.preview.groups.map(\.kind) == ["missing", "removed"])
        #expect(sent(apply) == 0 && labels(setup) == ["CS2030", "MA2001"])
        await setup.importer.confirm()
        #expect(FakeServer.sent(apply) as? [String: String] == ["share": link, "review": "a"])
        #expect(setup.importer.review == nil && labels(setup) == ["CS2030"])
        #expect(setup.importer.imported?.leftOut.map(\.said) == ["1 module not found. XX9999 has no classes in Semester 1."])
    }

    @MainActor @Test func cancellingAnImportSendsNothingMore() async throws {
        let (app, setup) = try await opened()
        defer { quit(app) }
        await setup.importer.start(link)
        setup.importer.cancel()
        await setup.importer.confirm()
        #expect(setup.importer.review == nil && sent(apply) == 0 && labels(setup) == ["CS2030", "MA2001"])
    }

    @MainActor @Test(arguments: [previewThatAdds, replacing()], ["cancel", "another link", "sign out", "finish"])
    func aPreviewThatLandsTooLateChangesNothing(_ body: String, _ way: String) async throws {
        let (app, setup) = try await opened(previewing: body)
        defer { quit(app) }
        FakeServer.hold(preview)
        let reading = Task { await setup.importer.start(link) }
        await until { FakeServer.waiting(preview) == 1 }
        #expect(setup.importing)
        switch way {
        case "cancel": setup.importer.cancel()
        case "another link": setup.importer.linkChanged(to: link + "2")
        case "sign out": app.forgetAccount()
        default: await setup.finish(with: app)
        }
        #expect(!setup.importing)
        FakeServer.release(preview)
        await reading.value
        #expect(setup.importer.review == nil && setup.importer.error == nil && sent(apply) == 0)
        guard way == "cancel" || way == "another link" else { return }
        FakeServer.answer(preview, to: tokenA, with: replacing("b"))
        await setup.importer.start(link + "3")
        #expect(setup.importer.review?.preview.review == "b", "the next link is the one asked about")
    }

    @MainActor @Test func aLinkCancelledWhileAChangeIsStillSavingIsNeverSent() async throws {
        let (app, setup) = try await opened()
        defer { quit(app) }
        FakeServer.hold(profilePath)
        setup.setPace("fast")
        let reading = Task { await setup.importer.start(link) }
        await until { FakeServer.waiting(profilePath) == 1 && setup.importing }
        setup.importer.cancel()
        FakeServer.release(profilePath)
        await reading.value
        #expect(sent(preview) == 0 && !setup.importing)
    }

    @MainActor @Test func aTokenReplacedWithTheQuestionOpenEndsIt() async throws {
        let (app, setup) = try await opened()
        defer { quit(app) }
        await setup.importer.start(link)
        try await Task.sleep(for: .milliseconds(200))
        try replaceOnDisk(with: tokenB)
        await app.refresh(waiting: false)
        #expect(setup.stale && setup.importer.review == nil)
        await setup.importer.confirm()
        #expect(sent(apply) == 0 && FakeServer.changes(from: tokenB) == [])
    }

    @MainActor @Test func twoQuickClicksSendOneApplyAndItCannotBeClosedOnceSent() async throws {
        let (app, setup) = try await opened()
        defer { quit(app) }
        await setup.importer.start(link)
        FakeServer.hold(apply)
        let clicks = [Task { await setup.importer.confirm() }, Task { await setup.importer.confirm() }]
        await until { FakeServer.waiting(apply) == 1 }
        try await Task.sleep(for: .milliseconds(200))
        setup.importer.cancel()
        setup.setPace("fast")
        #expect(setup.importer.review?.isSaving == true && setup.walkPace == "normal")
        FakeServer.release(apply)
        for click in clicks { await click.value }
        #expect(sent(apply) == 1)
    }

    @MainActor @Test(arguments: [true, false]) func aTimetableChangedMeanwhileAsksAgain(_ asksFirst: Bool) async throws {
        let (app, setup) = try await opened(previewing: asksFirst ? replacing() : previewThatAdds)
        defer { quit(app) }
        FakeServer.answer(apply, status: 409)
        FakeServer.answer(
            apply, to: tokenA, with: #"{"error":"your timetable changed","preview":\#(replacing("b", action: "Update"))}"#)
        await setup.importer.start(link)
        if asksFirst { await setup.importer.confirm() }
        #expect(setup.importer.review?.error == "Your timetable changed." && setup.importer.review?.preview.action == "Update")
        #expect(labels(setup) == ["CS2030", "MA2001"])
        await setup.importer.confirm()
        #expect(FakeServer.sent(apply)?["review"] as? String == "b")
    }

    @MainActor @Test(arguments: [true, false]) func aLostReplyIsSentAgainAsItWas(_ asks: Bool) async throws {
        let (app, setup) = try await opened(previewing: asks ? replacing() : previewThatAdds)
        defer { quit(app) }
        FakeServer.answer(apply, status: URLError.Code.networkConnectionLost.rawValue)
        await setup.importer.start(link)
        if asks { await setup.importer.confirm() }
        #expect((asks ? setup.importer.review?.error : setup.importer.error) != nil)
        FakeServer.answer(apply, status: 200)
        FakeServer.answer(apply, to: tokenA, with: applied(already: true))
        if asks { await setup.importer.confirm() } else { await setup.importer.start(link) }
        #expect(sent(preview) == 1 && sent(apply) == 2 && labels(setup) == ["CS2030"] && setup.importer.error == nil)
    }

    private func end(_ how: String) {
        switch how {
        case "lost": FakeServer.answer(apply, status: URLError.Code.networkConnectionLost.rawValue)
        case "409":
            FakeServer.answer(apply, status: 409)
            FakeServer.answer(
                apply, to: tokenA, with: #"{"error":"your timetable changed","preview":\#(replacing("b", action: "Update"))}"#)
        default: break
        }
    }

    @MainActor @Test(arguments: ["lost", "409"], ["another pane", "the main window"])
    func aSaveThatFailsIsSaidOnceWhereTheRiderIs(_ how: String, _ place: String) async throws {
        let (app, setup) = try await opened(previewing: previewThatAdds)
        defer { quit(app) }
        let window = settingsWindow(app, setup)
        defer { window.close() }
        func go(_ pane: SettingsPane) async throws { try await show(pane, in: window, app) }
        func reason() -> String? { setup.importer.review?.error ?? setup.importer.error }
        try await go(.timetable)
        FakeServer.hold(apply)
        let saving = Task { await setup.importer.start(link) }
        await until { FakeServer.waiting(apply) == 1 }
        let isInSettings = place == "another pane"
        app.notSaved = "Not saved. Setup."
        if isInSettings { try await go(.trips) } else { window.isFront = false }
        end(how)
        FakeServer.release(apply)
        await saving.value
        let why = try #require(reason())
        #expect(setup.importFailed == (isInSettings ? why : nil))
        #expect(app.importFailed == (isInSettings ? nil : why))
        #expect(app.notSaved == "Not saved. Setup.", "setup's own reason is not replaced")
        if isInSettings {
            FakeServer.answer(profilePath, to: tokenA, with: profile("CS2030", "MA2001"))
            setup.setPace("fast")
            await until { !FakeServer.changes(from: tokenA).filter { $0.contains(profilePath) }.isEmpty && !setup.saving }
            #expect(setup.importFailed == why && reason() == why, "an edit that saves leaves it")
        }
        window.isFront = true
        if isInSettings {
            try await go(.timetable)
        } else {
            let asked = FakeServer.senders("GET \(profilePath)").count
            NotificationCenter.default.post(name: NSWindow.didBecomeKeyNotification, object: window)
            await until { FakeServer.senders("GET \(profilePath)").count > asked }
        }
        #expect(setup.importFailed == nil && app.importFailed == nil, "not said again")
        #expect(app.notSaved == "Not saved. Setup.", "nobody has read it yet")
        #expect(reason() == why, "Timetable still says it")
        let asked = FakeServer.senders("GET \(profilePath)").count
        setup.importer.cancel()
        await until { FakeServer.senders("GET \(profilePath)").count > asked }
        try await Task.sleep(for: .milliseconds(200))
    }

    @MainActor @Test func anImportThatSavesEndsWhatTheMainWindowSaidOfTheLastOne() async throws {
        let (app, setup) = try await opened()
        defer { quit(app) }
        let window = settingsWindow(app, setup)
        defer { window.close() }
        try await show(.timetable, in: window, app)
        await setup.importer.start(link)
        await until { window.attachedSheet != nil }
        window.isFront = false
        end("lost")
        await setup.importer.confirm()
        #expect(setup.importer.review?.error != nil && app.importFailed != nil)
        app.notSaved = "Not saved. Setup."
        FakeServer.answer(apply, status: 200)
        await setup.importer.confirm()
        #expect(setup.importer.imported != nil && app.importFailed == nil)
        #expect(app.notSaved == "Not saved. Setup.", "an import says nothing of setup's own change")
        await until { window.attachedSheet == nil }
        try await Task.sleep(for: .milliseconds(200))
    }

    @MainActor @Test(arguments: ["another pane", "the main window"])
    func anotherAccountIsNotToldOfAnImportThatFailed(_ place: String) async throws {
        let (app, setup) = try await opened(previewing: previewThatAdds)
        defer { quit(app) }
        let window = settingsWindow(app, setup)
        defer { window.close() }
        try await show(.timetable, in: window, app)
        FakeServer.hold(apply)
        let saving = Task { await setup.importer.start(link) }
        await until { FakeServer.waiting(apply) == 1 }
        if place == "another pane" { try await show(.trips, in: window, app) } else { window.isFront = false }
        end("lost")
        FakeServer.release(apply)
        await saving.value
        #expect((place == "another pane" ? setup.importFailed : app.importFailed) != nil)
        try replaceOnDisk(with: tokenB)
        let session = app.session
        await app.refresh(waiting: false)
        await until { app.session != session && setup.importer.error == nil }
        #expect(setup.importFailed == nil && app.importFailed == nil)
        try await Task.sleep(for: .milliseconds(500))
    }

    @MainActor @Test(arguments: ["lost", "409"])
    func anotherPaneWhileAnImportIsSavedKeepsItsLinkAndWhatItAsksOrSays(_ how: String) async throws {
        let (app, setup) = try await opened(previewing: previewThatAdds)
        defer { quit(app) }
        let window = settingsWindow(app, setup)
        defer { window.close() }
        func fields(_ view: NSView?) -> [String] {
            guard let view else { return [] }
            return ((view as? NSTextField).map { [$0.stringValue] } ?? []) + view.subviews.flatMap(fields)
        }
        func go(_ pane: SettingsPane) async throws { try await show(pane, in: window, app) }
        try await go(.timetable)
        FakeServer.hold(apply)
        let saving = Task { await setup.importer.start(link) }
        await until { FakeServer.waiting(apply) == 1 }
        try await go(.trips)
        end(how)
        FakeServer.release(apply)
        await saving.value
        try await go(.language)
        try await go(.timetable)
        await until { fields(window.contentView).contains(link) }
        #expect(setup.importer.review?.preview.review == (how == "409" ? "b" : nil))
        #expect((how == "409" ? setup.importer.review?.error : setup.importer.error) != nil)
        try await go(.trips)
        #expect(setup.importer.link == nil)
    }

    @MainActor @Test(arguments: ["lost", "409"]) func cancellingAfterwardsReadsTheTimetable(_ how: String) async throws {
        let (app, setup) = try await opened()
        defer { quit(app) }
        end(how)
        await setup.importer.start(link)
        await setup.importer.confirm()
        FakeServer.answer(profilePath, to: tokenA, with: profile("CS2030"))
        setup.importer.cancel()
        await until { labels(setup) == ["CS2030"] }
    }

    @MainActor @Test(arguments: ["saved", "lost", "409"])
    func leavingSetupWhileAnImportIsBeingSavedWaitsForItsAnswer(_ how: String) async throws {
        let (app, setup) = try await opened(previewing: previewThatAdds)
        defer { quit(app) }
        app.needsSetup = true
        FakeServer.hold(apply)
        let importing = Task { await setup.importer.start(link) }
        await until { FakeServer.waiting(apply) == 1 }
        let asked = FakeServer.queries("/api/me/next").count
        let leaving = Task { await setup.leave(app) }
        await until { setup.finishing }
        try await Task.sleep(for: .milliseconds(200))
        #expect(app.needsSetup && setup.finishing && FakeServer.queries("/api/me/next").count == asked)
        end(how)
        FakeServer.release(apply)
        let left = await leaving.value
        await importing.value
        #expect(left == (how == "saved") && app.needsSetup == !left && !setup.finishing)
        if left {
            await until { FakeServer.queries("/api/me/next").count > asked }
        } else {
            #expect((setup.importer.review?.error ?? setup.importer.error) != nil)
            FakeServer.answer(profilePath, to: tokenA, with: profile("CS2030"))
            setup.importer.cancel()
            await until { labels(setup) == ["CS2030"] }
            #expect(await setup.leave(app))
            #expect(!app.needsSetup)
            await until { FakeServer.queries("/api/me/next").count > asked }
        }
    }

    @MainActor @Test(arguments: [false, true], [true, false])
    func leavingSetupWithAHomeThatWaitsAndAnImportBeingSavedSavesBothInOrder(_ asks: Bool, _ lands: Bool) async throws {
        let (app, setup) = try await opened(previewing: asks ? replacing() : previewThatAdds)
        defer { quit(app) }
        func homesSent() -> Int { FakeServer.senders("PUT \(profilePath)").count }
        app.needsSetup = true
        FakeServer.answer(profilePath, status: 500)
        setup.setFirstHomeStop("KR-MRT")
        await until { setup.saveState?.failed == true }
        FakeServer.hold(apply)
        var importing = Task { await setup.importer.start(link) }
        if asks {
            await until { setup.importer.review != nil }
            #expect(setup.homeStops == ["KR-MRT"] && setup.saveState?.failed == true)
            importing = Task { await setup.importer.confirm() }
        }
        await until { FakeServer.waiting(apply) == 1 }
        let before = homesSent()
        let leaving = Task { await setup.leave(app) }
        await until { setup.finishing }
        try await Task.sleep(for: .milliseconds(200))
        #expect(homesSent() == before)
        FakeServer.answer(profilePath, status: 200)
        let trips = #"[{"day":1,"arriveByMin":600,"to":"COM3","label":"CS2030","venue":"COM3"}]"#
        FakeServer.answer(
            profilePath, to: tokenA, with: #"{"lang":"auto","home":{"stops":["KR-MRT"]},"seen":["onboarding"],"trips":\#(trips)}"#)
        if !lands { FakeServer.answer(apply, status: 502) }
        FakeServer.release(apply)
        #expect(await leaving.value == lands)
        await importing.value
        await until { homesSent() > before && !setup.saving }
        let saved = ProfileDoc(try #require(FakeServer.sent(profilePath)))
        #expect(saved.homeStops == ["KR-MRT"] && setup.homeStops == ["KR-MRT"] && setup.saveState == nil && app.notSaved == nil)
        #expect(app.needsSetup == !lands)
        if lands {
            #expect(saved.trips.map(\.label) == ["CS2030"])
        } else {
            #expect((asks ? setup.importer.review?.error : setup.importer.error) != nil)
        }
    }
}
