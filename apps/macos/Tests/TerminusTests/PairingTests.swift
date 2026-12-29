import Foundation
import Testing

@testable import Terminus

private var tokenA: String { FakeServer.token }
private var tokenB: String { FakeServer.token + "-b" }
private let (check, pairing, logout) = ("/api/pair/check", "/api/pair", "/api/auth/logout")
private var logouts: [String] { FakeServer.senders(logout) }

extension TokenStoreTests {
    @MainActor private func answersPairing(paired: Bool = false) {
        for asker in ["", tokenA] {
            FakeServer.answer(check, to: asker, with: #"{"name":"Safari on Mac","platform":"web","paired":\#(paired)}"#)
        }
        FakeServer.answer(pairing, to: "", with: #"{"activate":true,"token":"\#(tokenB)"}"#)
    }

    @MainActor private func atWelcome() -> AppModel {
        FakeServer.start()
        answersPairing()
        let app = AppModel(snapshot: true)
        app.openPairing()
        return app
    }

    @MainActor private func onA() async -> AppModel {
        let app = await startedAsA()
        answersPairing()
        app.openPairing()
        return app
    }

    @MainActor private func asked(_ app: AppModel) async {
        app.checkCode("ABC234")
        await until(within: 5) { app.pairQuestion != nil }
    }

    private func setFile(readable: Bool, locked: Bool) throws {
        let (fm, file) = (FileManager.default, TokenStore.fileURL.path)
        try fm.setAttributes([.immutable: false], ofItemAtPath: file)
        try fm.setAttributes([.posixPermissions: readable ? 0o600 : 0o000], ofItemAtPath: file)
        try fm.setAttributes([.immutable: locked], ofItemAtPath: file)
    }

    private func lockFolder(_ locked: Bool) throws {
        try FileManager.default.setAttributes([.immutable: locked], ofItemAtPath: dir.path)
    }

    private var inTheWay: String {
        L(
            "Couldn't save on this Mac, because an old file is in the way. In Finder, delete %@, then try again.",
            (TokenStore.fileURL.path as NSString).abbreviatingWithTildeInPath)
    }

    @MainActor @Test func aNewMacIsAskedOnceBeforeItPairs() async {
        let app = atWelcome()
        defer { quit(app) }
        FakeServer.answer(pairing, to: "", with: #"{"token":"\#(tokenB)"}"#)
        await asked(app)
        #expect(app.pairQuestion?.name == "Safari on Mac" && !app.paired && !app.pairBusy)
        #expect(FakeServer.senders(check) == [""] && !FakeServer.asked.contains(pairing))
        app.pair("ABC234")
        #expect(app.pairing && app.pairQuestion == nil)
        await until(within: 5) { app.paired && !app.pairing && !app.loading }
        #expect(TokenStore.read() == tokenB && !app.needsSetup && !app.pairPage)
        #expect(FakeServer.sent(pairing)?["code"] as? String == "ABC234" && FakeServer.sent(pairing)?["platform"] as? String == "mac")
        #expect(logouts.isEmpty && TokenStore.ended.isEmpty)
    }

    @MainActor @Test func aServerWithoutActivationNeverReceivesTheNewToken() async {
        let app = await onA()
        defer { quit(app) }
        await asked(app)
        FakeServer.answer(pairing, to: "", with: #"{"token":"\#(tokenB)"}"#)
        app.pair("ABC234")
        await until(within: 5) { !app.pairing }
        #expect(TokenStore.read() == tokenA && logouts.isEmpty)
        #expect(!FakeServer.senders("/api/me").contains(tokenB))
    }

    @MainActor @Test func aYesReplacesTheTimetableAndThenLeavesTheOldOne() async {
        let app = await onA()
        defer { quit(app) }
        app.addPlace(code: "COM3", label: "PLACE OF A")
        await asked(app)
        #expect(FakeServer.senders(check) == [tokenA] && TokenStore.read() == tokenA)
        FakeServer.hold(pairing, "/api/me")
        app.pair("ABC234")
        await until(within: 5) { FakeServer.waiting(pairing) == 1 }
        #expect(logouts.isEmpty && TokenStore.read() == tokenA, "nothing is left before the new token is kept")
        FakeServer.release(pairing)
        await until(within: 5) { FakeServer.waiting("/api/me") == 1 }
        #expect(FakeServer.senders("GET /api/me") == [tokenB])
        #expect(FakeServer.queries("/api/me") == ["activate=1"])
        #expect(TokenStore.read() == tokenA && TokenStore.ended == [tokenB] && logouts.isEmpty && app.added.count == 1)
        FakeServer.release("/api/me")
        await until(within: 5) { logouts == [tokenA] && TokenStore.ended.isEmpty }
        #expect(FakeServer.senders("POST " + logout) == [tokenA] && FakeServer.queries(logout) == ["replaced=1"])
        #expect(TokenStore.read() == tokenB && app.paired && app.added.isEmpty && !app.pairPage)
        await until(within: 5) { app.plan?.label == "CARD OF B" }
        #expect(TokenStore.ended.isEmpty)
    }

    @MainActor
    @Test(arguments: [
        (401, "{}"), (503, "{}"), (200, "unreadable"), (200, "{}"), (200, #"{"devices":0}"#), (200, #"{"devices":6}"#),
        (NSURLErrorNotConnectedToInternet, ""),
    ])
    func anUnconfirmedSwitchKeepsTheOldTimetable(
        _ status: Int, _ body: String
    ) async {
        let app = await onA()
        defer {
            app.added = []
            quit(app)
        }
        app.addPlace(code: "COM3", label: "PLACE OF A")
        FakeServer.answer("/api/me", status: status)
        FakeServer.answer("/api/me", to: tokenB, with: body)
        app.pair("ABC234")
        await until(within: 5) { !app.pairing }
        #expect(app.pairError != nil && app.pairPage && app.plan?.label == "CARD OF A")
        #expect(TokenStore.read() == tokenA && app.needsSetup)
        let again = AppModel(snapshot: true)
        again.showKept()
        #expect(again.plan?.label == "CARD OF A" && again.day?.note == "A")
        #expect(again.needsSetup && again.added == app.added && again.added.count == 1)
        await until(within: 5) { TokenStore.ended.isEmpty }
        #expect(logouts == [tokenB] && FakeServer.queries(logout) == ["discard=1"])
    }

    @MainActor @Test(arguments: [true, false]) func relaunchDuringASwitchOnlyDiscardsTheInactiveToken(_ switched: Bool) async {
        let app = await onA()
        defer { quit(app) }
        #expect(TokenStore.keepEnded(tokenB))
        if switched {
            #expect(TokenStore.keepEnded(tokenA, reason: .replaced))
            #expect(TokenStore.write(tokenB))
        }
        let again = AppModel(snapshot: true)
        again.endLeftSessions()
        again.showKept()
        await until(within: 5) { TokenStore.ended.isEmpty }
        #expect(TokenStore.read() == (switched ? tokenB : tokenA))
        #expect(logouts == [switched ? tokenA : tokenB] && FakeServer.queries(logout) == [switched ? "replaced=1" : "discard=1"])
        if !switched { #expect(again.plan?.label == "CARD OF A" && again.needsSetup) }
    }

    @MainActor @Test func anAccountThatArrivesDuringConfirmationStays() async throws {
        let app = await onA()
        defer { quit(app) }
        FakeServer.hold("/api/me")
        app.pair("ABC234")
        await until(within: 5) { FakeServer.waiting("/api/me") == 1 }
        try replaceOnDisk(with: tokenA + "-other")
        FakeServer.release("/api/me")
        await until(within: 5) { !app.pairing && TokenStore.ended.isEmpty }
        #expect(logouts == [tokenB] && TokenStore.read() == tokenA + "-other")
    }

    @MainActor @Test func aCodeOfItsOwnTimetableChangesNothing() async {
        let app = await onA()
        defer { quit(app) }
        answersPairing(paired: true)
        app.checkCode("ABC234")
        await until(within: 5) { app.alreadyPaired }
        #expect(app.pairQuestion == nil && app.pairError == nil && !app.pairBusy)
        app.closePairing()
        #expect(!app.alreadyPaired && !app.pairPage)
        #expect(TokenStore.read() == tokenA && !FakeServer.asked.contains(pairing) && logouts.isEmpty)
    }

    @MainActor @Test(arguments: [true, false]) func aRefusalSaysWhyAndKeepsWhatWasThere(_ full: Bool) async {
        let app = await onA()
        defer { quit(app) }
        let (path, status) = full ? (pairing, 409) : (check, 400)
        let why = full ? "that timetable is already on 5 devices" : "that code is wrong or has expired"
        FakeServer.answer(path, status: status)
        for asker in ["", tokenA] { FakeServer.answer(path, to: asker, with: #"{"error":"\#(why)"}"#) }
        if full {
            await asked(app)
            app.pair("ABC234")
        } else {
            app.checkCode("ABC234")
        }
        await until(within: 5) { app.pairError != nil }
        #expect(app.pairError == sentence(why) && app.pairPage && app.pairQuestion == nil)
        await until(within: 5) { !app.pairBusy }
        #expect(app.paired && TokenStore.read() == tokenA && app.plan?.label == "CARD OF A" && logouts.isEmpty)
        app.codeEdited()
        #expect(app.pairError == nil)
    }

    @MainActor @Test(arguments: ["edited", "left"]) func aCodeStillBeingCheckedIsDropped(_ how: String) async {
        let app = atWelcome()
        defer { quit(app) }
        FakeServer.hold(check)
        app.checkCode("ABC234")
        await until(within: 5) { FakeServer.waiting(check) == 1 }
        #expect(app.pairBusy)
        if how == "edited" { app.codeEdited() } else { app.closePairing() }
        #expect(!app.pairBusy)
        FakeServer.release(check)
        try? await Task.sleep(for: .milliseconds(200))
        #expect(app.pairQuestion == nil && app.pairError == nil && app.pairPage == (how == "edited"))
    }

    @MainActor @Test func aQuestionAskedUnderOneTimetableGoesWithIt() async throws {
        let app = await onA()
        defer { quit(app) }
        await asked(app)
        try replaceOnDisk(with: tokenA + "-other")
        await app.refresh(waiting: false)
        #expect(app.pairQuestion == nil)
    }

    @MainActor @Test func aTokenThatCameMeanwhileIsNotReplaced() async throws {
        let app = await onA()
        defer { quit(app) }
        FakeServer.hold(pairing)
        app.pair("ABC234")
        await until(within: 5) { FakeServer.waiting(pairing) == 1 }
        try replaceOnDisk(with: tokenA + "-other")
        await app.refresh(waiting: false)
        FakeServer.release(pairing)
        await until(within: 5) { logouts == [tokenB] }
        #expect(TokenStore.read() == tokenA + "-other" && app.paired && !app.pairing)
    }

    @MainActor @Test func theOldTimetableEndingWhileTheMacPairsDoesNotInterrupt() async {
        let app = await onA()
        defer { quit(app) }
        FakeServer.hold(pairing)
        app.pair("ABC234")
        await until(within: 5) { FakeServer.waiting(pairing) == 1 }
        FakeServer.end(tokenA)
        await app.refresh(waiting: false)
        #expect(app.paired && app.pairing && app.signedOutReason == nil)
        FakeServer.release(pairing)
        await until(within: 5) { app.plan?.label == "CARD OF B" }
        #expect(TokenStore.read() == tokenB && app.signedOutReason == nil)
    }

    @MainActor @Test(arguments: [true, false]) func startingAndPairingDoNotOverlap(_ pairsFirst: Bool) async {
        let app = atWelcome()
        defer { quit(app) }
        let (first, second) = pairsFirst ? (pairing, "/api/auth/anon") : ("/api/auth/anon", pairing)
        FakeServer.hold(first)
        if pairsFirst { app.pair("ABC234") } else { app.startSetup() }
        await until(within: 5) { FakeServer.waiting(first) == 1 }
        if pairsFirst { app.startSetup() } else { app.pair("ABC234") }
        FakeServer.release(first)
        await until(within: 5) { app.paired && !app.loading }
        #expect(!FakeServer.asked.contains(second) && TokenStore.read() == (pairsFirst ? tokenB : tokenA))
    }

    @MainActor @Test(arguments: ["busy", "offline"]) func theOldTimetableIsLeftOnceTheServerCanBeAsked(_ why: String) async {
        let app = await onA()
        app.giveBackAfterS = [0, 0.2, 0.2]
        defer {
            Quiet.after("1", scope: .signIn, now: .distantPast)
            quit(app)
        }
        FakeServer.hold(pairing)
        app.pair("ABC234")
        await until(within: 5) { FakeServer.waiting(pairing) == 1 }
        if why == "busy" { Quiet.after("1", scope: .signIn) } else { FakeServer.answer(logout, status: 503) }
        FakeServer.release(pairing)
        await until(within: 5) { TokenStore.read() == tokenB }
        try? await Task.sleep(for: .milliseconds(100))
        #expect(logouts.count == (why == "busy" ? 0 : 1) && TokenStore.ended == [tokenA])
        FakeServer.answer(logout, status: 200)
        await until(within: 5) { TokenStore.ended.isEmpty }
        #expect(logouts == (why == "busy" ? [tokenA] : [tokenA, tokenA]))
    }

    @MainActor @Test func aTimetableNotYetLeftAtQuittingIsLeftAtTheNextLaunch() async {
        let app = await onA()
        defer { quit(app) }
        app.giveBackAfterS = [0]
        FakeServer.answer(logout, status: 503)
        app.pair("ABC234")
        await until(within: 5) { logouts == [tokenA] }
        app.stop()
        FakeServer.answer(logout, status: 401)
        let again = AppModel(snapshot: true)
        again.endLeftSessions()
        await until(within: 5) { TokenStore.ended.isEmpty }
        #expect(logouts == [tokenA, tokenA] && TokenStore.read() == tokenB)
    }

    @MainActor @Test func anEndedTokenThatIsTheMacsOwnIsForgottenAndNotEnded() async {
        let app = await onA()
        defer { quit(app) }
        TokenStore.keepEnded(tokenA)
        AppModel(snapshot: true).endLeftSessions()
        await until(within: 5) { TokenStore.ended.isEmpty }
        #expect(logouts.isEmpty && TokenStore.read() == tokenA)
    }

    @MainActor @Test(arguments: [true, false]) func aPairingLeftWhileItRunsFinishesUnseen(_ works: Bool) async {
        let app = await onA()
        defer { quit(app) }
        if !works { FakeServer.answer(pairing, status: 409) }
        FakeServer.hold(pairing)
        app.pair("ABC234")
        await until(within: 5) { FakeServer.waiting(pairing) == 1 }
        app.leavePairing()
        #expect(!app.pairPage && app.pairing)
        FakeServer.release(pairing)
        await until(within: 5) { !app.pairing }
        #expect(!app.pairPage && app.pairError == nil && TokenStore.read() == (works ? tokenB : tokenA))
    }

    @MainActor @Test(arguments: ["pairing", "start"]) func aTokenThatCannotBeWrittenIsGivenBack(_ how: String) async throws {
        let app = atWelcome()
        _ = TokenStore.write("x")
        _ = TokenStore.write(nil)
        defer {
            try? lockFolder(false)
            quit(app)
        }
        try lockFolder(true)
        if how == "pairing" { app.pair("ABC234") } else { app.startSetup() }
        await until(within: 5) { app.startError != nil || app.pairError != nil }
        #expect(!app.paired && TokenStore.read() == nil)
        await until(within: 5) { logouts == [how == "pairing" ? tokenB : tokenA] }
    }

    @MainActor @Test func aPairingThatCannotBeKeptLeavesTheTimetableThatWasThere() async throws {
        let app = await onA()
        defer {
            try? setFile(readable: true, locked: false)
            quit(app)
        }
        await asked(app)
        try setFile(readable: true, locked: true)
        app.pair("ABC234")
        await until(within: 5) { app.pairError != nil }
        #expect(app.pairError == inTheWay && app.paired && TokenStore.read() == tokenA)
        await until(within: 5) { logouts == [tokenB] }
        #expect(Kept.read(.next, as: NextAnswer.self, for: tokenA)?.body.label == "CARD OF A")
    }

    @MainActor @Test func aFileThatCannotBeReplacedIsSaidWhereItWasPressed() async throws {
        let app = await onA()
        defer {
            try? setFile(readable: true, locked: false)
            quit(app)
        }
        try setFile(readable: false, locked: true)
        app.checkCode("ABC234")
        #expect(app.pairError == inTheWay && !app.pairBusy)
        app.deleteData(askedIn: app.session)
        #expect(app.leaveError == inTheWay && !app.leaving)
        #expect(!FakeServer.asked.contains(check) && !FakeServer.asked.contains("/api/me"))
        try setFile(readable: false, locked: false)
        await asked(app)
        #expect(TokenStore.read() == tokenA && FakeServer.senders(check) == [tokenA], "written again while terminus runs")
        #expect(app.paired && app.pairError == nil && app.plan?.label == "CARD OF A")
    }

    @MainActor @Test(arguments: ["pairing", "start"]) func aFileThatCannotBeReadAtLaunchIsReplacedUnlessLocked(_ how: String) async throws {
        for locked in [true, false] {
            let app = atWelcome()
            #expect(TokenStore.write("an-older-token"))
            try setFile(readable: false, locked: locked)
            if how == "pairing" { app.pair("ABC234") } else { app.startSetup() }
            await until(within: 5) { app.plan != nil || app.startError != nil || app.pairError != nil }
            #expect(app.paired == !locked && (app.startError ?? app.pairError) == (locked ? inTheWay : nil))
            #expect(TokenStore.read() == (locked ? nil : how == "start" ? tokenA : tokenB))
            try setFile(readable: true, locked: false)
            quit(app)
        }
    }

    @MainActor @Test func aRemovedMacPairsAgainAndForgetsItWasRemoved() async {
        let app = await onA()
        defer { quit(app) }
        FakeServer.end(tokenA)
        await app.refresh(waiting: false)
        await until(within: 5) { !app.paired }
        #expect(app.signedOutReason != nil)
        app.openPairing()
        app.pair("ABC234")
        await until(within: 5) { app.paired }
        #expect(app.signedOutReason == nil && !AppModel(snapshot: true).wasRemoved)
    }
}

@Test func theWarningNamesTheDeviceThatMadeTheCode() {
    #expect(pairWarning(from: "iPhone 17").contains("iPhone 17"))
}
