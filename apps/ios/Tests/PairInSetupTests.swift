import XCTest

@testable import Terminus

private let anon = "POST /api/auth/anon"
private let save = "PUT /api/me/profile"
private let merge = "POST /api/auth/app/merge"
private let checking = "POST /api/pair/check"
private let pairing = "POST /api/pair"
private let unregister = "DELETE /api/me/push"
private let (first, second) = ("first-token", "second-token")

@MainActor final class PairInSetupTests: XCTestCase {
    private let app = AppModel.shared
    private let welcome = WelcomeModel.shared
    private let real = Locator.shared

    override func setUp() async throws {
        app.clearLocal()
        forgetQuestion()
        await CampusStore.shared.readKept()
        var all = FakeServer.account.merging(FakeServer.newAccount(first)) { $1 }
        all[FakeServer.next] = .init(body: #"{"label":"Home of B","mode":"trip","places":[{"key":"home","label":"Home of B"}]}"#)
        all[checking] = .init(body: #"{"account":"b•••@u.nus.edu","anonymous":false}"#)
        all[pairing] = .init(body: #"{"token":"\#(second)"}"#)
        all[FakeServer.me] = .init(body: #"{"email":"b@u.nus.edu","anonymous":false}"#)
        FakeServer.start(all)
        Locator.shared = Locator(manager: FakeManager())
    }

    override func tearDown() async throws {
        TokenStore.keychain = .init()
        for line in [anon, save, checking, pairing, FakeServer.next, FakeServer.me] { FakeServer.release(line) }
        forgetQuestion()
        Locator.shared = real
        await FakeServer.signOut()
        Shared.defaults.removeObject(forKey: "push.sent")
    }

    private func forgetQuestion() {
        welcome.pendingPair = nil
        welcome.pairError = nil
    }

    private func setupWithItsAccount() async -> OnboardingModel {
        welcome.start()
        let setup = app.starting!
        await FakeServer.until("setup's account") { app.paired }
        await FakeServer.until("its first save") { !FakeServer.asked(save).isEmpty || Prefs.shared.lang == "auto" }
        await FakeServer.quiet(for: 0.6)
        FakeServer.forget()
        return setup
    }

    private func openLink(_ code: String = "ABC234") async {
        welcome.checkPairLink(code)
        await FakeServer.until("the question") { welcome.pendingPair != nil }
    }

    private func sayYes() async {
        guard let question = welcome.pendingPair else { return XCTFail("no question to say yes to") }
        welcome.pair(question.code, confirmed: true)
        await FakeServer.until("paired") { TokenStore.read() == second && !welcome.pairing }
    }

    func testALinkAsksWhoseAccountItIsAndChangesNothing() async {
        let setup = await setupWithItsAccount()
        setup.next()
        await openLink()
        XCTAssertEqual(welcome.pendingPair?.account, "b•••@u.nus.edu")
        XCTAssertEqual(FakeServer.asked(pairing).count, 0, "nothing is paired without a yes")
        welcome.pendingPair = nil
        XCTAssertTrue(app.inSetup)
        XCTAssertEqual(setup.step, 1)
        XCTAssertEqual(TokenStore.read(), first)
        setup.edit { $0.walkPace = "fast" }
        await FakeServer.until("the choice is saved") { FakeServer.asked(save).count == 1 }
        XCTAssertEqual(FakeServer.asked(save).map(\.token), [first])
    }

    func testPairingFromWelcomeNeedsConsentBeforeReplacingAnswers() async throws {
        let setup = await setupWithItsAccount()
        setup.link = "unfinished"
        setup.back()
        welcome.pair("ABC234")
        XCTAssertEqual(welcome.pendingPair?.code, "ABC234")
        XCTAssertTrue(FakeServer.asked(pairing).isEmpty)
        welcome.pendingPair = nil
        XCTAssertEqual(app.token, first)
        XCTAssertTrue(app.setupPaused)
        await openLink()
        XCTAssertEqual(welcome.pendingPair?.account, "b•••@u.nus.edu")
        await sayYes()
        await FakeServer.until("discarded") { !FakeServer.asked(merge).isEmpty }
        let request = try XCTUnwrap(FakeServer.asked(merge).first)
        XCTAssertEqual(request.token, second)
        let body = try JSONDecoder().decode([String: String].self, from: Data((request.body ?? "").utf8))
        XCTAssertEqual(body, ["anon": first, "keep": "account"])
        XCTAssertFalse(AppModel().setupPaused)
    }

    func testAnAccountMadeAfterPairingFromWelcomeIsMergedAway() async {
        FakeServer.hold(anon)
        welcome.start()
        let setup = app.starting!
        setup.setHomeStops(["PGP"])
        setup.back()
        await FakeServer.until("asked") { FakeServer.waiting(anon) == 1 }
        welcome.pair("ABC234")
        XCTAssertNotNil(welcome.pendingPair)
        await sayYes()
        FakeServer.release(anon)
        await FakeServer.until("merged") { !FakeServer.asked(merge).isEmpty }
        XCTAssertEqual(FakeServer.asked(merge).map(\.token), [second])
        XCTAssertEqual(TokenStore.read(), second)
        XCTAssertFalse(app.inSetup)
        XCTAssertFalse(app.setupPaused)
        XCTAssertTrue(FakeServer.asked(save).isEmpty)
    }

    func testAYesSignsInToTheOtherAccount() async {
        _ = await setupWithItsAccount()
        await openLink()
        await sayYes()
        XCTAssertFalse(app.inSetup)
        XCTAssertFalse(app.anonymous)
        XCTAssertEqual(app.email, "b@u.nus.edu")
        XCTAssertNil(welcome.pendingPair)
        XCTAssertNil(welcome.pairError)
        await FakeServer.until("its card") { app.plan?.label == "Home of B" }
    }

    func testAChoiceNotYetSentNeverReachesThePairedAccount() async {
        let setup = await setupWithItsAccount()
        await openLink()
        FakeServer.hold(FakeServer.me)
        welcome.pair("ABC234")
        await FakeServer.until("the new account is asked about") { !FakeServer.asked(FakeServer.me).isEmpty }
        setup.edit { $0.walkPace = "fast" }
        FakeServer.release(FakeServer.me)
        await FakeServer.until("paired") { TokenStore.read() == second }
        setup.edit { $0.walkPace = "slow" }
        setup.finish()
        await FakeServer.quiet(for: 0.8)
        XCTAssertFalse(FakeServer.asked(save).map(\.token).contains(second))
        XCTAssertFalse(FakeServer.asked.contains { $0.contains("/import") })
    }

    func testNothingKeptForSetupsAccountShowsUnderThePairedOne() async throws {
        _ = await setupWithItsAccount()
        WidgetStore.keep(try NextAnswer.decode(Data(#"{"label":"Home of A","mode":"trip","places":[]}"#.utf8)))
        Shared.lastDay = Data(#"{"date":"2026-10-07","items":[]}"#.utf8)
        WidgetStore.saveLocation(lat: 1.29, lon: 103.77, acc: 10, at: Date())
        WidgetStore.save(.init(mode: "place:home", label: "Home of A"), "next.large")
        NearbyShared.keep(Data(#"{"stops":[]}"#.utf8), sentWith: first, placed: true)
        Shared.defaults.set(["sent"], forKey: "push.sent")
        app.select(.code("COM3", label: "COM3"))
        XCTAssertEqual(app.added.count, 1)
        await FakeServer.quiet()
        FakeServer.hold(FakeServer.next)
        await openLink()
        await sayYes()
        XCTAssertNil(app.plan)
        XCTAssertNil(app.day)
        XCTAssertTrue(app.places.isEmpty)
        XCTAssertTrue(app.added.isEmpty)
        XCTAssertEqual(app.target, .plan)
        XCTAssertTrue(WidgetStore.added.isEmpty)
        XCTAssertNil(WidgetStore.plan())
        XCTAssertNil(WidgetStore.day())
        XCTAssertNil(WidgetStore.slot("next.large").label)
        XCTAssertNil(NearbyShared.stops())
        await FakeServer.until("the first gives up its alerts") { !FakeServer.asked(unregister).isEmpty }
        XCTAssertEqual(FakeServer.asked(unregister).map(\.token), [first])
        let reopened = AppModel()
        XCTAssertNil(reopened.plan)
        XCTAssertFalse(reopened.inSetup)
        XCTAssertEqual(reopened.email, "b@u.nus.edu")
    }

    func testThePairedAccountsOwnSetupStartsFromItsOwnProfile() async {
        let setup = await setupWithItsAccount()
        setup.edit { $0.walkPace = "fast" }
        await FakeServer.quiet(for: 0.6)
        let shown = app.setupID
        FakeServer.reply(FakeServer.me, .init(body: #"{"email":"b@u.nus.edu","anonymous":false,"onboarding":"full"}"#))
        FakeServer.reply(FakeServer.profile, .init(body: #"{"lang":"en","walkPace":"slow"}"#, headers: ["etag": "\"b1\""]))
        await openLink()
        await sayYes()
        XCTAssertTrue(app.inSetup)
        XCTAssertNotEqual(app.setupID, shown)
        let own = OnboardingModel()
        await own.load()
        XCTAssertEqual(own.profile?.json["walkPace"] as? String, "slow")
        XCTAssertEqual(own.step, 0)
    }

    func testALinkOpenedTwiceAsksOnce() async {
        _ = await setupWithItsAccount()
        FakeServer.hold(checking)
        welcome.checkPairLink("ABC234")
        welcome.checkPairLink("ABC234")
        await FakeServer.until("asked") { !FakeServer.asked(checking).isEmpty }
        FakeServer.release(checking)
        await FakeServer.until("the question") { welcome.pendingPair != nil }
        welcome.checkPairLink("ABC234")
        XCTAssertNotNil(welcome.pendingPair, "the question stays up")
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(checking).count, 1)
        await sayYes()
        welcome.checkPairLink("ABC234")
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(checking).count, 1, "already in that account")
        XCTAssertNil(welcome.pendingPair)
        XCTAssertNil(welcome.pairError)
    }

    func testAnotherLinksQuestionTakesTheFirstsPlace() async {
        _ = await setupWithItsAccount()
        await openLink("ABC234")
        FakeServer.reply(checking, .init(body: #"{"account":"c•••@u.nus.edu"}"#))
        welcome.checkPairLink("DEF567")
        XCTAssertNil(welcome.pendingPair, "the first question is not left up to be answered for the second")
        await FakeServer.until("the second question") { welcome.pendingPair != nil }
        XCTAssertEqual(welcome.pendingPair?.code, "DEF567")
        XCTAssertEqual(welcome.pendingPair?.account, "c•••@u.nus.edu")
    }

    func testAFailedTrySaysWhyAndTheLinkCanBeOpenedAgain() async {
        let setup = await setupWithItsAccount()
        FakeServer.reply(pairing, .init(status: 400, body: #"{"error":"that code is wrong or has expired"}"#))
        await openLink()
        welcome.pair("ABC234")
        await FakeServer.until("it says why") { welcome.pairError != nil }
        XCTAssertFalse(welcome.pairing)
        XCTAssertNil(welcome.pendingPair)
        XCTAssertTrue(app.inSetup)
        XCTAssertEqual(TokenStore.read(), first)
        setup.edit { $0.walkPace = "fast" }
        await FakeServer.until("setup goes on") { FakeServer.asked(save).count == 1 }
        XCTAssertEqual(FakeServer.asked(save).map(\.token), [first])
        XCTAssertNotNil(welcome.pairError, "a save doesn't take the reason away")
        FakeServer.reply(pairing, .init(body: #"{"token":"\#(second)"}"#))
        await openLink()
        XCTAssertNil(welcome.pairError)
        await sayYes()
        XCTAssertFalse(app.inSetup)
    }

    func testAFailedTryIsForgottenWhenTheLanguageChanges() async {
        let before = Prefs.shared.lang
        defer { Prefs.shared.lang = before }
        Prefs.shared.lang = "zh"
        FakeServer.reply(pairing, .init(status: 400, body: #"{"error":"配对代码不对或已失效"}"#))
        welcome.pair("ABC234")
        await FakeServer.until("it says why") { welcome.pairError != nil }
        Prefs.shared.lang = "en"
        XCTAssertNil(welcome.pairError)
    }

    func testAFailedTryIsForgottenOnTheWayBackToWelcome() async {
        FakeServer.reply(pairing, .init(status: 400, body: #"{"error":"that code is wrong or has expired"}"#))
        welcome.pair("ABC234")
        await FakeServer.until("it says why") { welcome.pairError != nil }
        welcome.leavePairing()
        XCTAssertNil(welcome.pairError)
    }

    func testARefusalThatComesAfterLeavingIsNotSaidButTheNextOneIs() async {
        FakeServer.reply(pairing, .init(status: 400, body: #"{"error":"that code is wrong or has expired"}"#))
        FakeServer.hold(pairing)
        welcome.pair("ABC234")
        await FakeServer.until("pairing") { FakeServer.waiting(pairing) == 1 }
        welcome.leavePairing()
        FakeServer.release(pairing)
        await FakeServer.until("the refusal") { !welcome.pairing }
        XCTAssertNil(welcome.pairError)
        welcome.pair("DEF567")
        await FakeServer.until("it says why") { welcome.pairError != nil }
    }

    func testARefusalIsSaidWhenPairingWasOpenedAgainBeforeItCame() async {
        FakeServer.reply(pairing, .init(status: 400, body: #"{"error":"that code is wrong or has expired"}"#))
        FakeServer.hold(pairing)
        welcome.pair("ABC234")
        await FakeServer.until("pairing") { FakeServer.waiting(pairing) == 1 }
        welcome.leavePairing()
        welcome.openPairing()
        FakeServer.release(pairing)
        await FakeServer.until("it says why") { welcome.pairError != nil }
    }

    func testALinkThatHasExpiredSaysSoUntilTheNextStep() async {
        let setup = await setupWithItsAccount()
        FakeServer.reply(checking, .init(status: 400, body: #"{"error":"that code is wrong or has expired"}"#))
        welcome.checkPairLink("ABC234")
        await FakeServer.until("it says why") { welcome.pairError != nil }
        XCTAssertNil(welcome.pendingPair)
        XCTAssertTrue(app.inSetup)
        setup.next()
        XCTAssertNil(welcome.pairError)
    }

    func testARefusedKeychainLeavesSetupsAccountWhole() async {
        let setup = await setupWithItsAccount()
        await openLink()
        TokenStore.keychain.update = { _, _ in errSecNotAvailable }
        welcome.pair("ABC234")
        await FakeServer.until("it says so") { welcome.pairError != nil }
        XCTAssertTrue(FakeServer.asked(merge).isEmpty)
        XCTAssertEqual(welcome.pairError, L("Couldn't save. Try again."))
        XCTAssertTrue(app.inSetup)
        XCTAssertEqual(app.token, first)
        XCTAssertTrue(app.anonymous)
        TokenStore.keychain = .init()
        setup.edit { $0.walkPace = "fast" }
        await FakeServer.until("setup goes on") { FakeServer.asked(save).count == 1 }
        XCTAssertEqual(FakeServer.asked(save).map(\.token), [first])
        XCTAssertEqual(FakeServer.asked(with: second), [FakeServer.me, "POST /api/auth/logout"], "and it is ended")
    }

    func testALinkOpenedWhileTheAccountIsBeingMadeAsksToo() async {
        FakeServer.hold(anon)
        welcome.start()
        app.starting!.edit { $0.walkPace = "fast" }
        await FakeServer.until("asked for") { FakeServer.asked(anon).count == 1 }
        await openLink()
        await sayYes()
        FakeServer.release(anon)
        await FakeServer.quiet(for: 0.8)
        XCTAssertEqual(TokenStore.read(), second, "the account that comes late is dropped")
        XCTAssertFalse(app.inSetup)
        XCTAssertEqual(FakeServer.asked(save).count, 0)
        XCTAssertEqual(FakeServer.asked(merge).map(\.token), [second])
        XCTAssertTrue(FakeServer.asked(merge).first?.body?.contains(first) == true)
    }

    func testAnAccountWithAnEmailStillBeingSetUpSaysItCannotBePaired() async {
        app.signedIn(token: second, anonymous: false, email: "b@u.nus.edu", needsSetup: true)
        welcome.checkPairLink("ABC234")
        XCTAssertEqual(
            welcome.pairError,
            onIPad
                ? L("This iPad is already being set up, so that link can't pair it.")
                : L("This phone is already being set up, so that link can't pair it."))
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(checking).count, 0)
    }

    func testAPairingThatFailsAfterSetupEndsSaysWhyOnNow() async {
        let setup = await setupWithItsAccount()
        await openLink()
        FakeServer.reply(pairing, .init(status: 400, body: #"{"error":"that code is wrong or has expired"}"#))
        FakeServer.hold(pairing)
        welcome.pair("ABC234")
        await FakeServer.until("pairing") { FakeServer.waiting(pairing) == 1 }
        setup.finish()
        await FakeServer.until("Now") { !app.inSetup }
        FakeServer.release(pairing)
        await FakeServer.until("Now says why") { app.note != nil }
        XCTAssertNil(welcome.pairError, "nothing is left for the welcome screen to say later")
    }

    func testAPairingAnsweredAfterSetupEndedLeavesThatSetupBehind() async throws {
        let setup = await setupWithItsAccount()
        await openLink()
        FakeServer.hold(pairing)
        welcome.pair("ABC234")
        await FakeServer.until("pairing") { FakeServer.waiting(pairing) == 1 }
        FakeServer.hold(save)
        setup.edit { $0.walkPace = "fast" }
        await FakeServer.until("its choice is being saved") { FakeServer.asked(save).count == 1 }
        setup.edit { $0.walkPace = "slow" }
        setup.finish()
        await FakeServer.until("Now") { !app.inSetup }
        WidgetStore.keep(try NextAnswer.decode(Data(#"{"label":"Home of A","mode":"trip","places":[]}"#.utf8)))
        Shared.lastDay = Data(#"{"date":"2026-10-07","items":[]}"#.utf8)
        app.select(.code("COM3", label: "COM3"))
        Shared.defaults.set(["sent"], forKey: "push.sent")
        XCTAssertEqual(app.added.count, 1)
        FakeServer.hold(FakeServer.next)
        FakeServer.release(pairing)
        await FakeServer.until("paired") { TokenStore.read() == second && !welcome.pairing }
        XCTAssertFalse(app.inSetup)
        XCTAssertEqual(app.email, "b@u.nus.edu")
        XCTAssertTrue(app.added.isEmpty)
        XCTAssertEqual(app.target, .plan)
        XCTAssertNil(app.day)
        XCTAssertNil(WidgetStore.plan())
        XCTAssertNil(WidgetStore.day())
        setup.edit { $0.walkPace = "fast" }
        FakeServer.reply(save, .init(status: 412, body: #"{"error":"changed"}"#))
        FakeServer.release(save)
        FakeServer.release(FakeServer.next)
        await FakeServer.until("the paired account's card") { app.plan?.label == "Home of B" }
        await FakeServer.quiet(for: 0.8)
        XCTAssertEqual(Set(FakeServer.asked(save).map(\.token)), [first])
        XCTAssertEqual(Set(FakeServer.asked(with: second).filter { !$0.hasPrefix("GET ") }).subtracting([FakeServer.push]), [])
        XCTAssertEqual(FakeServer.asked(unregister).map(\.token), [first])
    }

    func testAnAccountTakenUpAsSetupsArrivesKeepsItsOwnSetup() async {
        let lang = Lang.pref
        defer { Lang.pref = lang }
        Lang.pref = "en"
        FakeServer.hold(anon)
        welcome.start()
        let setup = app.starting!
        await FakeServer.until("asked for") { FakeServer.waiting(anon) == 1 }
        setup.finish()
        let other = Task {
            while TokenStore.read() != first { await Task.yield() }
            app.signedIn(token: second, anonymous: false, email: "b@u.nus.edu", needsSetup: true)
        }
        FakeServer.release(anon)
        await other.value
        await FakeServer.quiet()
        XCTAssertEqual(TokenStore.read(), second)
        XCTAssertTrue(app.inSetup)
        XCTAssertEqual(FakeServer.asked(save).filter { $0.token == second && $0.body?.contains("onboarding") == true }, [])
    }

    func testAPhoneThatIsSetUpIgnoresTheLink() async {
        app.signedIn(token: first, anonymous: true)
        await FakeServer.quiet()
        welcome.checkPairLink("ABC234")
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(checking).count, 0)
        XCTAssertNil(welcome.pendingPair)
    }
}
