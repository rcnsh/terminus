import XCTest

@testable import Terminus

private let start = "POST /api/auth/app/start"
private let poll = "POST /api/auth/app/poll"
private let code = "POST /api/auth/app/code"
private let merge = "POST /api/auth/app/merge"
private let anon = "POST /api/auth/anon"
private let pairing = "POST /api/pair"
private let logout = "POST /api/auth/logout"
private let (first, second, third, fourth) = ("first-token", "second-token", "third-token", "fourth-token")

@MainActor final class EndedSignInsTests: XCTestCase {
    private let app = AppModel.shared
    private let welcome = WelcomeModel.shared
    private let real = Locator.shared
    private let waits = SignOuts.waitsS
    private var done = false

    override func setUp() async throws {
        app.clearLocal()
        welcome.pendingPair = nil
        welcome.pairError = nil
        done = false
        SignOuts.waitsS = [0, 0.1, 0.2, 0.2, 0.2]
        await CampusStore.shared.readKept()
        var all = FakeServer.account.merging(FakeServer.newAccount(first)) { $1 }
        all[pairing] = .init(body: #"{"token":"\#(second)"}"#)
        all[start] = .init(status: 201, body: #"{"request":"r","poll":"p","match":12}"#)
        all[poll] = .init(body: #"{"status":"pending"}"#)
        all[code] = approved("choose")
        all[logout] = .init(body: #"{"ok":true}"#)
        FakeServer.start(all)
        Locator.shared = Locator(manager: FakeManager())
    }

    override func tearDown() async throws {
        TokenStore.keychain = .init()
        for line in [start, poll, code, merge, anon, pairing, logout, FakeServer.me] {
            FakeServer.fail(line, nil)
            FakeServer.release(line)
        }
        Shared.defaults.removeObject(forKey: "quiet.signIn")
        welcome.pendingPair = nil
        welcome.pairError = nil
        Locator.shared = real
        await FakeServer.signOut()
        SignOuts.waitsS = waits
        TokenStore.ended.forEach(TokenStore.dropEnded)
    }

    private func approved(_ outcome: String, _ token: String = third, email: String = "mine@u.nus.edu") -> FakeServer.Reply {
        .init(body: #"{"status":"approved","token":"\#(token)","email":"\#(email)","outcome":"\#(outcome)"}"#)
    }

    private func other(_ outcome: String) -> FakeServer.Reply { approved(outcome, fourth, email: "other@u.nus.edu") }

    private func ended(_ token: String) -> Int { FakeServer.asked(logout).filter { $0.token == token }.count }

    private func isEnded(_ token: String, _ n: Int = 1) async {
        await FakeServer.until("\(token) is ended") { self.ended(token) >= n }
        await FakeServer.quiet()
        XCTAssertEqual(ended(token), n)
    }

    private func adding() async -> SignInModel {
        app.signedIn(token: first, anonymous: true)
        await FakeServer.quiet()
        let model = SignInModel(adding: true)
        model.send("mine@u.nus.edu") { self.done = true }
        await FakeServer.until("waiting for the code") { if case .waiting = model.step { !model.busy } else { false } }
        return model
    }

    private func choosing() async -> SignInModel {
        let model = await adding()
        model.enter("234567") { self.done = true }
        await FakeServer.until("which setup") { if case .choose = model.step { !model.busy } else { false } }
        return model
    }

    func testTheWaitsAreTheMacs() {
        XCTAssertEqual(waits, [0, 5, 60, 600, 3_600])
    }

    func testASignOutThatFailsIsTriedAgainUntilItIsThrough() async {
        for failure in [URLError.Code.notConnectedToInternet, .cannotConnectToHost, nil] {
            FakeServer.forget()
            app.signedIn(token: first, anonymous: false, email: "you@u.nus.edu")
            FakeServer.reply(logout, .init(status: 500))
            FakeServer.fail(logout, failure)
            app.signOut()
            await FakeServer.until("tried twice") { self.ended(first) == 2 }
            XCTAssertNil(TokenStore.read())
            FakeServer.fail(logout, nil)
            FakeServer.reply(logout, .init(body: #"{"ok":true}"#))
            await FakeServer.until("through") { self.ended(first) == 3 }
            await FakeServer.quiet(for: 0.6)
            XCTAssertEqual(ended(first), 3, "and then left alone")
        }
    }

    func testASignOutIsGivenUpAfterFiveTries() async {
        app.signedIn(token: first, anonymous: false, email: "you@u.nus.edu")
        FakeServer.reply(logout, .init(status: 503))
        app.signOut()
        await FakeServer.until("five tries") { self.ended(first) == 5 }
        await FakeServer.quiet(for: 0.6)
        XCTAssertEqual(ended(first), 5)
    }

    func testASignOutGivenUpOfflineIsTriedAgainLaterFromTheKeychain() async {
        SignOuts.waitsS = [0]
        app.signedIn(token: first, anonymous: false, email: "you@u.nus.edu")
        FakeServer.fail(logout, .notConnectedToInternet)
        app.signOut()
        await FakeServer.until("tried") { self.ended(first) == 1 }
        await FakeServer.quiet()
        XCTAssertEqual(TokenStore.ended, [first])
        XCTAssertTrue(Background.wanted, "a background refresh tries it too")
        await SignOuts.resume()
        XCTAssertEqual(TokenStore.ended, [first], "still offline")
        FakeServer.fail(logout, nil)
        let worked = await Background.refresh()
        XCTAssertTrue(worked)
        XCTAssertEqual(ended(first), 3)
        XCTAssertEqual(TokenStore.ended, [])
        XCTAssertFalse(Background.wanted)
        await SignOuts.resume()
        XCTAssertEqual(ended(first), 3, "and then left alone")
    }

    func testComingBackToTheAppTriesASignOutAgain() async {
        app.signedIn(token: first, anonymous: false, email: "you@u.nus.edu")
        TokenStore.keepEnded(second)
        TokenStore.keepEnded(third)
        NotificationCenter.default.post(name: UIApplication.willEnterForegroundNotification, object: nil)
        await FakeServer.until("both are forgotten") { TokenStore.ended.isEmpty }
        await FakeServer.quiet()
        XCTAssertEqual([ended(second), ended(third)], [1, 1], "\(FakeServer.asked)")
        XCTAssertEqual(ended(first), 0)
    }

    func testASignInTheServerNoLongerKnowsIsForgotten() async {
        TokenStore.keepEnded(second)
        FakeServer.reply(logout, .init(status: 401, body: #"{"error":"unauthorized"}"#))
        await SignOuts.resume()
        XCTAssertEqual(TokenStore.ended, [])
    }

    func testASignOutHoldsOffWhileSignInIsRateLimited() async {
        app.signedIn(token: first, anonymous: false, email: "you@u.nus.edu")
        FakeServer.reply(logout, .init(status: 429, headers: ["retry-after": "2"]))
        app.signOut()
        await FakeServer.until("told to wait") { self.ended(first) == 1 }
        FakeServer.reply(logout, .init(body: #"{"ok":true}"#))
        let since = Date()
        await FakeServer.until("tried again") { self.ended(first) == 2 }
        XCTAssertGreaterThan(Date().timeIntervalSince(since), 1.5)
        await FakeServer.quiet(for: 0.6)
        XCTAssertEqual(ended(first), 2)
    }

    func testSigningOutWithTheKeychainUnreadableEndsTheSignInHeld() async {
        app.signedIn(token: first, anonymous: false, email: "you@u.nus.edu")
        TokenStore.clear()
        app.signOut()
        await isEnded(first)
    }

    func testAnEmailSignInTheKeychainRefusesIsEnded() async {
        for choosesFirst in [true, false] {
            FakeServer.forget()
            FakeServer.reply(code, approved(choosesFirst ? "choose" : "signed-in"))
            let model = choosesFirst ? await choosing() : await adding()
            TokenStore.keychain.update = { _, _ in errSecNotAvailable }
            if choosesFirst { model.choose(keepPhone: true) { self.done = true } } else { model.enter("234567") { self.done = true } }
            await FakeServer.until("it says so") { model.message == AppModel.notKept }
            await isEnded(third)
            XCTAssertFalse(done)
            XCTAssertEqual(ended(first), 0)
            TokenStore.keychain = .init()
            model.cancel()
            app.clearLocal()
            await FakeServer.quiet()
        }
    }

    func testTheSetupAPairingTakesThePlaceOfIsEnded() async {
        FakeServer.reply(merge, .init(status: 503))
        welcome.start()
        await FakeServer.until("setup's account") { TokenStore.read() == first }
        await FakeServer.quiet()
        welcome.pair("ABC234")
        await FakeServer.until("paired") { TokenStore.read() == second }
        await isEnded(first)
        XCTAssertEqual(ended(second), 0)
    }

    func testAQuestionLeftUnansweredEndsItsSignIn() async {
        let model = await choosing()
        model.cancel()
        await isEnded(third)
        XCTAssertEqual(model.step, .email, "nothing is left to choose")
        XCTAssertEqual(TokenStore.read(), first)
        XCTAssertEqual(ended(first), 0)
        model.choose(keepPhone: true) { self.done = true }
        model.cancel()
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(merge), [])
        XCTAssertEqual(ended(third), 1)
        XCTAssertFalse(done)
    }

    func testAQuestionThatComesAfterThePageClosedEndsItsSignIn() async {
        let model = await adding()
        FakeServer.hold(code)
        model.enter("234567") { self.done = true }
        await FakeServer.until("the code is out") { FakeServer.waiting(code) == 1 }
        model.cancel()
        FakeServer.release(code)
        await isEnded(third)
        XCTAssertEqual(TokenStore.read(), first)
    }

    func testAnAnswerOnItsWayWhenThePageClosesIsKept() async {
        let model = await choosing()
        FakeServer.hold(merge)
        model.choose(keepPhone: false) { self.done = true }
        await FakeServer.until("sent") { FakeServer.waiting(merge) == 1 }
        model.cancel()
        FakeServer.release(merge)
        await FakeServer.until("signed in") { TokenStore.read() == third }
        await FakeServer.quiet()
        XCTAssertEqual(ended(third), 0)
    }

    func testAnAnswerRefusedAfterThePageClosedEndsItsSignIn() async {
        let model = await choosing()
        FakeServer.reply(merge, .init(status: 400, body: #"{"error":"that token is not an anonymous account"}"#))
        FakeServer.hold(merge)
        model.choose(keepPhone: false) { self.done = true }
        await FakeServer.until("sent") { FakeServer.waiting(merge) == 1 }
        model.cancel()
        FakeServer.release(merge)
        await isEnded(third)
        XCTAssertEqual(TokenStore.read(), first)
    }

    func testAnAnswerWhoseReplyWasLostGoesByWhetherTheAccountsWereJoined() async {
        SignOuts.waitsS = [0, 0.1, 0.5, 0.5, 0.5, 0.5]
        for joined in [true, false] {
            for closes in ["before the reply", "after it", "never"] {
                FakeServer.forget()
                let what = "joined: \(joined), the page closes \(closes)"
                let model = await choosing()
                FakeServer.fail(merge, .networkConnectionLost)
                FakeServer.hold(merge)
                if joined { FakeServer.refuse(first) }
                if closes == "after it" { FakeServer.fail(FakeServer.me, .notConnectedToInternet) }
                model.choose(keepPhone: true) { self.done = true }
                await FakeServer.until("sent") { FakeServer.waiting(merge) == 1 }
                if closes == "before the reply" { model.cancel() }
                FakeServer.release(merge)
                if closes == "after it" {
                    await FakeServer.until("it says why") { model.message != nil && !model.busy }
                    XCTAssertEqual(model.step, .choose(email: "mine@u.nus.edu"), what)
                    XCTAssertEqual(ended(third), 0, what)
                    model.cancel()
                    await FakeServer.whileHeld()
                    XCTAssertEqual(ended(third), 0, "it may be the only one that works: \(what)")
                    FakeServer.fail(FakeServer.me, nil)
                }
                if joined {
                    await FakeServer.until("signed in, \(what)") { TokenStore.read() == third }
                    await FakeServer.quiet()
                    XCTAssertEqual(ended(third), 0, what)
                } else if closes == "never" {
                    await FakeServer.until("it says why") { model.message != nil && !model.busy }
                    XCTAssertEqual(model.step, .choose(email: "mine@u.nus.edu"), what)
                    XCTAssertEqual(ended(third), 0, what)
                    model.cancel()
                    await isEnded(third)
                } else {
                    await isEnded(third)
                    XCTAssertEqual(TokenStore.read(), first, what)
                }
                FakeServer.fail(merge, nil)
                FakeServer.accept(first)
                app.clearLocal()
                await FakeServer.quiet()
            }
        }
    }

    func testAnAnswerThatFailsAfterASignOutEndsItsSignIn() async {
        let model = await choosing()
        FakeServer.fail(merge, .networkConnectionLost)
        FakeServer.hold(merge)
        model.choose(keepPhone: true) { self.done = true }
        await FakeServer.until("sent") { FakeServer.waiting(merge) == 1 }
        app.signOut()
        FakeServer.release(merge)
        await isEnded(third)
        XCTAssertNil(TokenStore.read())
    }

    private func isAsked(_ model: SignInModel, about email: String) async {
        await FakeServer.until("which setup, for \(email)") { model.step == .choose(email: email) && !model.busy }
    }

    private func askedWhileASecondEmailIsSent() async -> SignInModel {
        let model = await adding()
        FakeServer.hold(code)
        model.enter("234567") { self.done = true }
        await FakeServer.until("the first code is out") { FakeServer.waiting(code) == 1 }
        model.differentEmail()
        FakeServer.hold(start)
        model.send("other@u.nus.edu") { self.done = true }
        await FakeServer.until("the second email is out") { FakeServer.waiting(start) == 1 }
        FakeServer.release(code)
        await isAsked(model, about: "mine@u.nus.edu")
        return model
    }

    func testAQuestionThatComesWhileASecondEmailIsSentStays() async {
        for answers in [true, false] {
            FakeServer.forget()
            let model = await askedWhileASecondEmailIsSent()
            if answers {
                FakeServer.hold(merge)
                model.choose(keepPhone: true) { self.done = true }
                await FakeServer.until("answered") { FakeServer.waiting(merge) == 1 }
            }
            FakeServer.release(start)
            await FakeServer.whileHeld()
            XCTAssertEqual(model.step, .choose(email: "mine@u.nus.edu"))
            XCTAssertEqual(model.busy, answers, "an answer that is out can't be given twice")
            model.cancel()
            FakeServer.release(merge)
            if answers {
                await FakeServer.until("signed in") { TokenStore.read() == third }
                await FakeServer.quiet()
                XCTAssertEqual(ended(third), 0)
            } else {
                await isEnded(third)
                XCTAssertEqual(TokenStore.read(), first)
            }
            XCTAssertEqual(FakeServer.asked(poll).count, 0)
            app.clearLocal()
            await FakeServer.quiet()
        }
    }

    private func twoCodesOut() async -> SignInModel {
        let model = await adding()
        FakeServer.hold(code)
        model.enter("234567") { self.done = true }
        await FakeServer.until("the first code is out") { FakeServer.waiting(code) == 1 }
        model.differentEmail()
        FakeServer.reply(start, .init(status: 201, body: #"{"request":"r2","poll":"p2","match":34}"#))
        model.send("other@u.nus.edu") { self.done = true }
        await FakeServer.until("waiting again") { if case .waiting = model.step { !model.busy } else { false } }
        model.enter("345678") { self.done = true }
        await FakeServer.until("both codes are out") { FakeServer.waiting(code) == 2 }
        FakeServer.release(code, nth: 0)
        await isAsked(model, about: "mine@u.nus.edu")
        return model
    }

    func testASecondSignInEndsTheOneHeldAtTheQuestion() async {
        for outcome in ["moved-setup", "choose"] {
            FakeServer.forget()
            FakeServer.reply(code, approved("choose"))
            let model = await twoCodesOut()
            FakeServer.reply(code, other(outcome))
            FakeServer.release(code, nth: 0)
            if outcome == "choose" { await isAsked(model, about: "other@u.nus.edu") }
            await isEnded(third)
            await FakeServer.quiet()
            XCTAssertEqual(ended(fourth), 0, outcome)
            XCTAssertEqual(TokenStore.read(), outcome == "choose" ? first : fourth, outcome)
            model.cancel()
            if outcome == "choose" { await isEnded(fourth) }
            app.clearLocal()
            await FakeServer.quiet()
        }
    }

    func testASecondQuestionLeavesAnAnswerThatIsOutAlone() async {
        for (closes, landed) in [(true, true), (true, false), (false, true), (false, false)] {
            let what = "closes \(closes), landed \(landed)"
            FakeServer.forget()
            FakeServer.reply(code, approved("choose"))
            let model = await twoCodesOut()
            FakeServer.hold(merge)
            model.choose(keepPhone: true) { self.done = true }
            await FakeServer.until("answered") { FakeServer.waiting(merge) == 1 }
            if closes { model.cancel() }
            FakeServer.reply(code, other("choose"))
            FakeServer.release(code, nth: 0)
            await isEnded(fourth)
            XCTAssertEqual(ended(third), 0, what)
            FakeServer.fail(merge, .networkConnectionLost)
            if landed { FakeServer.refuse(first) }
            FakeServer.release(merge)
            if landed {
                await FakeServer.until("signed in, \(what)") { TokenStore.read() == third }
                await FakeServer.quiet()
                XCTAssertEqual(ended(third), 0, what)
            } else {
                if !closes {
                    await FakeServer.until("asked again, \(what)") { !model.busy && model.message != nil }
                    XCTAssertEqual(model.step, .choose(email: "mine@u.nus.edu"), what)
                    model.cancel()
                }
                await isEnded(third)
                XCTAssertEqual(TokenStore.read(), first, what)
            }
            FakeServer.fail(merge, nil)
            FakeServer.accept(first)
            app.clearLocal()
            await FakeServer.quiet()
        }
    }

    func testASecondSignInWhileAnAnswerIsOutIsKeptAndTheAnswersIsEnded() async {
        for failure in [nil, URLError.Code.networkConnectionLost] {
            FakeServer.forget()
            FakeServer.reply(code, approved("choose"))
            let model = await twoCodesOut()
            FakeServer.hold(merge)
            model.choose(keepPhone: true) { self.done = true }
            await FakeServer.until("answered") { FakeServer.waiting(merge) == 1 }
            FakeServer.hold(FakeServer.me)
            FakeServer.reply(code, other("moved-setup"))
            FakeServer.release(code, nth: 0)
            await FakeServer.until("the second is nearly in") { FakeServer.asked(FakeServer.me).last?.token == fourth }
            FakeServer.fail(merge, failure)
            if failure == nil {
                FakeServer.release(FakeServer.me)
                await FakeServer.until("signed in") { TokenStore.read() == fourth }
            }
            FakeServer.release(merge)
            await isEnded(third)
            FakeServer.release(FakeServer.me)
            await FakeServer.until("signed in") { TokenStore.read() == fourth }
            await FakeServer.quiet()
            XCTAssertEqual(ended(fourth), 0)
            XCTAssertEqual(ended(third), 1)
            FakeServer.fail(merge, nil)
            app.clearLocal()
            await FakeServer.quiet()
        }
    }

    func testAnEmailStillBeingSentWhenThePageClosesIsNotPolledFor() async {
        app.signedIn(token: first, anonymous: true)
        await FakeServer.quiet()
        let model = SignInModel(adding: true)
        model.pollEvery = 0.1
        FakeServer.hold(start)
        model.send("mine@u.nus.edu") { self.done = true }
        await FakeServer.until("sending") { FakeServer.waiting(start) == 1 }
        model.cancel()
        XCTAssertFalse(model.busy)
        FakeServer.release(start)
        await FakeServer.quiet(for: 0.6)
        XCTAssertEqual(FakeServer.asked(poll).count, 0)
        XCTAssertEqual(model.step, .email)
    }

    func testSigningOutWhileALostAnswerIsLookedUpEndsTheEmailsSignInAtOnce() async {
        SignOuts.waitsS = [0, 30, 30, 30, 30]
        let model = await choosing()
        FakeServer.fail(merge, .networkConnectionLost)
        FakeServer.fail(FakeServer.me, .notConnectedToInternet)
        model.choose(keepPhone: true) { self.done = true }
        await FakeServer.until("it says why") { model.message != nil && !model.busy }
        await FakeServer.quiet()
        model.cancel()
        app.signOut()
        await isEnded(third)
        await isEnded(first)
        XCTAssertNil(TokenStore.read())
    }
}
