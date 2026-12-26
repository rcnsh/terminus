import XCTest

@testable import Terminus

private let anon = "POST /api/auth/anon"
private let save = "PUT /api/me/profile"

@MainActor final class SetupTests: XCTestCase {
    private let app = AppModel.shared

    override func setUp() async throws {
        app.clearLocal()
        await CampusStore.shared.readKept()
        FakeServer.start(FakeServer.account.merging(FakeServer.newAccount("new-token")) { $1 })
    }

    override func tearDown() async throws {
        app.clearLocal()
        for line in [anon, save] { FakeServer.release(line) }
        await FakeServer.signOut()
    }

    private var asked: [String] { FakeServer.asked.filter { $0 != FakeServer.push && $0 != "HEAD /favicon.svg" } }

    private func start() -> OnboardingModel {
        WelcomeModel.shared.start()
        return app.starting!
    }

    private func sent(_ i: Int = 0) -> [String: Any] {
        let all = FakeServer.asked(save)
        guard i < all.count, let body = all[i].body else { return [:] }
        return (try? JSONSerialization.jsonObject(with: Data(body.utf8))) as? [String: Any] ?? [:]
    }

    func testTheAppCarriesTheServersOwnFiles() throws {
        let fixtures = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../fixtures/setup")
            .standardized
        let names = try FileManager.default.contentsOfDirectory(atPath: fixtures.path).filter { !$0.hasPrefix(".") }
        XCTAssertEqual(names.sorted(), ["campus-en.etag", "campus-en.json", "campus-zh.etag", "campus-zh.json", "profile.json"])
        for name in names {
            let carried = try Data(contentsOf: XCTUnwrap(Bundle.main.url(forResource: name, withExtension: nil, subdirectory: "setup")))
            XCTAssertEqual(carried, try Data(contentsOf: fixtures.appendingPathComponent(name)), name)
        }
    }

    func testTheFirstStepIsReadyAtTheTap() async {
        FakeServer.hold(anon)
        let setup = start()
        XCTAssertTrue(app.inSetup)
        XCTAssertFalse(app.paired)
        XCTAssertFalse(setup.campus?.residences.isEmpty ?? true)
        XCTAssertNotNil(setup.profile)
        await FakeServer.until("the account is asked for") { asked == [anon] }
    }

    func testChoicesMadeBeforeTheAccountGoInOneSave() async throws {
        FakeServer.hold(anon)
        let setup = start()
        let home = try XCTUnwrap(setup.campus?.residences.first)
        setup.setResidence(home)
        setup.next()
        setup.next()
        setup.edit { $0.walkPace = "fast" }
        XCTAssertEqual(setup.step, 2, "the account doesn't hold up a step")
        await FakeServer.until("the account is asked for") { !asked.isEmpty }
        await FakeServer.whileHeld()
        XCTAssertEqual(asked, [anon], "nothing is sent before there is an account")
        FakeServer.release(anon)
        await FakeServer.quiet(for: 0.6)
        XCTAssertEqual(FakeServer.asked(save).count, 1)
        XCTAssertEqual(FakeServer.asked(save).first?.ifMatch, "\"0\"")
        XCTAssertEqual((sent()["home"] as? [String: Any])?["stops"] as? [String], home.stops)
        XCTAssertEqual(sent()["walkPace"] as? String, "fast")
        for line in [FakeServer.me, FakeServer.next, FakeServer.day, FakeServer.profile] {
            XCTAssertFalse(asked.contains(line), "\(line) during setup")
        }
        XCTAssertTrue(app.inSetup)
        XCTAssertEqual(TokenStore.read(), "new-token")
    }

    func testAFailureKeepsTheStepAndTheChoices() async {
        FakeServer.reply(anon, .init(status: 503, body: #"{"error":"terminus is busy"}"#))
        let setup = start()
        setup.edit { $0.walkPace = "slow" }
        setup.next()
        await FakeServer.until("it says so") { setup.accountFailure != nil }
        XCTAssertEqual(setup.accountFailure?.outdated, false)
        XCTAssertTrue(setup.accountFailure!.text.contains("Terminus is busy") || setup.accountFailure!.text.contains("terminus is busy"))
        XCTAssertEqual(setup.step, 1)
        XCTAssertEqual(setup.profile?.json["walkPace"] as? String, "slow")
        XCTAssertTrue(app.inSetup)
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(anon).count, 1, "no retry of its own")
        async let a = setup.haveAccount()
        async let b = setup.haveAccount()
        _ = await (a, b)
        XCTAssertEqual(FakeServer.asked(anon).count, 2, "two taps make one call")
    }

    func testTooOldToMakeAnAccount() async {
        FakeServer.reply(anon, .init(status: 426, body: "{}"))
        let setup = start()
        await FakeServer.until("it says so") { setup.accountFailure != nil }
        XCTAssertEqual(setup.accountFailure, .init(text: L("Update terminus to keep using it."), outdated: true))
        Outdated.served()
    }

    func testSkippingBeforeTheAccountWaitsForIt() async {
        FakeServer.hold(anon)
        let setup = start()
        setup.finish()
        XCTAssertTrue(setup.finishing)
        await FakeServer.whileHeld()
        XCTAssertTrue(app.inSetup)
        FakeServer.release(anon)
        await FakeServer.until("Now") { !app.inSetup }
        await FakeServer.until("the card") { app.plan != nil }
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(FakeServer.next).count, 1)
        XCTAssertEqual(FakeServer.asked(FakeServer.day).count, 1)
        XCTAssertEqual(sent()["seen"] as? [String], ["onboarding"])
    }

    func testALeaveWaitingForTheAccountSaysSoAndLocksTheRest() async {
        FakeServer.hold(anon)
        let setup = start()
        setup.slowAccount = .milliseconds(200)
        setup.edit { $0.walkPace = "fast" }
        setup.next()
        setup.finish(by: .skip)
        XCTAssertEqual(setup.leaving, .skip)
        XCTAssertNil(setup.slowToLeave, "a short wait shows nothing")
        XCTAssertFalse(setup.stillMakingAccount)
        setup.next()
        setup.back()
        setup.edit { $0.walkPace = "slow" }
        setup.finish()
        XCTAssertEqual(setup.step, 1)
        XCTAssertEqual(setup.profile?.json["walkPace"] as? String, "fast")
        XCTAssertEqual(setup.leaving, .skip)
        await FakeServer.until("it says what it waits for") { setup.stillMakingAccount }
        XCTAssertEqual(setup.slowToLeave, .skip)
        FakeServer.release(anon)
        await FakeServer.until("Now") { !app.inSetup }
        await FakeServer.quiet()
        XCTAssertNil(setup.slowToLeave)
        XCTAssertFalse(setup.stillMakingAccount)
        XCTAssertEqual(asked.filter { $0 == anon }.count, 1)
        XCTAssertEqual(FakeServer.asked(FakeServer.next).count, 1, "setup ends once")
    }

    func testAQuickLeaveNeverSaysSoWhileTheFirstCardIsOut() async {
        FakeServer.hold(FakeServer.next)
        let setup = start()
        await FakeServer.until("the account") { self.app.token != nil }
        setup.leaveShows = .milliseconds(50)
        setup.finish()
        await FakeServer.until("Now") { !self.app.inSetup }
        try? await Task.sleep(for: .milliseconds(150))
        XCTAssertTrue(setup.finishing, "still asking for the card")
        XCTAssertNil(setup.slowToLeave)
        FakeServer.release(FakeServer.next)
        await FakeServer.until("the card") { self.app.plan != nil }
        await FakeServer.quiet()
    }

    func testALeaveThatFailsGivesTheStepsBack() async {
        FakeServer.hold(anon)
        FakeServer.reply(anon, .init(status: 503, body: #"{"error":"terminus is busy"}"#))
        let setup = start()
        setup.slowAccount = .milliseconds(100)
        setup.edit { $0.walkPace = "fast" }
        setup.next()
        setup.finish()
        await FakeServer.until("it says what it waits for") { setup.stillMakingAccount }
        FakeServer.release(anon)
        await FakeServer.until("it failed") { setup.accountFailure != nil && !setup.finishing }
        XCTAssertFalse(setup.stillMakingAccount)
        XCTAssertEqual(setup.profile?.json["walkPace"] as? String, "fast")
        XCTAssertTrue(app.inSetup)
        setup.edit { $0.walkPace = "slow" }
        setup.next()
        XCTAssertEqual(setup.profile?.json["walkPace"] as? String, "slow")
        XCTAssertEqual(setup.step, 2)
    }

    func testAnImportWaitingForTheAccountSaysWhatItWaitsFor() async {
        FakeServer.hold(anon)
        let setup = start()
        setup.slowAccount = .milliseconds(100)
        setup.link = "https://nusmods.com/timetable/sem-1/share?CS1010=LEC:1"
        let done = Task { await setup.importTimetable() }
        await FakeServer.until("it says what it waits for") { setup.stillMakingAccount }
        XCTAssertNil(setup.leaving)
        FakeServer.release(anon)
        _ = await done.value
        XCTAssertFalse(setup.stillMakingAccount)
    }

    func testWithNothingElseToSaveTheCardGoesWithTheMark() async {
        let setup = start()
        await FakeServer.quiet(for: 0.6)
        for line in [save, FakeServer.next] { FakeServer.hold(line) }
        FakeServer.forget()
        setup.finish()
        await FakeServer.until("the save, the card and the list are asked for together") {
            Set(asked).isSuperset(of: [save, FakeServer.next, FakeServer.day])
        }
        XCTAssertNil(app.plan)
        FakeServer.release(FakeServer.next)
        await FakeServer.until("the card while the save is held") { app.plan != nil }
        XCTAssertEqual(FakeServer.waiting(save), 1)
        FakeServer.release(save)
    }

    func testAnUnsavedChoiceIsSavedBeforeTheCardIsAskedFor() async {
        let setup = start()
        await FakeServer.quiet(for: 0.6)
        FakeServer.hold(save)
        FakeServer.forget()
        setup.edit { $0.walkPace = "fast" }
        setup.finish()
        await FakeServer.until("Now shows at once") { !app.inSetup }
        let poll = Task { await app.load() }
        await FakeServer.whileHeld()
        XCTAssertFalse(asked.contains(FakeServer.next))
        guard case .checking = NowShows.of(app, now: ServerClock.now) else { return XCTFail("not the skeleton") }
        FakeServer.release(save)
        await poll.value
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(FakeServer.next).count, 1)
    }

    func testAFailedSaveIsSaidOnNowAndTheCardStillComes() async {
        let setup = start()
        await FakeServer.quiet(for: 0.6)
        FakeServer.reply(save, .init(status: 500, body: #"{"error":"no"}"#))
        setup.edit { $0.walkPace = "fast" }
        setup.finish()
        await FakeServer.until("the card") { app.plan != nil }
        XCTAssertNotNil(app.note)
    }

    func testARefreshLeftFromTheLastAccountAsksForNoCardDuringSetup() async {
        _ = start()
        await FakeServer.until("the account") { app.paired }
        let left = Task { await app.poll() }
        defer { left.cancel() }
        await FakeServer.quiet(for: 0.6)
        XCTAssertTrue(app.inSetup)
        XCTAssertFalse(asked.contains(FakeServer.next))
        XCTAssertNil(app.plan)
    }

    func testImportingWaitsForTheAccount() async {
        FakeServer.hold(anon)
        let setup = start()
        setup.link = "https://nusmods.com/timetable/sem-1/share?CS1010=LEC:1"
        let done = Task { await setup.importTimetable() }
        await FakeServer.until("importing") { setup.importing }
        await FakeServer.whileHeld()
        XCTAssertEqual(asked, [anon])
        FakeServer.release(anon)
        _ = await done.value
        XCTAssertEqual(FakeServer.asked.filter { $0.contains("/import") || $0.contains("/timetable") }.count, 1)
    }

    func testAReplyForASetupThatIsOverSignsNobodyIn() async {
        FakeServer.hold(anon)
        _ = start()
        await FakeServer.until("asked") { asked == [anon] }
        app.clearLocal()
        FakeServer.release(anon)
        await FakeServer.quiet()
        XCTAssertFalse(app.paired)
        XCTAssertNil(TokenStore.read())
    }

    func testAPairingLinkWorksAfterTheAccountFailed() async {
        FakeServer.reply(anon, .init(status: 503, body: "{}"))
        FakeServer.reply("POST /api/pair/check", .init(body: #"{"account":"b@u.nus.edu"}"#))
        FakeServer.reply("POST /api/pair", .init(body: #"{"token":"paired-token"}"#))
        let setup = start()
        setup.edit { $0.walkPace = "fast" }
        await FakeServer.until("it failed") { setup.accountFailure != nil }
        WelcomeModel.shared.checkPairLink("ABC234")
        await FakeServer.until("the question") { WelcomeModel.shared.pendingPair != nil }
        WelcomeModel.shared.pair("ABC234")
        await FakeServer.until("paired") { TokenStore.read() == "paired-token" }
        await FakeServer.quiet(for: 0.6)
        XCTAssertNil(app.starting)
        XCTAssertEqual(FakeServer.asked(save).count, 0, "the choices were the other account's")
    }

    func testAPairingLinkThatFailsInSetupSaysWhy() async {
        FakeServer.reply(anon, .init(status: 503, body: "{}"))
        FakeServer.reply("POST /api/pair/check", .init(status: 404, body: #"{"error":"no such code"}"#))
        let setup = start()
        await FakeServer.until("it failed") { setup.accountFailure != nil }
        WelcomeModel.shared.checkPairLink("ABC234")
        await FakeServer.until("it says why") { WelcomeModel.shared.pairError != nil }
        WelcomeModel.shared.pairError = nil
    }

    func testClosedBeforeTheReplyStartsOver() async {
        FakeServer.hold(anon)
        _ = start()
        let reopened = AppModel()
        XCTAssertFalse(reopened.inSetup)
        XCTAssertFalse(reopened.paired)
        XCTAssertNil(TokenStore.read())
    }
}
