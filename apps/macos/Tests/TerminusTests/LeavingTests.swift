import AppKit
import Foundation
import SwiftUI
import Testing

@testable import Terminus

private var tokenA: String { FakeServer.token }
private let logout = "/api/auth/logout"
private var deletes: [String] { FakeServer.senders("DELETE /api/me") }
private let removed = "This Mac is no longer paired. It was removed on another device, or not used for 150 days."

extension TokenStoreTests {
    private func counts(_ n: Int) { FakeServer.answer("/api/me", to: tokenA, with: #"{"devices":\#(n)}"#) }

    @MainActor private func onItsOwnPane() async throws -> (AppModel, SetupModel) {
        let app = await startedAsA()
        FakeServer.answer("/api/campus", to: tokenA, with: try campusReply())
        counts(1)
        let settings = SetupModel(app: app)
        await settings.load()
        #expect(settings.message == nil && settings.deviceCount == 1)
        return (app, settings)
    }

    @MainActor private func isCleared(_ app: AppModel) -> Bool {
        !app.paired && TokenStore.read() == nil && app.plan == nil && app.day == nil && app.added.isEmpty && app.leaveError == nil
            && !app.leaving && !app.needsSetup
    }

    @MainActor @Test func theOnlyDeviceCanOnlyDelete() async throws {
        let (app, settings) = try await onItsOwnPane()
        defer { quit(app) }
        #expect(!settings.sharesTimetable)
        await settings.askToLeave(deleting: true)
        #expect(FakeServer.queries("/api/me").last == "")
        #expect(settings.leaving?.way == .delete(others: false))
        #expect(
            settings.leaving?.message
                == "This deletes your timetable, favourites and settings. Any API keys will stop working. This cannot be undone.")
    }

    @MainActor @Test func aDeviceAmongOthersCanUnpairOrDeleteEverywhere() async throws {
        let (app, settings) = try await onItsOwnPane()
        defer { quit(app) }
        counts(2)
        await settings.load()
        #expect(settings.sharesTimetable)
        await settings.askToLeave(deleting: false)
        #expect(settings.leaving?.way == .unpair)
        #expect(
            settings.leaving?.message == "Your timetable stays on your other devices. Pair again with a code from one of them.")
        await settings.askToLeave(deleting: true)
        #expect(settings.leaving?.way == .delete(others: true))
        #expect(
            settings.leaving?.message
                == "This deletes your timetable, favourites and settings on all your devices. Any API keys will stop working. This cannot be undone."
        )
    }

    @MainActor @Test func theLastDeviceLeftIsNotToldItsTimetableStays() async throws {
        let (app, settings) = try await onItsOwnPane()
        defer { quit(app) }
        counts(2)
        await settings.load()
        counts(1)
        await settings.askToLeave(deleting: false)
        #expect(settings.leaving == nil && !settings.sharesTimetable && settings.message == "Only this Mac has your timetable now.")
    }

    @MainActor @Test func nothingIsAskedWhenTheCountCannotBeRead() async throws {
        let (app, settings) = try await onItsOwnPane()
        defer { quit(app) }
        FakeServer.answer("/api/me", status: 503)
        for deleting in [true, false] {
            settings.message = nil
            await settings.askToLeave(deleting: deleting)
            #expect(settings.leaving == nil && settings.message != nil && !settings.busy)
        }
        #expect(app.paired && TokenStore.read() == tokenA)
    }

    @MainActor @Test(arguments: [true, false]) func anOutdatedMacCanDeleteButNotUnpair(_ deleting: Bool) async throws {
        let (app, settings) = try await onItsOwnPane()
        defer { quit(app) }
        counts(2)
        await settings.load()
        let served = FakeServer.senders("GET /api/me").count
        FakeServer.answer("/api/me", status: 426)
        defer { Outdated.mark(until: .distantPast) }
        await settings.askToLeave(deleting: deleting)
        #expect(FakeServer.senders("GET /api/me").count == served + 1)
        #expect(settings.leaving?.way == (deleting ? .delete(others: true) : nil) && (settings.message == nil) == deleting)
        if deleting { #expect(settings.leaving?.message.contains("Any API keys will stop working.") == true) }
    }

    @MainActor @Test func unpairingEndsThisMacAlone() async {
        let app = await startedAsA()
        defer { quit(app) }
        app.addPlace(code: "COM3", label: "PLACE OF A")
        FakeServer.hold(logout)
        app.unpair(askedIn: app.session)
        await until(within: 5) { FakeServer.waiting(logout) == 1 }
        #expect(app.paired && TokenStore.read() == tokenA && app.plan?.label == "CARD OF A")
        app.unpair()
        FakeServer.release(logout)
        await until(within: 5) { !app.paired }
        #expect(isCleared(app) && app.signedOutReason == nil)
        #expect(FakeServer.senders("POST " + logout) == [tokenA] && FakeServer.queries(logout) == [""])
        #expect(deletes.isEmpty && TokenStore.ended.isEmpty)
    }

    @MainActor @Test(arguments: [401, 409, 503, NSURLErrorNotConnectedToInternet]) func aFailedUnpairKeepsTheSetupEvenAtRelaunch(
        _ status: Int
    ) async {
        let app = await startedAsA()
        defer { quit(app) }
        FakeServer.answer(logout, status: status)
        app.unpair()
        await until(within: 5) { !app.leaving }
        #expect(app.paired && app.leaveError != nil && TokenStore.read() == tokenA)
        if status == 409 { #expect(app.leaveError == "This Mac is your only device. Pair another device first.") }
        #expect(TokenStore.ended.isEmpty && FakeServer.queries(logout) == [""])
        let again = AppModel(snapshot: true)
        again.endLeftSessions()
        again.showKept()
        #expect(again.plan?.label == "CARD OF A" && again.needsSetup)
        FakeServer.answer(logout, status: 200)
        app.unpair()
        await until(within: 5) { !app.paired }
        #expect(isCleared(app) && FakeServer.queries(logout) == ["", ""])
    }

    @MainActor @Test func unpairingLeavesAnAccountThatArrivedDuringLogout() async throws {
        let app = await startedAsA()
        defer { quit(app) }
        FakeServer.hold(logout)
        app.unpair()
        await until(within: 5) { FakeServer.waiting(logout) == 1 }
        try replaceOnDisk(with: tokenA + "-b")
        FakeServer.release(logout)
        await until(within: 5) { app.plan?.label == "CARD OF B" }
        #expect(app.paired && TokenStore.read() == tokenA + "-b" && FakeServer.senders(logout) == [tokenA])
    }

    @MainActor @Test func anUnpairedMacWhoseFileIsLockedStaysUnpairedAtTheNextLaunch() async throws {
        let app = await startedAsA()
        let (fm, file) = (FileManager.default, TokenStore.fileURL.path)
        defer {
            try? fm.setAttributes([.immutable: false], ofItemAtPath: file)
            quit(app)
        }
        try fm.setAttributes([.immutable: true], ofItemAtPath: file)
        app.unpair()
        await until(within: 5) { !app.paired }
        #expect(TokenStore.exists && TokenStore.read() == nil)
        try fm.setAttributes([.immutable: false], ofItemAtPath: file)
        AppModel(snapshot: true).endLeftSessions()
        await until(within: 5) { TokenStore.ended.isEmpty }
        #expect(!TokenStore.exists && FakeServer.queries(logout).allSatisfy { $0.isEmpty })
    }

    @MainActor @Test(arguments: [true, false], [true, false]) func unpairingWithAFileInTheWayStillEndsIt(_ readable: Bool, _ locked: Bool)
        async throws
    {
        let app = await startedAsA()
        let (fm, file) = (FileManager.default, TokenStore.fileURL.path)
        defer {
            try? fm.setAttributes([.immutable: false], ofItemAtPath: file)
            quit(app)
        }
        try fm.setAttributes([.posixPermissions: readable ? 0o600 : 0o000], ofItemAtPath: file)
        try fm.setAttributes([.immutable: locked], ofItemAtPath: file)
        app.unpair(askedIn: app.session)
        await until(within: 5) { !app.paired }
        #expect(FakeServer.senders(logout) == [tokenA] && TokenStore.exists == locked)
    }

    @MainActor @Test func deletingClearsTheMacOnceItIsDone() async {
        let app = await startedAsA()
        defer { quit(app) }
        app.addPlace(code: "COM3", label: "PLACE OF A")
        FakeServer.answer("/api/me", status: 403)
        app.deleteData(askedIn: app.session)
        await until(within: 5) { !app.leaving }
        #expect(app.leaveError != nil && app.paired && TokenStore.read() == tokenA)
        FakeServer.answer("/api/me", status: 200)
        app.deleteData(askedIn: app.session)
        await until(within: 5) { !app.paired }
        #expect(isCleared(app) && app.signedOutReason == nil)
        #expect(deletes == [tokenA, tokenA] && !FakeServer.asked.contains(logout))
    }

    @MainActor private func whoseDeleteWasLost(_ app: AppModel, landed: Bool) async {
        FakeServer.answer("/api/me", status: 502)
        app.deleteData(askedIn: app.session)
        await until(within: 5) { !app.leaving }
        #expect(app.paired && app.leaveError != nil)
        FakeServer.answer("/api/me", status: 200)
        if landed { FakeServer.end(tokenA) }
    }

    @MainActor @Test(arguments: ["delete", "refresh"]) func aDeleteWhoseReplyWasLostWorked(_ then: String) async {
        let app = await startedAsA()
        defer { quit(app) }
        await whoseDeleteWasLost(app, landed: true)
        if then == "delete" { app.deleteData(askedIn: app.session) } else { await app.refresh(waiting: false) }
        await until(within: 5) { !app.paired && !app.leaving }
        #expect(isCleared(app) && app.signedOutReason == nil)
    }

    @MainActor @Test func aLostDeleteIsForgottenOnceTheServerAnswersAgain() async {
        let app = await startedAsA()
        defer { quit(app) }
        await whoseDeleteWasLost(app, landed: false)
        await app.refresh(waiting: false)
        #expect(app.paired && app.error == nil)
        FakeServer.end(tokenA)
        await app.refresh(waiting: false)
        await until(within: 5) { !app.paired }
        #expect(app.signedOutReason == removed)
    }

    @MainActor @Test func aRefreshSentBeforeADeleteDoesNotShowItFailed() async {
        let app = await startedAsA()
        defer { quit(app) }
        FakeServer.hold("/api/me/next")
        app.planFetched = nil
        let refresh = Task { await app.refresh(waiting: false) }
        await until(within: 5) { FakeServer.waiting("/api/me/next") == 1 }
        await whoseDeleteWasLost(app, landed: false)
        FakeServer.release("/api/me/next")
        _ = await refresh.value
        FakeServer.end(tokenA)
        await app.refresh(waiting: false)
        await until(within: 5) { !app.paired }
        #expect(isCleared(app) && app.signedOutReason == nil)
    }

    @MainActor @Test(arguments: ["refresh", "devices", "leaving", "delete"]) func aRemovedMacGoesBackToWelcomeAndSaysWhatHappened(
        _ noticed: String
    ) async throws {
        let (app, settings) = try await onItsOwnPane()
        defer { quit(app) }
        app.addPlace(code: "COM3", label: "PLACE OF A")
        FakeServer.end(tokenA)
        switch noticed {
        case "refresh": await app.refresh(waiting: false)
        case "devices": await settings.loadDevices()
        case "leaving": await settings.askToLeave(deleting: false)
        default: app.deleteData(askedIn: app.session)
        }
        await until(within: 5) { !app.paired }
        #expect(isCleared(app) && app.signedOutReason == removed && !app.pairedOrStarting && app.pairError == nil)
        #expect(settings.message == nil && settings.leaving == nil)
        #expect(!FakeServer.asked.contains(logout) && Kept.read(.next, as: NextAnswer.self, for: tokenA) == nil)
        #expect(AppModel(snapshot: true).signedOutReason == removed, "still said after a relaunch")
        FakeServer.start()
        app.startSetup()
        await until(within: 5) { app.paired }
        #expect(app.signedOutReason == nil)
    }

    @MainActor @Test(arguments: ["report", "step", "signal", "search"]) func aButtonThatFindsTheMacRemovedGoesBackToWelcome(
        _ button: String
    )
        async throws
    {
        let app = await startedAsA()
        defer { quit(app) }
        app.stop()
        FakeServer.end(tokenA)
        switch button {
        case "report":
            app.startReport()
            app.reportReason = "times-off"
            app.sendReport()
        case "step":
            let step = #"{"trip":"class","earlierLabel":"","laterLabel":"","bestLabel":""}"#
            app.target = .code("COM3", label: "COM3")
            app.step(try JSONDecoder().decode(NextAnswer.Step.self, from: Data(step.utf8)), to: nil)
        case "signal": app.signal(CardAction(id: "away", label: "", trip: "class"))
        default:
            app.target = .code("COM3", label: "COM3")
            app.setFrom(.code("PGP", label: "PGP"))
        }
        await until(within: 1) { !app.paired }
        #expect(isCleared(app) && app.signedOutReason == removed && app.error == nil && app.reportResult == nil)
    }

    @MainActor @Test func feedbackFromARemovedMacIsNotCalledSent() async throws {
        let (app, settings) = try await onItsOwnPane()
        defer { quit(app) }
        FakeServer.end(tokenA)
        #expect(await settings.sendFeedback("Late") != nil)
        #expect(!app.paired && app.signedOutReason == removed)
    }

    @MainActor @Test func anOutdatedMacCanTryALostDeleteAgain() async {
        let app = await startedAsA()
        defer { quit(app) }
        await whoseDeleteWasLost(app, landed: false)
        FakeServer.answer("GET /api/me", status: 426)
        defer { Outdated.mark(until: .distantPast) }
        app.deleteData(askedIn: app.session)
        await until(within: 5) { !app.leaving }
        #expect(isCleared(app) && deletes == [tokenA, tokenA])
    }

    @MainActor @Test func aQuestionStillComingWhenThePaneIsLeftIsNotAsked() async throws {
        let (app, settings) = try await onItsOwnPane()
        defer { quit(app) }
        FakeServer.hold("/api/me")
        let asking = Task { await settings.askToLeave(deleting: true) }
        await until(within: 5) { FakeServer.waiting("/api/me") == 1 }
        settings.stopLeaving()
        FakeServer.release("/api/me")
        await asking.value
        #expect(settings.leaving == nil && !settings.busy)
        await settings.askToLeave(deleting: true)
        #expect(settings.leaving != nil)
        settings.stopLeaving()
        #expect(settings.leaving == nil)
    }

    @MainActor @Test func removingAPhoneTakesItsWatchOffTheListToo() async throws {
        let (app, settings) = try await onItsOwnPane()
        defer { quit(app) }
        FakeServer.answer(
            "/api/me/devices", to: tokenA,
            with: #"""
                {"devices":[{"id":"w","platform":"ios","watch":true,"phone":"p"},{"id":"mac","platform":"mac","watch":false,"current":true},
                {"id":"p","platform":"ios","watch":false,"phone":null},{"id":"b","name":"Safari on Mac","platform":"web","watch":false}]}
                """#)
        await settings.loadDevices()
        #expect(settings.devices.map(settingsInOrder)?.map(\.id) == ["mac", "p", "w", "b"], "a watch is under its phone")
        #expect(settings.deviceCount == 3, "a watch is not counted")
        for (id, left) in [("p", ["mac", "b"]), ("b", ["mac"])] {
            await settings.remove(try #require(settings.devices?.first { $0.id == id }))
            #expect(settings.devices?.map(\.id) == left && FakeServer.asked.contains("/api/me/devices/\(id)"))
        }
        #expect(!settings.sharesTimetable, "this Mac is the only one again")
    }

    @MainActor @Test func theContactLineIsSentOnlyWhenThereIsOne() async throws {
        let (app, settings) = try await onItsOwnPane()
        defer { quit(app) }
        let path = "/api/me/feedback"
        #expect(await settings.sendFeedback("Late", contact: " @kentridge ") == nil)
        #expect(FakeServer.sent(path)?["contact"] as? String == "@kentridge")
        #expect(await settings.sendFeedback("Late", contact: "  ") == nil)
        #expect(FakeServer.sent(path)?["note"] as? String == "Late" && FakeServer.sent(path)?["contact"] == nil)
        app.startReport()
        (app.reportReason, app.reportContact) = ("times-off", "@kentridge")
        app.sendReport()
        await until(within: 5) { app.reportSent }
        #expect(FakeServer.sent(path)?["contact"] as? String == "@kentridge")
        #expect(FakeServer.sent(path)?["reason"] as? String == "times-off")
        app.startReport()
        #expect(app.reportContact.isEmpty)
    }
}

@MainActor @Test func theContactLineStaysOneLineOfAHundred() {
    #expect(ContactField.clipped("a\nb") == "a b")
    #expect(ContactField.clipped(String(repeating: "x", count: 120)).count == 100)
    #expect(ContactField.clipped(String(repeating: "🚌", count: 60)).utf16.count <= 100)
}
