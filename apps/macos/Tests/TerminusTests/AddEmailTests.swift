import Foundation
import Testing

@testable import Terminus

private var tokenA: String { FakeServer.token }
private var tokenB: String { FakeServer.token + "-b" }
private let notSaved = "Couldn't save the sign-in on this Mac. Check that there's enough disk space, then try again."
private let pollSoonS: TimeInterval = 0.5

extension TokenStoreTests {
    @MainActor private func withItsMarkLost(ending outcome: String = "added-email") async -> AppModel {
        let app = await signedInWithoutAnEmail()
        app.addPlace(code: "COM3", label: "PLACE OF A")
        app.anonymous = false
        for sender in ["", tokenA, tokenB] {
            FakeServer.answer("/api/auth/app/start", to: sender, with: #"{"request":"r","poll":"p","match":7}"#)
        }
        FakeServer.answer(
            "/api/auth/app/code", to: "",
            with: #"{"status":"approved","token":"\#(tokenB)","email":"a@example.com","outcome":"\#(outcome)"}"#)
        return app
    }

    @MainActor private func asksForACode(_ app: AppModel) async {
        app.signIn(email: "a@example.com")
        await until(within: 5) { app.signInWaiting != nil }
    }

    @MainActor private func leave(_ app: AppModel) {
        app.cancelSignIn()
        app.added = []
        app.signedOutReason = nil
        quit(app)
    }

    @MainActor @Test(arguments: ["added-email", "signed-in", "moved-setup"])
    func addingAnEmailSendsTheSignInThisMacHolds(_ outcome: String) async {
        let app = await withItsMarkLost(ending: outcome)
        defer { leave(app) }
        await asksForACode(app)
        #expect(FakeServer.senders("/api/auth/app/start") == [tokenA])
        app.enterCode("123456")
        await until(within: 5) { app.plan?.label == "CARD OF B" }
        #expect(app.added.map(\.code) == ["COM3"])
        #expect(app.paired && !app.anonymous && !app.needsSetup && TokenStore.read() == tokenB)
        #expect(FakeServer.senders("/api/auth/app/code") == [""])
        #expect(FakeServer.servers == [Api.base])
    }

    @MainActor @Test func anAccountMadeInsteadOfJoinedInheritsNothing() async {
        let app = await withItsMarkLost(ending: "created")
        defer { leave(app) }
        await asksForACode(app)
        app.enterCode("123456")
        await until(within: 5) { app.plan?.label == "CARD OF B" }
        #expect(app.added.isEmpty && app.needsSetup)
    }

    @MainActor @Test func theOldSignInEndingWhileTheEmailIsAddedDoesNotSignOut() async {
        let app = await withItsMarkLost()
        defer { leave(app) }
        await asksForACode(app)
        FakeServer.answer("/api/me/next", status: 401)
        await app.refresh(waiting: false)
        #expect(app.paired && app.signInWaiting != nil && TokenStore.read() == tokenA)
        FakeServer.answer("/api/me/next", status: 200)
        app.enterCode("123456")
        await until(within: 5) { app.plan?.label == "CARD OF B" }
        #expect(app.added.map(\.code) == ["COM3"])
    }

    @MainActor @Test func aJoinThatFailsLeavesTheAccountThatWasThereAndCanBeTriedAgain() async {
        let app = await withItsMarkLost(ending: "choose")
        defer { leave(app) }
        await asksWhichToKeep(app)
        FakeServer.answer("/api/auth/app/merge", status: 503)
        app.keepSetup(mac: true)
        await until(within: 5) { app.signInError != nil && !app.signingIn }
        await app.refresh(waiting: false)
        #expect(app.paired && TokenStore.read() == tokenA && app.plan?.label == "CARD OF A" && app.day?.note == "A")
        #expect(app.chooseSetup != nil && app.added.count == 1)
        FakeServer.answer("/api/auth/app/merge", status: 200)
        app.keepSetup(mac: true)
        await until(within: 5) { app.plan?.label == "CARD OF B" }
        #expect(app.added.map(\.code) == ["COM3"] && app.signInError == nil)
        #expect(FakeServer.servers == [Api.base])
    }

    @MainActor private func asksWhichToKeep(_ app: AppModel) async {
        await asksForACode(app)
        app.enterCode("123456")
        await until(within: 5) { app.chooseSetup != nil }
    }

    @MainActor @Test(arguments: [true, false]) func anotherAccountsEndedSignInIsNoticedWhileTheLastOneAddsAnEmail(_ choosing: Bool)
        async throws
    {
        let app = await withItsMarkLost(ending: "choose")
        defer { leave(app) }
        if choosing { await asksWhichToKeep(app) } else { await asksForACode(app) }
        try replaceOnDisk(with: tokenA + "-other")
        await app.refresh(waiting: false)
        await until { !app.loading }
        #expect(app.paired && app.chooseSetup == nil)
        FakeServer.answer("/api/me/next", status: 401)
        await app.refresh(waiting: false)
        #expect(!app.paired && app.signedOutReason != nil && app.signInWaiting == nil)
    }

    @MainActor @Test func theChoiceAboutOneAccountIsNotMadeUnderAnother() async throws {
        let app = await withItsMarkLost(ending: "choose")
        defer { leave(app) }
        await asksWhichToKeep(app)
        try replaceOnDisk(with: tokenA + "-other")
        app.keepSetup(mac: true)
        await until(within: 5) { app.chooseSetup == nil && !app.signingIn }
        #expect(!FakeServer.asked.contains("/api/auth/app/merge") && TokenStore.read() == tokenA + "-other")
    }

    @MainActor @Test func anEmailTypedUnderOneAccountIsNotSentUnderAnother() async throws {
        let app = await withItsMarkLost()
        defer { leave(app) }
        try replaceOnDisk(with: tokenB)
        app.signIn(email: "a@example.com")
        await until(within: 5) { app.plan?.label == "CARD OF B" }
        #expect(!FakeServer.asked.contains("/api/auth/app/start") && !app.signingIn)
        await asksForACode(app)
        #expect(FakeServer.senders("/api/auth/app/start") == [tokenB])
    }

    @MainActor @Test(arguments: [true, false]) func anEmailAskedForUnderOneAccountIsDroppedWithIt(_ noticed: Bool) async throws {
        let app = await withItsMarkLost()
        defer { leave(app) }
        await asksForACode(app)
        try replaceOnDisk(with: tokenA + "-other")
        if noticed { await app.refresh(waiting: false) }
        app.enterCode("123456")
        await until(within: 5) { app.signInWaiting == nil && !app.signingIn && !app.loading }
        #expect(TokenStore.read() == tokenA + "-other" && app.chooseSetup == nil && app.signInError == nil)
        #expect(FakeServer.asked.contains("/api/auth/app/code") != noticed)
        #expect(app.added.isEmpty && !FakeServer.asked.contains("/api/auth/app/merge"))
    }

    @MainActor private func atTheStart() -> AppModel {
        FakeServer.start()
        for sender in ["", tokenA] {
            FakeServer.answer("/api/auth/app/start", to: sender, with: #"{"request":"r","poll":"p","match":7}"#)
        }
        FakeServer.answer(
            "/api/auth/app/code", to: "",
            with: #"{"status":"approved","token":"\#(tokenB)","email":"a@example.com","outcome":"signed-in"}"#)
        return AppModel(snapshot: true)
    }

    @MainActor @Test(arguments: [true, false]) func startingWithoutAnEmailDropsTheOneAskedForBefore(_ sent: Bool) async {
        let app = atTheStart()
        defer { leave(app) }
        if sent {
            await asksForACode(app)
        } else {
            FakeServer.hold("/api/auth/app/start")
            app.signIn(email: "a@example.com")
            await until(within: 5) { FakeServer.asked.contains("/api/auth/app/start") }
        }
        app.startWithoutEmail()
        #expect(app.signInWaiting == nil && !app.signingIn)
        await until(within: 5) { app.paired && app.plan != nil && !app.loading }
        FakeServer.release("/api/auth/app/start")
        try? await Task.sleep(for: .milliseconds(200))
        app.enterCode("123456")
        #expect(app.signInWaiting == nil && !app.signingIn && !FakeServer.asked.contains("/api/auth/app/code"))
        #expect(TokenStore.read() == tokenA && app.anonymous)
        await asksForACode(app)
        #expect(FakeServer.senders("/api/auth/app/start") == ["", tokenA])
    }

    @MainActor @Test(arguments: ["/api/auth/anon", "/api/pair"]) func anAccountThatComesAfterASignInDoesNotReplaceIt(_ slow: String) async {
        let app = atTheStart()
        defer { leave(app) }
        FakeServer.answer("/api/pair", to: "", with: #"{"token":"\#(tokenA)"}"#)
        FakeServer.hold(slow)
        if slow == "/api/pair" { app.pair("ABCDEF") } else { app.startWithoutEmail() }
        await until(within: 5) { FakeServer.asked.contains(slow) }
        await asksForACode(app)
        app.enterCode("123456")
        await until(within: 5) { TokenStore.read() == tokenB }
        FakeServer.release(slow)
        await until(within: 5) { !app.pairing && !app.startingAnon }
        #expect(TokenStore.read() == tokenB && app.paired && !app.anonymous && !app.needsSetup)
    }

    @MainActor @Test func signingOutDropsTheEmailAskedForBefore() async {
        let app = await withItsMarkLost()
        defer { leave(app) }
        await asksForACode(app)
        FakeServer.hold("/api/auth/app/code")
        app.enterCode("123456")
        await until(within: 5) { FakeServer.asked.contains("/api/auth/app/code") }
        app.unpair()
        FakeServer.release("/api/auth/app/code")
        try? await Task.sleep(for: .milliseconds(200))
        #expect(!app.paired && TokenStore.read() == nil && app.signInWaiting == nil && !app.signingIn)
        await until(within: 5) { FakeServer.senders("/api/auth/logout").contains(tokenB) }
    }

    @MainActor @Test(arguments: ["sign out", "another account"])
    func leavingTheAccountWhileTheChoiceIsSentHolds(_ how: String) async throws {
        let app = await withItsMarkLost(ending: "choose")
        defer { leave(app) }
        await asksWhichToKeep(app)
        FakeServer.hold("/api/auth/app/merge")
        app.keepSetup(mac: true)
        await until(within: 5) { FakeServer.asked.contains("/api/auth/app/merge") }
        if how == "sign out" { app.unpair() } else { try replaceOnDisk(with: tokenA + "-other") }
        FakeServer.release("/api/auth/app/merge")
        try await Task.sleep(for: .milliseconds(300))
        await until(within: 5) { app.paired == (how == "another account") }
        #expect(TokenStore.read() == (how == "another account" ? tokenA + "-other" : nil))
        #expect(app.chooseSetup == nil && !app.signingIn && app.added.isEmpty)
        await until(within: 5) { FakeServer.senders("/api/auth/logout").contains(tokenB) }
    }

    @MainActor @Test func theShippedAppAsksAboutASignInEveryThreeSeconds() {
        #expect(AppModel(snapshot: true).signInPollS == 3)
    }

    @MainActor private func replies(_ path: String, _ status: Int, _ body: String) {
        FakeServer.answer(path, status: status)
        FakeServer.answer(path, to: "", with: body)
    }
    private var approved: String { #"{"status":"approved","token":"\#(tokenB)","email":"a@example.com","outcome":"moved-setup"}"# }
    private var expired: String { #"{"status":"expired","error":"that request expired; start again"}"# }

    @MainActor @Test(arguments: [true, false]) func aRightCodeSignsInWhicheverReplyComesFirst(_ byTheCode: Bool) async {
        let app = await withItsMarkLost()
        app.signInPollS = pollSoonS
        defer { leave(app) }
        let (code, poll) = ("/api/auth/app/code", "/api/auth/app/poll")
        if byTheCode { replies(poll, 200, expired) } else { replies(code, 400, expired) }
        replies(byTheCode ? code : poll, 200, approved)
        FakeServer.hold(byTheCode ? code : poll)
        await asksForACode(app)
        if !byTheCode { await until(within: 10) { FakeServer.waiting(poll) == 1 } }
        app.enterCode("123456")
        await until(within: 10) { FakeServer.asked.contains(code) && FakeServer.asked.contains(poll) }
        try? await Task.sleep(for: .milliseconds(200))
        #expect(app.signInError == nil && app.signInWaiting != nil && app.signingIn)
        FakeServer.release(byTheCode ? code : poll)
        await until(within: 5) { app.plan?.label == "CARD OF B" }
        #expect(TokenStore.read() == tokenB && !app.signingIn && app.signInError == nil && app.added.count == 1)
    }

    @MainActor @Test(arguments: ["no code", "wrong code", "expired code", "expired code, poll out"])
    func aRequestThatHasExpiredSaysSoOnce(_ how: String) async {
        let app = await withItsMarkLost()
        app.signInPollS = pollSoonS
        defer { leave(app) }
        let poll = "/api/auth/app/poll"
        replies(poll, 200, how == "expired code" ? #"{"status":"pending"}"# : expired)
        let entered = how == "wrong code" ? #"{"status":"pending","error":"that code isn't right"}"# : expired
        replies("/api/auth/app/code", 400, entered)
        if how == "expired code, poll out" { FakeServer.hold(poll) }
        await asksForACode(app)
        if how == "expired code, poll out" { await until(within: 5) { FakeServer.waiting(poll) == 1 } }
        if how != "no code" { app.enterCode("123456") }
        if how == "expired code, poll out" {
            await until(within: 5) { FakeServer.asked.contains("/api/auth/app/code") }
            try? await Task.sleep(for: .milliseconds(100))
            #expect(app.signingIn)
            FakeServer.release(poll)
        }
        await until(within: 5) { app.signInWaiting == nil }
        #expect(app.signInError == L("That request expired. Send a new one.") && !app.signingIn)
        #expect(app.paired && TokenStore.read() == tokenA)
    }

    @MainActor @Test(arguments: [true, false]) func theChoiceGoesWhenTheEmailsAccountIsGone(_ mac: Bool) async {
        let app = await withItsMarkLost(ending: "choose")
        defer { leave(app) }
        await asksWhichToKeep(app)
        FakeServer.answer("/api/auth/app/merge", status: 401)
        app.keepSetup(mac: mac)
        await until(within: 5) { app.chooseSetup == nil && !app.signingIn }
        #expect(app.signInError == L("That request expired. Send a new one."))
        #expect(app.paired && TokenStore.read() == tokenA && app.added.count == 1)
        await asksForACode(app)
        #expect(FakeServer.senders("/api/auth/app/start") == [tokenA, tokenA])
    }

    @MainActor @Test(arguments: [nil, 403, 500]) func theChoiceCanBeLeft(_ status: Int?) async {
        let app = await withItsMarkLost(ending: "choose")
        defer { leave(app) }
        await asksWhichToKeep(app)
        if let status {
            FakeServer.answer("/api/auth/app/merge", status: status)
            app.keepSetup(mac: true)
            await until(within: 5) { app.signInError != nil && !app.signingIn }
        }
        #expect(app.chooseSetup != nil)
        app.cancelSignIn()
        await until(within: 5) { app.chooseSetup == nil }
        #expect(!app.signingIn && app.signInError == nil)
        #expect(app.paired && TokenStore.read() == tokenA && app.added.count == 1 && app.plan?.label == "CARD OF A")
        #expect(FakeServer.asked.contains("/api/me") == (status == 500))
        await until(within: 5) { FakeServer.senders("/api/auth/logout") == [tokenB] }
    }

    @MainActor private func whoseAnswerWasLost(_ mac: Bool = true) async -> AppModel {
        let app = await withItsMarkLost(ending: "choose")
        app.anonymous = true
        await asksWhichToKeep(app)
        FakeServer.answer("/api/auth/app/merge", status: 502)
        app.keepSetup(mac: mac)
        await until(within: 5) { app.signInError != nil && !app.signingIn }
        return app
    }

    @MainActor @Test(arguments: [true, false]) func cancellingAfterAnAnswerThatLandedSignsInToTheAccountThatIsLeft(_ mac: Bool) async {
        let app = await whoseAnswerWasLost(mac)
        defer { leave(app) }
        FakeServer.end(tokenA)
        app.cancelSignIn()
        await until(within: 5) { app.plan?.label == "CARD OF B" }
        #expect(app.paired && TokenStore.read() == tokenB && app.signedOutReason == nil && app.added.count == 1)
        #expect(app.chooseSetup == nil && !app.signingIn && !app.anonymous && app.signInError == nil)
        #expect(!FakeServer.asked.contains("/api/auth/logout"))
    }

    @MainActor @Test func theChoiceStaysUntilTheMacKnowsWhichAccountIsLeft() async {
        let app = await whoseAnswerWasLost()
        defer { leave(app) }
        FakeServer.answer("/api/me", status: 503)
        app.cancelSignIn()
        #expect(app.signingIn && app.signInError == nil)
        await until(within: 5) { !app.signingIn }
        #expect(app.chooseSetup != nil && app.signInError != nil && TokenStore.read() == tokenA)
        FakeServer.end(tokenA)
        app.cancelSignIn()
        await until(within: 5) { !app.signingIn }
        #expect(app.chooseSetup != nil && app.signInError != nil && TokenStore.read() == tokenA)
        #expect(!FakeServer.asked.contains("/api/auth/logout"))
        FakeServer.answer("/api/me", status: 200)
        app.cancelSignIn()
        await until(within: 5) { app.plan?.label == "CARD OF B" }
        #expect(TokenStore.read() == tokenB)
    }

    @MainActor @Test func aLaterRefusalDoesNotHideThatAnAnswerMayHaveLanded() async {
        let app = await whoseAnswerWasLost()
        defer { leave(app) }
        FakeServer.answer("/api/auth/app/merge", status: 403)
        app.keepSetup(mac: true)
        await until(within: 5) { !app.signingIn }
        FakeServer.end(tokenA)
        app.cancelSignIn()
        await until(within: 5) { TokenStore.read() == tokenB }
        #expect(app.paired && !FakeServer.asked.contains("/api/auth/logout"))
    }

    @MainActor @Test func theChoiceGoesWhenNeitherAccountIsLeft() async {
        let app = await whoseAnswerWasLost()
        defer { leave(app) }
        FakeServer.end(tokenA)
        FakeServer.end(tokenB)
        app.cancelSignIn()
        await until(within: 5) { app.chooseSetup == nil }
        await app.refresh(waiting: false)
        await until(within: 5) { !app.paired }
        #expect(TokenStore.read() == nil && app.signedOutReason != nil)
    }

    @MainActor @Test(arguments: ["added-email", "signed-in", "moved-setup", "choose", "created"])
    func aRightCodeStillBeingCheckedAsItsRequestIsCancelledKeepsTheSignInThatWorks(_ outcome: String) async {
        let app = await withItsMarkLost(ending: outcome)
        app.anonymous = true
        defer { leave(app) }
        await asksForACode(app)
        FakeServer.hold("/api/auth/app/code")
        app.enterCode("123456")
        await until(within: 5) { FakeServer.waiting("/api/auth/app/code") == 1 }
        app.cancelSignIn()
        #expect(app.signInWaiting == nil && !app.signingIn)
        let ended = outcome != "choose" && outcome != "created"
        if ended { FakeServer.end(tokenA) }
        await app.refresh(waiting: false)
        #expect(app.paired && TokenStore.read() == tokenA && app.signedOutReason == nil)
        FakeServer.release("/api/auth/app/code")
        if ended {
            await until(within: 5) { app.plan?.label == "CARD OF B" }
            #expect(!app.anonymous && app.added.count == 1 && !FakeServer.asked.contains("/api/auth/logout"))
        } else {
            await until(within: 5) { FakeServer.senders("/api/auth/logout") == [tokenB] }
        }
        #expect(app.paired && TokenStore.read() == (ended ? tokenB : tokenA) && app.chooseSetup == nil && app.signedOutReason == nil)
    }

    @MainActor @Test func aWrongCodeAnsweredAfterItsRequestIsCancelledHidesNothing() async {
        let app = await withItsMarkLost()
        defer { leave(app) }
        await asksForACode(app)
        replies("/api/auth/app/code", 400, #"{"status":"pending","error":"that code isn't right"}"#)
        FakeServer.hold("/api/auth/app/code")
        app.enterCode("123456")
        await until(within: 5) { FakeServer.waiting("/api/auth/app/code") == 1 }
        app.cancelSignIn()
        FakeServer.end(tokenA)
        await app.refresh(waiting: false)
        #expect(app.paired)
        FakeServer.release("/api/auth/app/code")
        try? await Task.sleep(for: .milliseconds(200))
        await app.refresh(waiting: false)
        #expect(!app.paired && app.signedOutReason != nil && app.signInError == nil)
    }

    @MainActor @Test func aRightCodeCancelledBeforeAnySignInLeavesTheMacSignedOut() async {
        let app = atTheStart()
        defer { leave(app) }
        await asksForACode(app)
        FakeServer.hold("/api/auth/app/code")
        app.enterCode("123456")
        await until(within: 5) { FakeServer.waiting("/api/auth/app/code") == 1 }
        app.cancelSignIn()
        FakeServer.release("/api/auth/app/code")
        await until(within: 5) { FakeServer.senders("/api/auth/logout") == [tokenB] }
        #expect(!app.paired && TokenStore.read() == nil)
    }

    @MainActor @Test func anAccountMadeAfterAPairingHasFinishedIsGivenBack() async {
        let app = atTheStart()
        defer { leave(app) }
        FakeServer.answer("/api/pair", to: "", with: #"{"token":"\#(tokenB)"}"#)
        FakeServer.hold("/api/auth/anon")
        app.pair("ABCDEF")
        app.startWithoutEmail()
        await until(within: 5) { app.paired && FakeServer.waiting("/api/auth/anon") == 1 }
        FakeServer.release("/api/auth/anon")
        await until(within: 5) { FakeServer.senders("/api/auth/logout") == [tokenA] }
        #expect(TokenStore.read() == tokenB && app.paired && !app.anonymous && !app.startingAnon)
    }

    @MainActor @Test(arguments: ["cancel", "cancel, still to choose", "sign out", "start again"])
    func theLinksSignInIsKeptOrGivenBackWhenItsRequestIsDropped(_ how: String) async {
        let app = how == "start again" ? atTheStart() : await withItsMarkLost()
        app.signInPollS = pollSoonS
        defer { leave(app) }
        let poll = "/api/auth/app/poll"
        let outcome = how == "cancel, still to choose" ? "choose" : "added-email"
        replies(poll, 200, #"{"status":"approved","token":"\#(tokenB)","email":"a@example.com","outcome":"\#(outcome)"}"#)
        FakeServer.hold(poll)
        await asksForACode(app)
        await until(within: 5) { FakeServer.waiting(poll) == 1 }
        switch how {
        case "sign out": app.unpair()
        case "start again": app.startWithoutEmail()
        default: app.cancelSignIn()
        }
        if how == "cancel" { FakeServer.end(tokenA) }
        if how == "start again" { await until(within: 5) { app.paired } }
        FakeServer.release(poll)
        if how == "cancel" {
            await until(within: 5) { app.plan?.label == "CARD OF B" }
            #expect(TokenStore.read() == tokenB && !FakeServer.asked.contains("/api/auth/logout"))
        } else {
            await until(within: 5) { FakeServer.senders("/api/auth/logout").contains(tokenB) }
            #expect(TokenStore.read() == (how == "sign out" ? nil : tokenA))
        }
    }

    @MainActor @Test(arguments: ["busy", "offline"]) func aSignInIsGivenBackOnceTheServerCanBeAskedAgain(_ why: String) async {
        let app = await withItsMarkLost(ending: "choose")
        app.giveBackAfterS = [0, 0.2, 0.2]
        defer {
            Quiet.after("1", scope: .signIn, now: .distantPast)
            leave(app)
        }
        await asksWhichToKeep(app)
        if why == "busy" {
            Quiet.after("1", scope: .signIn)
        } else {
            FakeServer.answer("/api/auth/logout", status: 503)
        }
        app.cancelSignIn()
        try? await Task.sleep(for: .milliseconds(100))
        #expect(FakeServer.senders("/api/auth/logout").count == (why == "busy" ? 0 : 1))
        FakeServer.answer("/api/auth/logout", status: 200)
        await until(within: 5) { FakeServer.senders("/api/auth/logout").last == tokenB }
        try? await Task.sleep(for: .milliseconds(500))
        #expect(FakeServer.senders("/api/auth/logout").count == (why == "busy" ? 1 : 2))
        #expect(app.paired && TokenStore.read() == tokenA)
    }

    @MainActor @Test(arguments: ["code", "pairing", "account"]) func aTokenThatCannotBeWrittenIsGivenBack(_ how: String) async throws {
        let app = atTheStart()
        FakeServer.answer("/api/pair", to: "", with: #"{"token":"\#(tokenB)"}"#)
        _ = TokenStore.write("x")
        _ = TokenStore.write(nil)
        defer {
            try? lockFolder(false)
            leave(app)
        }
        if how == "code" { await asksForACode(app) }
        try lockFolder(true)
        switch how {
        case "code": app.enterCode("123456")
        case "pairing": app.pair("ABCDEF")
        default: app.startWithoutEmail()
        }
        await until(within: 5) { app.signInError != nil || app.pairError != nil }
        #expect(!app.paired && TokenStore.read() == nil)
        await until(within: 5) { FakeServer.senders("/api/auth/logout") == [how == "account" ? tokenA : tokenB] }
    }

    private var notDeleted: String {
        L("Your account wasn't deleted, because this Mac had just signed in as %@. To delete it, open the account page.", "a@example.com")
    }
    private var deletes: [String] { FakeServer.senders("DELETE /api/me") }

    @MainActor private func deletesWithAReplyOut(_ app: AppModel, _ path: String, landed: Bool) async {
        await until(within: 5) { FakeServer.waiting(path) == 1 }
        if landed { FakeServer.end(tokenA) }
        app.deleteAnonymousAccount(askedIn: app.session)
        try? await Task.sleep(for: .milliseconds(100))
        #expect(app.deleting && app.paired && deletes.isEmpty)
        FakeServer.release(path)
    }

    @MainActor @Test(arguments: ["code", "link", "answer"]) func deletingAnAccountThatHasJustJoinedAnEmailSaysItWasNotDeleted(_ how: String)
        async
    {
        let app = await withItsMarkLost(ending: how == "answer" ? "choose" : "added-email")
        app.anonymous = true
        defer { leave(app) }
        let path = "/api/auth/app/" + ["code": "code", "link": "poll", "answer": "merge"][how]!
        if how == "answer" { await asksWhichToKeep(app) }
        if how == "link" {
            replies(path, 200, approved)
            app.signInPollS = pollSoonS
        }
        FakeServer.hold(path)
        if how != "answer" { await asksForACode(app) }
        if how == "code" { app.enterCode("123456") }
        if how == "answer" { app.keepSetup(mac: true) }
        await deletesWithAReplyOut(app, path, landed: true)
        await until(within: 5) { app.plan?.label == "CARD OF B" }
        #expect(app.paired && TokenStore.read() == tokenB && !app.deleting && !app.signingIn && app.chooseSetup == nil)
        #expect(app.deleteError == notDeleted && deletes.isEmpty && !FakeServer.asked.contains("/api/auth/logout"))
    }

    @MainActor @Test(arguments: ["wrong code", "still to choose", "refused answer"]) func deletingWaitsForAReplyThatLeavesTheAccount(
        _ how: String
    ) async {
        let app = await withItsMarkLost(ending: "choose")
        defer { leave(app) }
        let path = how == "refused answer" ? "/api/auth/app/merge" : "/api/auth/app/code"
        if how == "refused answer" { await asksWhichToKeep(app) } else { await asksForACode(app) }
        FakeServer.hold(path)
        if how == "refused answer" {
            FakeServer.answer(path, status: 403)
            app.keepSetup(mac: true)
        } else {
            if how == "wrong code" { replies(path, 400, #"{"status":"pending","error":"that code isn't right"}"#) }
            app.enterCode("123456")
        }
        await deletesWithAReplyOut(app, path, landed: false)
        await until(within: 5) { !app.paired }
        #expect(deletes == [tokenA] && TokenStore.read() == nil && app.signedOutReason == nil && app.deleteError == nil && !app.deleting)
        if how != "wrong code" { await until(within: 5) { FakeServer.senders("/api/auth/logout") == [tokenB] } }
        try? await Task.sleep(for: .milliseconds(100))
        #expect(app.chooseSetup == nil && !app.signingIn && app.added.isEmpty)
    }

    @MainActor @Test(arguments: [true, false]) func deletingAfterAnAnswerWhoseReplyWasLost(_ landed: Bool) async {
        let app = await whoseAnswerWasLost()
        defer { leave(app) }
        if landed { FakeServer.end(tokenA) }
        app.deleteAnonymousAccount(askedIn: app.session)
        #expect(app.signingIn)
        await until(within: 5) { !app.deleting }
        #expect(deletes == (landed ? [] : [tokenA]) && app.chooseSetup == nil && !app.signingIn && app.signedOutReason == nil)
        #expect(app.paired == landed && TokenStore.read() == (landed ? tokenB : nil) && app.deleteError == (landed ? notDeleted : nil))
        if !landed { await until(within: 5) { FakeServer.senders("/api/auth/logout") == [tokenB] } }
    }

    @MainActor @Test func aDeleteThatFailsSaysSoAndLeavesTheChoiceOpen() async {
        let app = await withItsMarkLost(ending: "choose")
        defer { leave(app) }
        await asksWhichToKeep(app)
        FakeServer.answer("/api/me", status: 500)
        app.deleteAnonymousAccount(askedIn: app.session)
        await until(within: 5) { !app.deleting }
        #expect(app.deleteError != nil && app.paired && TokenStore.read() == tokenA && app.chooseSetup != nil && !app.signingIn)
        #expect(!FakeServer.asked.contains("/api/auth/logout"))
    }

    @MainActor private func whoseDeleteWasLost(_ app: AppModel, landed: Bool = true) async {
        app.anonymous = true
        FakeServer.answer("/api/me", status: 502)
        app.deleteAnonymousAccount(askedIn: app.session)
        await until(within: 5) { !app.deleting }
        #expect(app.paired && app.deleteError != nil)
        FakeServer.answer("/api/me", status: 200)
        if landed { FakeServer.end(tokenA) }
    }

    @MainActor private func isResetAsAfterADelete(_ app: AppModel) -> Bool {
        !app.paired && TokenStore.read() == nil && app.plan == nil && app.day == nil && app.chooseSetup == nil && app.added.isEmpty
            && app.signedOutReason == nil && app.deleteError == nil && app.signInError == nil && !app.signingIn && !app.deleting
    }

    @MainActor @Test func noEmailIsAskedForWhileADeleteIsOnItsWay() async {
        let app = await withItsMarkLost()
        app.anonymous = true
        defer { leave(app) }
        FakeServer.hold("/api/me")
        app.deleteAnonymousAccount(askedIn: app.session)
        await until(within: 5) { FakeServer.waiting("/api/me") == 1 }
        app.signIn(email: "a@example.com")
        try? await Task.sleep(for: .milliseconds(100))
        #expect(!app.signingIn && app.signInWaiting == nil && !FakeServer.asked.contains("/api/auth/app/start"))
        FakeServer.release("/api/me")
        await until(within: 5) { !app.deleting }
        #expect(isResetAsAfterADelete(app))
    }

    @MainActor @Test(arguments: [true, false]) func deletingAgainWithTheQuestionOpenSignsInToNothing(_ landed: Bool) async {
        let app = await withItsMarkLost(ending: "choose")
        defer { leave(app) }
        await asksWhichToKeep(app)
        await whoseDeleteWasLost(app, landed: landed)
        #expect(app.chooseSetup != nil)
        app.deleteAnonymousAccount(askedIn: app.session)
        await until(within: 5) { !app.deleting }
        #expect(isResetAsAfterADelete(app), "no answer was ever pressed")
        await until(within: 5) { FakeServer.senders("/api/auth/logout") == [tokenB] }
    }

    @MainActor @Test(arguments: ["cancel", "delete"]) func anAnswerWhoseReplyIsLostAfterALostDeleteJoinedNothing(_ then: String) async {
        let app = await withItsMarkLost(ending: "choose")
        defer { leave(app) }
        await asksWhichToKeep(app)
        await whoseDeleteWasLost(app)
        FakeServer.answer("/api/auth/app/merge", status: 502)
        app.keepSetup(mac: true)
        await until(within: 5) { app.signInError != nil && !app.signingIn }
        if then == "cancel" { app.cancelSignIn() } else { app.deleteAnonymousAccount(askedIn: app.session) }
        await until(within: 5) { app.chooseSetup == nil && !app.signingIn && !app.deleting }
        #expect(TokenStore.read() == (then == "cancel" ? tokenA : nil))
        await until(within: 5) { FakeServer.senders("/api/auth/logout") == [tokenB] }
    }

    @MainActor @Test(arguments: ["delete", "refresh", "refresh, still to choose"]) func aDeleteWhoseReplyWasLostWorked(_ then: String) async
    {
        let app = await withItsMarkLost(ending: "choose")
        defer { leave(app) }
        if then.contains("choose") { await asksWhichToKeep(app) }
        await whoseDeleteWasLost(app)
        if then == "delete" { app.deleteAnonymousAccount(askedIn: app.session) } else { await app.refresh(waiting: false) }
        await until(within: 5) { !app.paired && !app.deleting }
        #expect(isResetAsAfterADelete(app))
    }

    @MainActor @Test(arguments: [true, false]) func anEmailAskedForAfterALostDelete(_ landed: Bool) async {
        let app = await withItsMarkLost(ending: landed ? "created" : "added-email")
        defer { leave(app) }
        await whoseDeleteWasLost(app, landed: landed)
        await asksForACode(app)
        #expect(app.paired != landed && FakeServer.senders("/api/auth/app/start") == [landed ? "" : tokenA])
        #expect(app.signedOutReason == nil && app.signInError == nil)
        FakeServer.end(tokenA)
        app.enterCode("123456")
        await until(within: 5) { app.plan?.label == "CARD OF B" }
        #expect(app.needsSetup == landed && TokenStore.read() == tokenB)
    }

    @MainActor @Test func aDeleteRefusedBecauseTheAccountIsGoneSaysWhatARefreshWould() async {
        let app = await withItsMarkLost()
        app.anonymous = true
        defer { leave(app) }
        FakeServer.end(tokenA)
        app.deleteAnonymousAccount(askedIn: app.session)
        await until(within: 5) { !app.paired }
        #expect(TokenStore.read() == nil && !app.deleting && app.deleteError == nil)
        #expect(app.signedOutReason == L("This Mac's setup was removed after a long time unused. Start again or sign in."))
    }

    private var logouts: [String] { FakeServer.senders("/api/auth/logout") }

    @MainActor @Test(arguments: [true, false]) func aQuestionLeftOpenAtQuittingEndsItsSignInAtTheNextLaunch(_ online: Bool) async {
        let app = await withItsMarkLost(ending: "choose")
        defer { leave(app) }
        await asksWhichToKeep(app)
        app.stop()
        #expect(TokenStore.inQuestion == tokenB)
        if !online {
            FakeServer.answer("/api/auth/logout", status: 503)
            let offline = AppModel(snapshot: true)
            offline.giveBackAfterS = [0]
            offline.endLeftQuestion()
            await until(within: 5) { logouts == [tokenB] }
            try? await Task.sleep(for: .milliseconds(100))
            #expect(TokenStore.inQuestion == tokenB)
            FakeServer.answer("/api/auth/logout", status: 200)
        }
        let again = AppModel(snapshot: true)
        again.endLeftQuestion()
        await until(within: 5) { TokenStore.inQuestion == nil }
        #expect(logouts == (online ? [tokenB] : [tokenB, tokenB]) && TokenStore.read() == tokenA)
        again.endLeftQuestion()
        try? await Task.sleep(for: .milliseconds(100))
        #expect(logouts.count == (online ? 1 : 2))
    }

    @MainActor @Test(arguments: ["open", "answer out", "answer lost"]) func theQuestionIsSettledBeforeTerminusRestartsItself(_ how: String)
        async
    {
        let app = await withItsMarkLost(ending: "choose")
        defer { leave(app) }
        await asksWhichToKeep(app)
        let merge = "/api/auth/app/merge"
        if how == "answer out" { FakeServer.hold(merge) }
        if how == "answer lost" { FakeServer.answer(merge, status: 502) }
        if how != "open" { app.keepSetup(mac: true) }
        if how == "answer lost" { await until(within: 5) { !app.signingIn } }
        if how != "open" { FakeServer.end(tokenA) }
        var atRestart: (ended: [String], kept: String?)?
        app.setLang("auto") { atRestart = (logouts, TokenStore.read()) }
        if how == "answer out" {
            await until(within: 5) { FakeServer.waiting(merge) == 1 }
            try? await Task.sleep(for: .milliseconds(200))
            #expect(atRestart == nil)
            FakeServer.release(merge)
        }
        await until(within: 5) { atRestart != nil }
        #expect(atRestart?.ended == (how == "open" ? [tokenB] : []) && atRestart?.kept == (how == "open" ? tokenA : tokenB))
        #expect(app.chooseSetup == nil && TokenStore.inQuestion == nil)
    }

    @MainActor private func whoseAnswerWasLostAfterALateFailure(of late: String) async -> AppModel {
        let app = await withItsMarkLost(ending: "choose")
        app.anonymous = true
        app.signInPollS = pollSoonS
        let (code, poll) = ("/api/auth/app/code", "/api/auth/app/poll")
        let choose = #"{"status":"approved","token":"\#(tokenB)","email":"a@example.com","outcome":"choose"}"#
        replies(poll, 200, late == "poll" ? #"{"status":"pending"}"# : choose)
        FakeServer.hold(poll, code)
        await asksForACode(app)
        await until(within: 8) { FakeServer.waiting(poll) == 1 }
        app.enterCode("123456")
        await until(within: 5) { FakeServer.waiting(code) == 1 }
        FakeServer.release(late == "poll" ? code : poll)
        await until(within: 5) { app.chooseSetup != nil }
        FakeServer.answer(late == "poll" ? poll : code, status: 502)
        FakeServer.release(late == "poll" ? poll : code)
        try? await Task.sleep(for: .milliseconds(150))
        FakeServer.answer("/api/auth/app/merge", status: 502)
        app.keepSetup(mac: true)
        await until(within: 5) { app.signInError != nil && !app.signingIn }
        FakeServer.end(tokenA)
        return app
    }

    @MainActor @Test(arguments: [("poll", "cancel"), ("poll", "restart"), ("poll", "quit"), ("poll", "delete"), ("code", "cancel")])
    func aLostAnswerIsRememberedWhateverFailedLate(_ late: String, _ then: String) async {
        let app = await whoseAnswerWasLostAfterALateFailure(of: late)
        defer { leave(app) }
        #expect(TokenStore.inQuestion == nil, "it may be the only sign-in left")
        switch then {
        case "cancel": app.cancelSignIn()
        case "restart": app.setLang("auto") {}
        case "delete": app.deleteAnonymousAccount(askedIn: app.session)
        default:
            app.stop()
            AppModel(snapshot: true).endLeftQuestion()
            try? await Task.sleep(for: .milliseconds(200))
        }
        if then != "quit" { await until(within: 5) { TokenStore.read() == tokenB } }
        #expect(app.paired && logouts.isEmpty && app.signedOutReason == nil)
        #expect(app.deleteError == (then == "delete" ? notDeleted : nil))
    }

    @MainActor @Test func aSecondCopyLeavesAloneTheSignInTheFirstNowUses() async {
        let app = await withItsMarkLost(ending: "choose")
        defer { leave(app) }
        await asksWhichToKeep(app)
        FakeServer.answer("/api/auth/logout", status: 503)
        let second = AppModel(snapshot: true)
        second.giveBackAfterS = [0, 0.8, 0.1]
        second.endLeftQuestion()
        await until(within: 5) { logouts == [tokenB] }
        FakeServer.answer("/api/auth/logout", status: 200)
        app.keepSetup(mac: true)
        await until(within: 5) { TokenStore.read() == tokenB }
        try? await Task.sleep(for: .milliseconds(1_200))
        #expect(logouts == [tokenB] && app.paired, "only the try from before the answer")
    }

    @MainActor @Test func aQuestionTokenThatIsTheMacsOwnIsRemovedAndNotEnded() async {
        let app = await withItsMarkLost()
        defer { leave(app) }
        TokenStore.inQuestion = tokenA
        let again = AppModel(snapshot: true)
        again.giveBackAfterS = [0]
        again.endLeftQuestion()
        await until(within: 5) { TokenStore.inQuestion == nil }
        try? await Task.sleep(for: .milliseconds(100))
        #expect(logouts.isEmpty && TokenStore.read() == tokenA)
    }

    @MainActor @Test func signingOutWithALockedFileStillEndsTheSignIn() async throws {
        let app = await withItsMarkLost()
        defer {
            try? setFile(readable: true, locked: false)
            leave(app)
        }
        try setFile(readable: true, locked: true)
        app.unpair(askedIn: app.session)
        await until(within: 5) { logouts == [tokenA] }
        #expect(!app.paired && TokenStore.read() == tokenA)
    }

    @MainActor @Test(arguments: ["code", "delete"]) func aLostReplyIsForgottenOnceTheAccountAnswersAgain(_ lost: String) async {
        let app = await withItsMarkLost()
        defer { leave(app) }
        if lost == "delete" {
            await whoseDeleteWasLost(app, landed: false)
        } else {
            app.anonymous = true
            await asksForACode(app)
            FakeServer.answer("/api/auth/app/code", status: 502)
            app.enterCode("123456")
            await until(within: 5) { app.signInError != nil && !app.signingIn }
            app.cancelSignIn()
        }
        await app.refresh(waiting: false)
        #expect(app.paired && app.error == nil)
        FakeServer.end(tokenA)
        await app.refresh(waiting: false)
        await until(within: 5) { !app.paired }
        #expect(app.signedOutReason == L("This Mac's setup was removed after a long time unused. Start again or sign in."))
    }

    @MainActor @Test func aRefreshSentBeforeADeleteDoesNotShowItFailed() async {
        let app = await withItsMarkLost()
        defer { leave(app) }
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
        #expect(isResetAsAfterADelete(app))
    }

    @MainActor @Test func aRefreshWhileTheCodesBoxIsOpenForgetsNothing() async {
        let app = await withItsMarkLost()
        defer { leave(app) }
        app.anonymous = true
        await asksForACode(app)
        FakeServer.answer("/api/auth/app/code", status: 502)
        app.enterCode("123456")
        await until(within: 5) { app.signInError != nil && !app.signingIn }
        await app.refresh(waiting: false)
        FakeServer.end(tokenA)
        app.cancelSignIn()
        await app.refresh(waiting: false)
        await until(within: 5) { !app.paired }
        #expect(app.signedOutReason == underTheEmail)
    }

    @MainActor @Test(arguments: ["cancel", "keep", "sign out", "answer lost", "answer refused"])
    func onlyAnOpenQuestionsSignInIsKeptForTheNextLaunch(_ how: String) async {
        let app = await withItsMarkLost(ending: "choose")
        defer { leave(app) }
        await asksWhichToKeep(app)
        switch how {
        case "cancel": app.cancelSignIn()
        case "sign out": app.unpair()
        default:
            FakeServer.answer("/api/auth/app/merge", status: how == "answer lost" ? 502 : how == "answer refused" ? 403 : 200)
            app.keepSetup(mac: true)
            await until(within: 5) { !app.signingIn }
        }
        #expect(TokenStore.inQuestion == (how == "answer refused" ? tokenB : nil), "a lost answer may have left only this one")
    }

    private var underTheEmail: String {
        L("Your setup is now under %@, so sign in with that email again to carry on.", "a@example.com")
    }

    @MainActor private func whoseRightCodeWasLost(byLink: Bool = false, pollingEvery pollS: TimeInterval? = nil) async -> AppModel {
        let app = await withItsMarkLost()
        app.anonymous = true
        if let pollS { app.signInPollS = pollS }
        let (code, poll) = ("/api/auth/app/code", "/api/auth/app/poll")
        replies(poll, 200, #"{"status":"pending"}"#)
        FakeServer.hold(poll)
        await asksForACode(app)
        if byLink { await until(within: 5) { FakeServer.waiting(poll) == 1 } }
        FakeServer.answer(byLink ? poll : code, status: 502)
        if byLink { FakeServer.release(poll) } else { app.enterCode("123456") }
        await until(within: 5) { byLink ? FakeServer.waiting(poll) == 0 : app.signInError != nil && !app.signingIn }
        try? await Task.sleep(for: .milliseconds(100))
        FakeServer.end(tokenA)
        FakeServer.answer(code, status: 200)
        replies(poll, 200, expired)
        FakeServer.release(poll)
        return app
    }

    @MainActor @Test(arguments: [true, false]) func aRightCodeWhoseReplyWasLostSaysWhereTheSetupIs(_ byLink: Bool) async {
        let app = await whoseRightCodeWasLost(byLink: byLink, pollingEvery: pollSoonS)
        defer { leave(app) }
        await until(within: 8) { app.signInWaiting == nil }
        #expect(!app.paired && TokenStore.read() == nil && app.signedOutReason == underTheEmail)
        #expect(app.signInError == nil && !app.signingIn)
    }

    @MainActor @Test(arguments: ["cancel, refresh", "delete", "same email", "another email"])
    func afterARightCodeWhoseReplyWasLost(_ then: String) async {
        let app = await whoseRightCodeWasLost()
        defer { leave(app) }
        switch then {
        case "delete": app.deleteAnonymousAccount(askedIn: app.session)
        case "same email": app.signIn(email: "A@example.com")
        case "another email": app.signIn(email: "b@example.com")
        default:
            app.cancelSignIn()
            await app.refresh(waiting: false)
        }
        await until(within: 5) { !app.paired }
        if then == "same email" {
            await until(within: 5) { app.signInWaiting != nil }
            #expect(app.signedOutReason == underTheEmail && FakeServer.senders("/api/auth/app/start") == [tokenA, ""])
        } else {
            let notDeleted = L(
                "Your account couldn't be deleted, because it is now under %@. Sign in with that email, then delete it on the account page.",
                "a@example.com")
            #expect(app.signedOutReason == (then == "delete" ? notDeleted : underTheEmail))
            #expect(deletes.isEmpty && FakeServer.senders("/api/auth/app/start") == [tokenA] && !app.signingIn)
        }
    }

    @MainActor @Test func aLostReplyToACodeThatNeverLandedChangesNothing() async {
        let app = await withItsMarkLost()
        app.anonymous = true
        app.signInPollS = pollSoonS
        defer { leave(app) }
        let poll = "/api/auth/app/poll"
        replies(poll, 200, expired)
        FakeServer.answer("/api/auth/app/code", status: 502)
        await asksForACode(app)
        app.enterCode("123456")
        await until(within: 8) { app.signInWaiting == nil }
        #expect(app.signInError == L("That request expired. Send a new one.") && !app.signingIn)
        #expect(app.paired && TokenStore.read() == tokenA && app.signedOutReason == nil)
        app.deleteAnonymousAccount(askedIn: app.session)
        await until(within: 5) { !app.deleting }
        #expect(isResetAsAfterADelete(app) && deletes == [tokenA])
    }

    private func lockFolder(_ locked: Bool) throws {
        try FileManager.default.setAttributes([.immutable: locked], ofItemAtPath: dir.path)
    }

    private func setFile(readable: Bool, locked: Bool) throws {
        let (fm, file) = (FileManager.default, TokenStore.fileURL.path)
        try fm.setAttributes([.immutable: false], ofItemAtPath: file)
        try fm.setAttributes([.posixPermissions: readable ? 0o600 : 0o000], ofItemAtPath: file)
        try fm.setAttributes([.immutable: locked], ofItemAtPath: file)
    }

    private var inTheWay: String {
        L(
            "Couldn't save the sign-in on this Mac, because an old file is in the way. In Finder, delete %@, then try again.",
            (TokenStore.fileURL.path as NSString).abbreviatingWithTildeInPath)
    }

    @MainActor @Test func aSignInFileThatCannotBeReplacedIsSaidWhereItWasPressed() async throws {
        let app = await withItsMarkLost()
        defer {
            try? setFile(readable: true, locked: false)
            leave(app)
        }
        try setFile(readable: false, locked: true)
        app.signIn(email: "a@example.com")
        #expect(app.signInError == inTheWay && !app.signingIn && app.signInWaiting == nil)
        app.deleteAnonymousAccount(askedIn: app.session)
        #expect(app.deleteError == inTheWay && !app.deleting)
        #expect(!FakeServer.asked.contains("/api/auth/app/start") && !FakeServer.asked.contains("/api/me"))
        try setFile(readable: true, locked: false)
        await asksForACode(app)
        #expect(app.paired && app.signInError == nil && FakeServer.senders("/api/auth/app/start") == [tokenA])
    }

    @MainActor @Test func aSignInFileThatCannotBeReadIsWrittenAgainWhileTerminusRuns() async throws {
        let app = await withItsMarkLost()
        defer { leave(app) }
        try setFile(readable: false, locked: false)
        await asksForACode(app)
        #expect(TokenStore.read() == tokenA && FakeServer.senders("/api/auth/app/start") == [tokenA])
        #expect(app.paired && app.signInError == nil && app.plan?.label == "CARD OF A")
        #expect(Kept.read(.next, as: NextAnswer.self, for: tokenA) != nil)
    }

    @MainActor @Test(arguments: [true, false]) func signingOutWithAFileThatCannotBeReadEndsTheSignIn(_ locked: Bool) async throws {
        let app = await withItsMarkLost()
        defer {
            try? setFile(readable: true, locked: false)
            leave(app)
        }
        try setFile(readable: false, locked: locked)
        app.unpair(askedIn: app.session)
        await until(within: 5) { FakeServer.senders("/api/auth/logout") == [tokenA] }
        #expect(!app.paired && TokenStore.exists == locked)
    }

    @MainActor @Test(arguments: ["code", "pairing", "account"]) func signingInOverAFileThatCannotBeReadAtLaunch(_ how: String) async throws
    {
        for locked in [true, false] {
            let app = atTheStart()
            FakeServer.answer("/api/pair", to: "", with: #"{"token":"\#(tokenB)"}"#)
            #expect(TokenStore.write("an-older-sign-in"))
            try setFile(readable: false, locked: locked)
            switch how {
            case "code":
                await asksForACode(app)
                app.enterCode("123456")
            case "pairing": app.pair("ABCDEF")
            default: app.startWithoutEmail()
            }
            await until(within: 5) { app.plan != nil || app.signInError != nil || app.pairError != nil }
            #expect(app.paired == !locked && (app.signInError ?? app.pairError) == (locked ? inTheWay : nil))
            #expect(TokenStore.read() == (locked ? nil : how == "account" ? tokenA : tokenB))
            try setFile(readable: true, locked: false)
            leave(app)
        }
    }

    @MainActor @Test func aNewSignInThatCannotBeKeptSaysSoAndCanBeMadeAgain() async throws {
        let app = await withItsMarkLost()
        app.anonymous = true
        defer {
            try? lockFolder(false)
            leave(app)
        }
        await asksForACode(app)
        try lockFolder(true)
        app.enterCode("123456")
        await until(within: 5) { app.signInError != nil }
        #expect(app.signInError == L(notSaved))
        #expect(app.paired && app.plan?.label == "CARD OF A")
        FakeServer.answer("/api/me/next", status: 401)
        await app.refresh(waiting: false)
        #expect(!app.paired && app.plan == nil && app.day == nil && app.added.isEmpty)
        #expect(app.signedOutReason == L(notSaved) && app.signInError == nil)
        try lockFolder(false)
        FakeServer.answer("/api/me/next", status: 200)
        await asksForACode(app)
        #expect(FakeServer.senders("/api/auth/app/start") == [tokenA, ""])
        app.enterCode("123456")
        await until(within: 5) { app.plan?.label == "CARD OF B" }
        #expect(app.paired && TokenStore.read() == tokenB && app.signedOutReason == nil)
    }
}
