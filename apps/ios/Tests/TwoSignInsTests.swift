import XCTest

@testable import Terminus

private let start = "POST /api/auth/app/start"
private let poll = "POST /api/auth/app/poll"
private let code = "POST /api/auth/app/code"
private let merge = "POST /api/auth/app/merge"
private let anon = "POST /api/auth/anon"
private let pairing = "POST /api/pair"
private let logout = "POST /api/auth/logout"
private let (first, second, third) = ("first-token", "second-token", "third-token")

@MainActor final class TwoSignInsTests: XCTestCase {
    private let app = AppModel.shared
    private let welcome = WelcomeModel.shared
    private let real = Locator.shared
    private var done = false

    override func setUp() async throws {
        app.clearLocal()
        welcome.pendingPair = nil
        welcome.pairError = nil
        done = false
        await CampusStore.shared.readKept()
        var all = FakeServer.account.merging(FakeServer.newAccount(first)) { $1 }
        all[pairing] = .init(body: #"{"token":"\#(second)"}"#)
        all[start] = .init(status: 201, body: #"{"request":"r","poll":"p","match":12}"#)
        all[poll] = .init(body: #"{"status":"pending"}"#)
        all[code] = approved("signed-in")
        FakeServer.start(all)
        Locator.shared = Locator(manager: FakeManager())
    }

    override func tearDown() async throws {
        for line in [start, poll, code, merge, anon, pairing, FakeServer.me] { FakeServer.release(line) }
        welcome.pendingPair = nil
        welcome.pairError = nil
        Locator.shared = real
        await FakeServer.signOut()
    }

    private var emailFirst: String {
        onIPad
            ? L("This iPad signed in with your email instead of pairing, so to pair it, sign out and use a new link or code.")
            : L("This phone signed in with your email instead of pairing, so to pair it, sign out and use a new link or code.")
    }

    private var pairedFirst: String {
        onIPad
            ? L("This iPad was paired instead of signing in with your email, so to use that email, sign out and sign in again.")
            : L("This phone was paired instead of signing in with your email, so to use that email, sign out and sign in again.")
    }

    private func approved(_ outcome: String) -> FakeServer.Reply {
        .init(body: #"{"status":"approved","token":"\#(third)","email":"mine@u.nus.edu","outcome":"\#(outcome)"}"#)
    }

    private func waiting(adding: Bool = false) async -> SignInModel {
        let model = SignInModel(adding: adding)
        model.send("mine@u.nus.edu") { self.done = true }
        await FakeServer.until("waiting for the code") { if case .waiting = model.step { !model.busy } else { false } }
        return model
    }

    func testAnonymousLimitDoesNotBlockSignInOrPairing() async {
        defer { Shared.defaults.removeObject(forKey: "quiet.anon") }
        FakeServer.reply(anon, .init(status: 429, headers: ["retry-after": "60"]))
        welcome.start()
        let setup = app.starting!
        await FakeServer.until("limited") { setup.accountFailure != nil }
        setup.back()
        XCTAssertGreaterThan(Quiet.until(.anon), Date())
        XCTAssertLessThan(Quiet.until(Quiet.scope("/api/pair")), Date())
        let model = await waiting()
        XCTAssertNil(FakeServer.asked(start).first?.token)
        XCTAssertEqual(FakeServer.asked(anon).count, 1)
        model.cancel()
        XCTAssertTrue(app.setupPaused)
    }

    func testSignInWaitsForCreationAndSavedAnswersAndContinuesSetup() async {
        let save = "PUT /api/me/profile"
        FakeServer.hold(anon)
        FakeServer.hold(save)
        defer { FakeServer.release(save) }
        welcome.start()
        let setup = app.starting!
        setup.setHomeStops(["PGP"])
        setup.back()
        let model = SignInModel()
        model.send("mine@u.nus.edu") {}
        await FakeServer.until("creating") { FakeServer.waiting(anon) == 1 }
        XCTAssertTrue(FakeServer.asked(start).isEmpty)
        FakeServer.release(anon)
        await FakeServer.until("saving") { FakeServer.waiting(save) == 1 }
        XCTAssertTrue(FakeServer.asked(start).isEmpty)
        FakeServer.reply(save, .init(status: 400))
        FakeServer.release(save)
        await FakeServer.until("save failed") { !model.busy }
        XCTAssertTrue(FakeServer.asked(start).isEmpty)
        XCTAssertEqual(setup.homeStops, ["PGP"])
        FakeServer.reply(save, .init(body: #"{"home":{"stops":["PGP"]}}"#))
        let retry = await waiting()
        XCTAssertEqual(FakeServer.asked(start).map(\.token), [first])
        FakeServer.reply(code, approved("moved-setup"))
        retry.enter("234567") { self.done = true }
        await FakeServer.until("signed in") { done }
        XCTAssertTrue(app.needsSetup)
        XCTAssertFalse(app.setupPaused)
        XCTAssertFalse(app.anonymous)
    }

    func testSignInFirstFetchesAProfileThatDidNotComeWithTheAccount() async {
        let save = "PUT /api/me/profile"
        FakeServer.reply(anon, .init(status: 201, body: #"{"token":"\#(first)"}"#))
        FakeServer.reply(FakeServer.profile, .init(status: 500))
        welcome.start()
        let setup = app.starting!
        setup.setHomeStops(["PGP"])
        await FakeServer.until("no profile") { setup.accountFailure != nil }
        setup.back()
        FakeServer.reply(FakeServer.profile, .init(body: "{}"))
        FakeServer.reply(save, .init(body: #"{"home":{"stops":["PGP"]}}"#))
        let model = SignInModel()
        model.send("mine@u.nus.edu") {}
        await FakeServer.until("answered") { !model.busy }
        XCTAssertEqual(FakeServer.asked(save).count, 1)
        XCTAssertEqual(FakeServer.asked(start).map(\.token), [first])
        XCTAssertEqual(FakeServer.asked(anon).count, 1)
        model.cancel()
    }

    func testASignInLeftForSetupDoesNotReplaceItsAnswers() async {
        defer { Shared.defaults.removeObject(forKey: "quiet.anon") }
        FakeServer.reply(anon, .init(status: 429, headers: ["retry-after": "60"]))
        welcome.start()
        let setup = app.starting!
        await FakeServer.until("limited") { setup.accountFailure != nil }
        setup.back()
        let model = await waiting()
        FakeServer.hold(code)
        FakeServer.reply(code, approved("created"))
        model.enter("234567") { self.done = true }
        await FakeServer.until("the code is out") { FakeServer.waiting(code) == 1 }
        model.cancel()
        welcome.start()
        setup.setHomeStops(["PGP"])
        FakeServer.release(code)
        await FakeServer.until("ended") { !FakeServer.asked(with: third).isEmpty }
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(with: third), ["POST /api/auth/logout"])
        XCTAssertTrue(app.starting === setup)
        XCTAssertEqual(setup.homeStops, ["PGP"])
        XCTAssertFalse(done)
    }

    private func adding() async -> SignInModel {
        app.signedIn(token: first, anonymous: true)
        await FakeServer.quiet()
        return await waiting(adding: true)
    }

    private func choosing() async -> SignInModel {
        let model = await adding()
        FakeServer.reply(code, approved("choose"))
        model.enter("234567") { self.done = true }
        await FakeServer.until("which setup") { if case .choose = model.step { !model.busy } else { false } }
        return model
    }

    func testTheFormGoesOnToEachStepAndBackForADifferentEmail() async {
        let model = await choosing()
        XCTAssertTrue(model.forward)
        let other = await waiting()
        XCTAssertTrue(other.forward)
        other.differentEmail()
        XCTAssertFalse(other.forward)
    }

    private func signedOut(_ token: String) async {
        await FakeServer.until("\(token) is given up") { FakeServer.asked(logout).map(\.token) == [token] }
    }

    func testAnEmailSignInThatFinishesFirstIsKeptAndThePairingSaysSo() async {
        for needsSetup in [false, true] {
            FakeServer.forget()
            let onboarding = needsSetup ? #""full""# : "null"
            FakeServer.reply(FakeServer.me, .init(body: #"{"email":"mine@u.nus.edu","anonymous":false,"onboarding":\#(onboarding)}"#))
            FakeServer.hold(FakeServer.me)
            welcome.pair("ABC234")
            await FakeServer.until("paired, asking whose it is") { FakeServer.waiting(FakeServer.me) == 1 }
            app.signedIn(token: third, anonymous: false, email: "mine@u.nus.edu", needsSetup: needsSetup)
            FakeServer.release(FakeServer.me)
            await FakeServer.until("done") { !welcome.pairing }
            XCTAssertEqual(TokenStore.read(), third)
            XCTAssertEqual(app.email, "mine@u.nus.edu")
            XCTAssertEqual(needsSetup ? welcome.pairError : app.note, emailFirst)
            await signedOut(second)
            app.clearLocal()
            await FakeServer.quiet()
        }
    }

    func testThePairedTokenIsNotEvenAskedAboutOnceTheEmailIsIn() async {
        FakeServer.hold(pairing)
        welcome.pair("ABC234")
        await FakeServer.until("pairing") { FakeServer.waiting(pairing) == 1 }
        app.signedIn(token: third, anonymous: false, email: "mine@u.nus.edu")
        FakeServer.release(pairing)
        await signedOut(second)
        XCTAssertEqual(TokenStore.read(), third)
        XCTAssertEqual(FakeServer.asked(with: second), [logout])
    }

    func testAPairingThatFinishesFirstIsKeptAndTheSignInSaysSo() async {
        let model = await waiting()
        FakeServer.hold(FakeServer.me)
        model.enter("234567") { self.done = true }
        await FakeServer.until("signing in") { FakeServer.waiting(FakeServer.me) == 1 }
        welcome.pair("ABC234")
        await FakeServer.until("pairing") { FakeServer.waiting(FakeServer.me) == 2 }
        FakeServer.release(FakeServer.me, nth: 1)
        await FakeServer.until("paired") { !welcome.pairing }
        XCTAssertEqual(TokenStore.read(), second)
        model.cancel()
        FakeServer.release(FakeServer.me)
        await FakeServer.quiet()
        XCTAssertEqual(TokenStore.read(), second)
        XCTAssertFalse(done)
        XCTAssertEqual(app.note, pairedFirst)
        await signedOut(third)
    }

    func testTheyStayLongEnoughToRead() async {
        let (clock, real) = (HeldClock(), app.noteClock)
        app.noteClock = clock
        defer { app.noteClock = real }
        app.signedIn(token: third, anonymous: false, email: "mine@u.nus.edu")
        app.tell(emailFirst, for: AppModel.longNoteS)
        await FakeServer.until("its time begins") { clock.waiting == 1 }
        clock.pass(.seconds(5))
        await FakeServer.quiet()
        XCTAssertEqual(app.note, emailFirst, "still there after a note's usual four seconds")
        clock.pass(.seconds(AppModel.longNoteS - 5))
        await FakeServer.until("it goes") { app.note == nil }
    }

    func testAPairingLeftForSetupSaysThatSetupHasBegun() async {
        FakeServer.hold(pairing)
        welcome.pair("ABC234")
        await FakeServer.until("pairing") { FakeServer.waiting(pairing) == 1 }
        welcome.start()
        await FakeServer.until("setup's account") { TokenStore.read() == first }
        FakeServer.release(pairing)
        await signedOut(second)
        XCTAssertEqual(TokenStore.read(), first)
        XCTAssertEqual(welcome.pairError, WelcomeModel.cannotPair)
    }

    func testAnEmailDroppedByASignOutDoesNotSayThePhoneWasPaired() async {
        let model = await choosing()
        FakeServer.hold(merge)
        model.choose(keepPhone: true) { self.done = true }
        await FakeServer.until("sent") { FakeServer.waiting(merge) == 1 }
        app.signOut()
        app.signedIn(token: second, anonymous: false, email: "other@u.nus.edu")
        FakeServer.release(merge)
        await FakeServer.until("its token is given up") { FakeServer.asked(logout).map(\.token).contains(third) }
        XCTAssertEqual(TokenStore.read(), second)
        XCTAssertNil(app.note)
    }

    func testASignInLeftForSetupDoesNotTakeTheSetupsPlace() async {
        let model = await waiting()
        FakeServer.hold(FakeServer.me)
        model.enter("234567") { self.done = true }
        await FakeServer.until("signing in") { FakeServer.waiting(FakeServer.me) == 1 }
        model.cancel()
        welcome.start()
        await FakeServer.until("setup's account") { TokenStore.read() == first }
        FakeServer.release(FakeServer.me)
        await signedOut(third)
        XCTAssertEqual(TokenStore.read(), first)
        XCTAssertTrue(app.inSetup)
        XCTAssertNil(welcome.pairError)
    }

    private var expired: String { L("That request expired. Send a new one.") }
    private let expiredReplies: [FakeServer.Reply] = [
        .init(status: 400, body: #"{"status":"expired","error":"that request expired; start again"}"#),
        .init(body: #"{"status":"expired"}"#),
    ]

    private func bothAsked(_ model: SignInModel) async {
        for line in [code, poll] { FakeServer.hold(line) }
        model.resume { self.done = true }
        model.enter("234567") { self.done = true }
        await FakeServer.until("both are out") { FakeServer.waiting(code) == 1 && FakeServer.waiting(poll) == 1 }
    }

    private func startAgain() async {
        app.clearLocal()
        done = false
        await FakeServer.quiet()
    }

    func testAPollBringsTheSignInAfterTheCodeIsToldItExpired() async {
        for late in expiredReplies {
            let model = await waiting()
            FakeServer.reply(code, late)
            FakeServer.reply(poll, approved("signed-in"))
            await bothAsked(model)
            FakeServer.release(code)
            await FakeServer.whileHeld()
            XCTAssertNil(model.message, late.body)
            XCTAssertTrue(model.busy, late.body)
            XCTAssertNotEqual(model.step, .email, late.body)
            FakeServer.release(poll)
            await FakeServer.until("signed in") { self.done }
            XCTAssertEqual(TokenStore.read(), third, late.body)
            XCTAssertNil(model.message, late.body)
            await startAgain()
        }
    }

    func testACodeToldItExpiredLeavesTheChoiceThePollBrought() async {
        for late in expiredReplies {
            let model = await adding()
            FakeServer.reply(code, late)
            FakeServer.reply(poll, approved("choose"))
            await bothAsked(model)
            FakeServer.release(poll)
            await FakeServer.until("which setup") { if case .choose = model.step { true } else { false } }
            FakeServer.release(code)
            await FakeServer.quiet()
            XCTAssertEqual(model.step, .choose(email: "mine@u.nus.edu"), late.body)
            XCTAssertNil(model.message, late.body)
            model.choose(keepPhone: true) { self.done = true }
            await FakeServer.until("signed in") { self.done }
            XCTAssertEqual(TokenStore.read(), third, late.body)
            await startAgain()
        }
    }

    func testACodeToldItExpiredLeavesTheSignInThePollIsFinishing() async {
        let model = await waiting()
        FakeServer.reply(code, expiredReplies[0])
        FakeServer.reply(poll, approved("signed-in"))
        FakeServer.reply(FakeServer.me, .init(body: #"{"email":"mine@u.nus.edu","anonymous":false,"onboarding":"full"}"#))
        FakeServer.hold(FakeServer.me)
        await bothAsked(model)
        FakeServer.release(poll)
        await FakeServer.until("finishing") { FakeServer.waiting(FakeServer.me) == 1 }
        FakeServer.release(code)
        await FakeServer.whileHeld()
        XCTAssertNotEqual(model.step, .email)
        XCTAssertNil(model.message)
        FakeServer.release(FakeServer.me)
        await FakeServer.until("signed in") { self.done }
        XCTAssertEqual(TokenStore.read(), third)
        XCTAssertTrue(app.inSetup, "the account's setup is still to do")
    }

    func testACodeBringsTheSignInAfterThePollIsToldItExpired() async {
        let model = await waiting()
        FakeServer.reply(poll, expiredReplies[1])
        await bothAsked(model)
        FakeServer.release(poll)
        await FakeServer.whileHeld()
        XCTAssertNil(model.message)
        XCTAssertTrue(model.busy)
        FakeServer.release(code)
        await FakeServer.until("signed in") { self.done }
        XCTAssertEqual(TokenStore.read(), third)
    }

    func testARequestThatHasExpiredSaysSoOnceBothHaveAnswered() async {
        let pollSays: [(FakeServer.Reply, URLError.Code?)] = [
            (expiredReplies[1], nil), (.init(body: #"{"status":"pending"}"#), nil), (.init(status: 503), nil), (.init(), .timedOut),
        ]
        for (said, failure) in pollSays {
            let model = await waiting()
            FakeServer.reply(code, expiredReplies[0])
            FakeServer.reply(poll, said)
            FakeServer.fail(poll, failure)
            await bothAsked(model)
            FakeServer.release(code)
            await FakeServer.whileHeld()
            XCTAssertNil(model.message, said.body)
            FakeServer.release(poll)
            await FakeServer.until("it says so") { model.step == .email }
            XCTAssertEqual(model.message, expired, said.body)
            XCTAssertFalse(model.busy, said.body)
            XCTAssertNil(TokenStore.read())
            FakeServer.fail(poll, nil)
            FakeServer.reply(poll, .init(body: #"{"status":"pending"}"#))
            await startAgain()
        }
    }

    func testAnExpiredCodeSaysSoAtOnceWithNoPollOut() async {
        for late in expiredReplies {
            let model = await waiting()
            FakeServer.reply(code, late)
            model.enter("234567") { self.done = true }
            await FakeServer.until("it says so") { model.step == .email }
            XCTAssertEqual(model.message, expired, late.body)
            XCTAssertFalse(model.busy, late.body)
        }
    }

    func testAnOldCodesFailureLeavesTheNextEmailAlone() async {
        for reply in expiredReplies + [.init(status: 400, body: #"{"status":"pending","error":"that code isn't right"}"#)] {
            let model = await waiting()
            FakeServer.reply(code, reply)
            FakeServer.hold(code)
            model.enter("234567") { self.done = true }
            await FakeServer.until("checking") { FakeServer.waiting(code) == 1 }
            model.differentEmail()
            FakeServer.reply(start, .init(status: 201, body: #"{"request":"r2","poll":"p2","match":34}"#))
            model.send("other@u.nus.edu") { self.done = true }
            await FakeServer.until("the next email") { model.step == .waiting(email: "other@u.nus.edu", match: 34) }
            FakeServer.release(code)
            await FakeServer.quiet()
            XCTAssertEqual(model.step, .waiting(email: "other@u.nus.edu", match: 34), reply.body)
            XCTAssertNil(model.message, reply.body)
            model.cancel()
            FakeServer.reply(start, .init(status: 201, body: #"{"request":"r","poll":"p","match":12}"#))
        }
    }

    func testAChoiceIsNotSentFromASignedOutPhone() async {
        let model = await choosing()
        app.signOut()
        model.choose(keepPhone: true) { self.done = true }
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(merge).count, 0)
        XCTAssertNil(TokenStore.read())
    }

    func testClosingTheSheetAloneStillFinishesTheChoice() async {
        let model = await choosing()
        FakeServer.hold(merge)
        model.choose(keepPhone: true) { self.done = true }
        await FakeServer.until("sent") { FakeServer.waiting(merge) == 1 }
        model.cancel()
        FakeServer.release(merge)
        await FakeServer.until("signed in") { self.done }
        XCTAssertEqual(TokenStore.read(), third)
        XCTAssertEqual(FakeServer.asked(logout).count, 0)
    }

    private func pollIsOut(_ model: SignInModel) async {
        FakeServer.hold(poll)
        model.resume { self.done = true }
        await FakeServer.until("a poll is out") { FakeServer.waiting(poll) == 1 }
    }

    private func isGivenUp(_ token: String) async {
        await FakeServer.until("\(token) is given up") { FakeServer.asked(logout).map(\.token).contains(token) }
    }

    func testComingBackLeavesAPollThatIsOutToBringTheSignIn() async {
        let model = await waiting()
        await pollIsOut(model)
        model.resume { self.done = true }
        model.resume { self.done = true }
        await FakeServer.whileHeld()
        XCTAssertEqual(FakeServer.asked(poll).count, 1)
        XCTAssertEqual(FakeServer.waiting(poll), 1, "still out")
        FakeServer.reply(poll, approved("signed-in"))
        FakeServer.release(poll)
        await FakeServer.until("signed in") { self.done }
        XCTAssertEqual(TokenStore.read(), third)
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(poll).count, 1)
        XCTAssertEqual(FakeServer.asked(logout), [])
    }

    func testAPollOutOnComingBackThatBringsNothingIsFollowedByOneAtOnce() async {
        for failure in [nil, URLError.Code.networkConnectionLost] {
            FakeServer.forget()
            let model = await waiting()
            await pollIsOut(model)
            model.pollEvery = 3_600
            model.resume { self.done = true }
            await FakeServer.whileHeld()
            XCTAssertEqual(FakeServer.asked(poll).count, 1)
            FakeServer.fail(poll, failure)
            FakeServer.release(poll, nth: 0)
            await FakeServer.until("asked again at once") { FakeServer.asked(poll).count == 2 }
            FakeServer.fail(poll, nil)
            FakeServer.release(poll, nth: 0)
            await FakeServer.whileHeld()
            XCTAssertEqual(FakeServer.asked(poll).count, 2, "then after the usual wait")
            FakeServer.reply(poll, approved("signed-in"))
            FakeServer.release(poll)
            model.resume { self.done = true }
            await FakeServer.until("signed in") { self.done }
            XCTAssertEqual(TokenStore.read(), third)
            FakeServer.reply(poll, .init(body: #"{"status":"pending"}"#))
            await startAgain()
        }
    }

    func testAPollOutOnComingBackThatIsToldItExpiredSaysSoOnce() async {
        let model = await waiting()
        await pollIsOut(model)
        model.resume { self.done = true }
        await FakeServer.whileHeld()
        FakeServer.reply(poll, expiredReplies[1])
        FakeServer.release(poll)
        await FakeServer.until("it says so") { model.step == .email }
        XCTAssertEqual(model.message, expired)
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(poll).count, 1)
        XCTAssertNil(TokenStore.read())
        XCTAssertFalse(done)
    }

    func testACodeSignsInWithAPollOutOnComingBack() async {
        for late in [expiredReplies[1], .init(body: #"{"status":"pending"}"#), .init(status: 503)] {
            FakeServer.forget()
            let model = await waiting()
            await pollIsOut(model)
            model.resume { self.done = true }
            model.enter("234567") { self.done = true }
            await FakeServer.until("signed in") { self.done }
            XCTAssertEqual(TokenStore.read(), third, late.body)
            FakeServer.reply(poll, late)
            FakeServer.release(poll)
            await FakeServer.quiet()
            XCTAssertEqual(FakeServer.asked(poll).count, 1, late.body)
            XCTAssertEqual(TokenStore.read(), third, late.body)
            XCTAssertNil(model.message, late.body)
            XCTAssertEqual(FakeServer.asked(logout), [], late.body)
            FakeServer.reply(poll, .init(body: #"{"status":"pending"}"#))
            await startAgain()
        }
    }

    func testAPollThatBringsTheSignInAfterASignOutHasItEnded() async {
        for closesFirst in [true, false] {
            FakeServer.forget()
            let model = await adding()
            await pollIsOut(model)
            if closesFirst { model.cancel() }
            app.signOut()
            if !closesFirst { model.cancel() }
            await isGivenUp(first)
            FakeServer.reply(poll, approved("signed-in"))
            FakeServer.release(poll)
            await isGivenUp(third)
            XCTAssertNil(TokenStore.read())
            XCTAssertFalse(app.paired)
            XCTAssertFalse(done)
            XCTAssertNil(welcome.pairError)
            FakeServer.reply(poll, .init(body: #"{"status":"pending"}"#))
            await startAgain()
        }
    }

    func testAPollThatBringsTheSignInAfterAPairingHasItEnded() async {
        let model = await waiting()
        await pollIsOut(model)
        welcome.pair("ABC234")
        await FakeServer.until("paired") { !welcome.pairing }
        model.cancel()
        FakeServer.reply(poll, approved("signed-in"))
        FakeServer.release(poll)
        await signedOut(third)
        XCTAssertEqual(TokenStore.read(), second)
        XCTAssertEqual(app.note, pairedFirst)
        XCTAssertFalse(done)
    }

    func testAPollThatBringsTheSignInOfAnEmailLeftBehindHasItEnded() async {
        let model = await waiting()
        await pollIsOut(model)
        model.differentEmail()
        FakeServer.reply(start, .init(status: 201, body: #"{"request":"r2","poll":"p2","match":34}"#))
        model.send("other@u.nus.edu") { self.done = true }
        await FakeServer.until("the next email") { model.step == .waiting(email: "other@u.nus.edu", match: 34) }
        FakeServer.reply(poll, approved("created"))
        FakeServer.release(poll, nth: 0)
        await signedOut(third)
        XCTAssertNil(TokenStore.read())
        XCTAssertEqual(model.step, .waiting(email: "other@u.nus.edu", match: 34))
        XCTAssertFalse(model.busy)
        XCTAssertNil(model.message)
        model.cancel()
    }

    func testASheetClosedWithAPollOutKeepsTheSignInThatEndedThePhonesOwn() async {
        for outcome in ["added-email", "signed-in", "moved-setup"] {
            FakeServer.forget()
            let model = await adding()
            await pollIsOut(model)
            model.cancel()
            FakeServer.reply(FakeServer.me, .init(body: #"{"email":"mine@u.nus.edu","anonymous":false,"onboarding":"full"}"#))
            FakeServer.reply(poll, approved(outcome))
            FakeServer.release(poll)
            await FakeServer.until("signed in: \(outcome)") { TokenStore.read() == third }
            await FakeServer.quiet()
            XCTAssertFalse(app.anonymous, outcome)
            XCTAssertTrue(app.inSetup, "the account's setup is still to do")
            XCTAssertFalse(FakeServer.asked(logout).map(\.token).contains(third), outcome)
            FakeServer.reply(poll, .init(body: #"{"status":"pending"}"#))
            await startAgain()
        }
    }

    func testASheetClosedWithAPollOutKeepsThePhonesSetupWhenThereIsAChoice() async {
        let model = await adding()
        await pollIsOut(model)
        model.cancel()
        FakeServer.reply(poll, approved("choose"))
        FakeServer.release(poll)
        await signedOut(third)
        XCTAssertEqual(TokenStore.read(), first)
        XCTAssertFalse(done)
    }

    func testTheOldSignInRefusedWhileTheNewOneIsOnItsWayIsNotASignOut() async {
        let refused = FakeServer.Reply(status: 401, body: #"{"error":"sign in"}"#)
        let card = FakeServer.account[FakeServer.next]!
        for (line, byCode) in [(poll, false), (code, true)] {
            for lookingUp in [false, true] {
                FakeServer.forget()
                let model = await adding()
                FakeServer.reply(line, approved("signed-in"))
                FakeServer.hold(lookingUp ? FakeServer.me : line)
                if byCode { model.enter("234567") { self.done = true } } else { model.resume { self.done = true } }
                await FakeServer.until("on its way") { FakeServer.waiting(lookingUp ? FakeServer.me : line) == 1 }
                FakeServer.reply(FakeServer.next, refused)
                await app.load(restart: true)
                let what = "by code: \(byCode), looking the account up: \(lookingUp)"
                XCTAssertEqual(TokenStore.read(), first, what)
                XCTAssertTrue(app.paired, what)
                FakeServer.reply(FakeServer.next, card)
                FakeServer.release(lookingUp ? FakeServer.me : line)
                await FakeServer.until("signed in, \(what)") { TokenStore.read() == third }
                XCTAssertFalse(FakeServer.asked(logout).map(\.token).contains(third), what)
                FakeServer.reply(poll, .init(body: #"{"status":"pending"}"#))
                await startAgain()
            }
        }
        let choice = await choosing()
        FakeServer.hold(merge)
        choice.choose(keepPhone: true) { self.done = true }
        await FakeServer.until("the choice is sent") { FakeServer.waiting(merge) == 1 }
        FakeServer.reply(FakeServer.next, refused)
        await app.load(restart: true)
        XCTAssertEqual(TokenStore.read(), first, "the choice is on its way")
        FakeServer.reply(FakeServer.next, card)
        FakeServer.release(merge)
        await FakeServer.until("signed in by the choice") { TokenStore.read() == third }
        await startAgain()
        let model = await adding()
        await pollIsOut(model)
        FakeServer.release(poll)
        await FakeServer.whileHeld()
        FakeServer.reply(FakeServer.next, refused)
        await app.load(restart: true)
        XCTAssertFalse(app.paired, "refused with no sign-in on its way")
        FakeServer.reply(FakeServer.next, card)
        model.cancel()
    }
}
