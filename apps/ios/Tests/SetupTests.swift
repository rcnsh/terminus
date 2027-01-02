import XCTest

@testable import Terminus

private let anon = "POST /api/auth/anon"
private let save = "PUT /api/me/profile"
private let read = "GET /api/me/profile"
private let link = "https://nusmods.com/timetable/sem-1/share?CS2030=LEC:1"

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

    func testBackAndResumeShareOneCreationAndRememberWelcomeForItsToken() async {
        FakeServer.hold(anon)
        let setup = start()
        setup.back()
        XCTAssertTrue(app.setupPaused)
        XCTAssertFalse(app.hasSetupAnswers)
        XCTAssertTrue(start() === setup)
        setup.setHomeStops(["PGP"])
        setup.back()
        XCTAssertTrue(app.hasSetupAnswers)
        FakeServer.reply(save, .init(body: #"{"home":{"stops":["PGP"]}}"#))
        FakeServer.release(anon)
        await FakeServer.until("saved") { !FakeServer.asked(save).isEmpty }
        XCTAssertTrue(app.setupPaused)
        let reopened = AppModel()
        XCTAssertTrue(reopened.setupPaused)
        XCTAssertTrue(reopened.hasSetupAnswers)
        XCTAssertTrue(start() === setup)
        XCTAssertEqual(setup.homeStops, ["PGP"])
        XCTAssertFalse(app.setupPaused)
        XCTAssertEqual(FakeServer.asked(anon).count, 1)
        setup.back()
        app.signedIn(token: "other", needsSetup: true)
        XCTAssertEqual(AppModel().savedStep, 0)
        XCTAssertNil(app.starting)
    }

    func testAChoiceRefusedWhileWelcomeShowsIsKeptAndSentOnResume() async {
        let setup = start()
        await FakeServer.quiet(for: 0.6)
        FakeServer.forget()
        FakeServer.hold(save)
        FakeServer.reply(save, .init(status: 400))
        setup.setHomeStops(["PGP"])
        setup.back()
        await FakeServer.until("the save is out") { FakeServer.waiting(save) == 1 }
        FakeServer.release(save)
        await FakeServer.until("it failed") { setup.message != nil }
        XCTAssertEqual(setup.homeStops, ["PGP"])
        XCTAssertTrue(app.hasSetupAnswers)
        FakeServer.reply(save, .init(body: #"{"home":{"stops":["PGP"]}}"#))
        XCTAssertTrue(start() === setup)
        await FakeServer.until("sent again") { FakeServer.asked(save).count == 2 }
        XCTAssertEqual((sent(1)["home"] as? [String: Any])?["stops"] as? [String], ["PGP"])
    }

    func testAHomeChosenInSetupStaysThroughAFailedSaveAndIsSentAgain() async {
        let setup = start()
        await FakeServer.quiet(for: 0.6)
        FakeServer.forget()
        FakeServer.reply(save, .init(status: 503))
        setup.setHomeStops(["PGP"])
        await FakeServer.until("it failed") { setup.message != nil }
        XCTAssertEqual(setup.homeStops, ["PGP"])
        FakeServer.reply(save, .init(body: #"{"home":{"stops":["PGP"]}}"#))
        let before = FakeServer.asked(save).count
        setup.next()
        await FakeServer.until("sent again") { FakeServer.asked(save).count == before + 1 }
        XCTAssertEqual((sent(before)["home"] as? [String: Any])?["stops"] as? [String], ["PGP"])
        await FakeServer.until("saved") { setup.message == nil }
        XCTAssertEqual(setup.homeStops, ["PGP"])
    }

    private func choosingAHome(then press: (OnboardingModel) -> Void) async -> OnboardingModel {
        let setup = start()
        await FakeServer.quiet(for: 0.6)
        FakeServer.forget()
        FakeServer.hold(save)
        FakeServer.reply(save, .init(status: 503))
        setup.setHomeStops(["PGP"])
        await FakeServer.until("the home is out") { FakeServer.waiting(save) == 1 }
        press(setup)
        FakeServer.release(save, nth: 0)
        await FakeServer.until("sent once more") { FakeServer.waiting(save) == 1 && FakeServer.asked(save).count == 2 }
        XCTAssertEqual((sent(1)["home"] as? [String: Any])?["stops"] as? [String], ["PGP"])
        XCTAssertNil(setup.message)
        return setup
    }

    func testContinueOrBackBeforeTheSaveFailsSendsTheHomeOnceMore() async {
        for press in [{ $0.next() }, { $0.back() }] as [(OnboardingModel) -> Void] {
            let setup = await choosingAHome(then: press)
            FakeServer.release(save)
            await FakeServer.until("the second failure is said") { setup.message != nil }
            await FakeServer.quiet(for: 0.6)
            XCTAssertEqual(FakeServer.asked(save).count, 2)
            XCTAssertEqual(setup.homeStops, ["PGP"])
            app.clearLocal()
        }
    }

    func testOnceAHomeIsSavedContinueBackAndPickingItAgainLeaveAnotherDevicesNewerOne() async throws {
        let campus = try JSONDecoder().decode(Campus.self, from: XCTUnwrap(SetupFiles.campus(zh: false)).data)
        let residence = try XCTUnwrap(campus.residences.first { $0.code == "PGP" })
        for choose in [{ $0.setFirstHomeStop("KR-MRT") }, { $0.setResidence(residence) }] as [(OnboardingModel) -> Void] {
            let setup = start()
            await FakeServer.quiet(for: 0.6)
            FakeServer.forget()
            FakeServer.hold(save)
            choose(setup)
            await FakeServer.until("the home is out") { FakeServer.waiting(save) == 1 }
            let body = try XCTUnwrap(FakeServer.asked(save).first?.body)
            FakeServer.reply(save, .init(body: body, headers: ["etag": "\"1\""]))
            FakeServer.release(save, nth: 0)
            await FakeServer.quiet(for: 0.6)
            setup.next()
            setup.back()
            choose(setup)
            await FakeServer.quiet(for: 0.6)
            XCTAssertEqual(FakeServer.asked(save).count, 1)
            FakeServer.reply(
                read, .init(body: #"{"home":{"stops":["COM3"],"residence":null},"homeWalkMin":11}"#, headers: ["etag": "\"9\""]))
            FakeServer.reply(save, .init(status: 412))
            setup.setHomeWalk(9)
            setup.next()
            await FakeServer.until("the walk is out") { FakeServer.waiting(save) == 1 }
            FakeServer.release(save, nth: 0)
            await FakeServer.until("it goes again on the newer profile") { FakeServer.asked(save).count == 3 }
            XCTAssertEqual((sent(2)["home"] as? [String: Any])?["stops"] as? [String], ["COM3"])
            XCTAssertEqual(sent(2)["homeWalkMin"] as? Int, 9)
            FakeServer.reply(save, .init(body: try XCTUnwrap(FakeServer.asked(save).last?.body)))
            FakeServer.release(save)
            await FakeServer.quiet(for: 0.6)
            XCTAssertEqual(setup.homeStops, ["COM3"])
            app.clearLocal()
        }
    }

    private func pickingPGPAgainAfterANewWalk(_ pick: @escaping (Campus.Residence) -> Void, walk: @escaping () -> Void) async throws {
        let campus = try JSONDecoder().decode(Campus.self, from: XCTUnwrap(SetupFiles.campus(zh: false)).data)
        let residence = try XCTUnwrap(campus.residences.first { $0.code == "PGP" })
        let pgp = #"{"stops":["PGPR","PGP"],"residence":"PGP"}"#
        FakeServer.forget()
        for (minutes, press) in [(residence.walkMin, { pick(residence) }), (9, walk)] {
            FakeServer.reply(save, .init(body: #"{"home":\#(pgp),"homeWalkMin":\#(minutes)}"#, headers: ["etag": "\"1\""]))
            press()
            await FakeServer.quiet(for: 0.8)
        }
        XCTAssertEqual(FakeServer.asked(save).count, 2)
        let newer = #"{"home":{"stops":["COM3"],"residence":null},"homeWalkMin":11}"#
        FakeServer.reply(read, .init(body: newer, headers: ["etag": "\"9\""]))
        FakeServer.reply(save, .init(status: 412))
        pick(residence)
        await FakeServer.until("it goes again on the newer profile") { FakeServer.asked(save).count >= 4 }
        XCTAssertEqual((sent(3)["home"] as? [String: Any])?["stops"] as? [String], ["COM3"])
        XCTAssertEqual(sent(3)["homeWalkMin"] as? Int, residence.walkMin)
    }

    func testInSetupAResidencePickedAgainAfterANewWalkDoesNotCarryTheHome() async throws {
        let setup = start()
        await FakeServer.quiet(for: 0.6)
        try await pickingPGPAgainAfterANewWalk({ setup.setResidence($0) }, walk: { setup.setHomeWalk(9) })
    }

    func testInSettingsAResidencePickedAgainAfterANewWalkDoesNotCarryTheHome() async throws {
        await FakeServer.signIn()
        let settings = SettingsModel.shared
        await settings.refresh()
        XCTAssertNotNil(settings.profile)
        try await pickingPGPAgainAfterANewWalk({ settings.setResidence($0) }, walk: { settings.edit { $0.homeWalkMin = 9 } })
    }

    func testFinishingBeforeTheSaveFailsSendsTheHomeOnceMoreWithTheMark() async {
        _ = await choosingAHome { $0.finish() }
        XCTAssertFalse(app.inSetup)
        XCTAssertEqual(sent(1)["seen"] as? [String], ["onboarding"])
        XCTAssertNil(app.note)
        FakeServer.release(save)
        await FakeServer.until("the second failure is said on Now") { app.note != nil }
        await FakeServer.quiet(for: 0.6)
        XCTAssertEqual(FakeServer.asked(save).count, 2)
    }

    func testImportPressedBeforeTheSaveFailsSendsTheHomeOnceMoreAndThenReadsTheLink() async {
        let setup = await choosingAHome { setup in
            setup.link = link
            Task { await setup.importTimetable() }
        }
        XCTAssertEqual(FakeServer.asked(FakeServer.previewImport), [])
        FakeServer.release(save)
        await FakeServer.until("the link is read") { !FakeServer.asked(FakeServer.previewImport).isEmpty }
        await FakeServer.quiet()
        XCTAssertEqual(setup.homeStops, ["PGP"])
    }

    func testLeavingSetupWithAHomeThatWaitsAndAnImportBeingSavedSavesBothInOrder() async {
        let apply = FakeServer.applyImport
        let classes = #""trips":[{"day":1,"arriveByMin":600,"to":"COM3","label":"CS2030","venue":"COM3"}]"#
        for (asks, lands) in [(false, true), (false, false), (true, true), (true, false)] {
            let why = "asks: \(asks), lands: \(lands)"
            FakeServer.reply(FakeServer.previewImport, asks ? .previewThatReplaces : .previewThatAdds())
            FakeServer.reply(
                apply,
                lands
                    ? .init(body: #"{"profile":{\#(classes)},"term":"Semester 1","needsReimport":false}"#, headers: ["etag": "\"p2\""])
                    : .init(status: 502, body: #"{"error":"NUSMods did not answer"}"#))
            let setup = start()
            await FakeServer.quiet(for: 0.6)
            FakeServer.reply(save, .init(status: 503))
            setup.setHomeStops(["PGP"])
            setup.next()
            await FakeServer.until("the home failed") { setup.message != nil }
            await FakeServer.quiet()
            FakeServer.hold(apply)
            setup.link = link
            var importing = Task { await setup.importTimetable() }
            if asks {
                await FakeServer.until("the question") { setup.importer.review != nil }
                XCTAssertEqual(setup.homeStops, ["PGP"], why)
                XCTAssertNotNil(setup.message, why)
                importing = Task { await setup.importer.confirm() }
            }
            await FakeServer.until("the import is being saved") { FakeServer.waiting(apply) == 1 }
            FakeServer.forget()
            setup.finish()
            await FakeServer.whileHeld()
            XCTAssertEqual(FakeServer.asked(save), [], "\(why): the home waits for the import")
            FakeServer.reply(save, .init(body: #"{"home":{"stops":["PGP"]},\#(classes)}"#, headers: ["etag": "\"p3\""]))
            FakeServer.release(apply)
            await importing.value
            await FakeServer.until("the home is saved") { !FakeServer.asked(save).isEmpty && setup.message == nil }
            await FakeServer.until("no longer leaving") { setup.leaving == nil }
            await FakeServer.quiet()
            XCTAssertEqual((sent()["home"] as? [String: Any])?["stops"] as? [String], ["PGP"], why)
            XCTAssertEqual(app.inSetup, !lands, why)
            if lands {
                XCTAssertEqual(FakeServer.asked(save).first?.ifMatch, "\"p2\"", why)
                XCTAssertEqual((sent()["trips"] as? [[String: Any]])?.compactMap { $0["label"] as? String }, ["CS2030"], why)
                XCTAssertNil(app.note, why)
            } else {
                XCTAssertEqual(asks ? setup.importer.review?.error : setup.importer.error, "NUSMods did not answer.", why)
            }
            app.clearLocal()
            await FakeServer.quiet()
        }
    }

    func testAChoiceRefusedDuringSetupDoesNotHoldUpTheMarkThatItIsDone() async {
        let setup = start()
        await FakeServer.quiet(for: 0.6)
        FakeServer.forget()
        FakeServer.hold(save)
        FakeServer.reply(save, .init(status: 400))
        setup.setHomeStops(["PGP"])
        setup.next()
        await FakeServer.until("the choice is out") { FakeServer.waiting(save) == 1 }
        setup.finish()
        await FakeServer.until("Now") { !app.inSetup }
        FakeServer.release(save)
        await FakeServer.until("the mark goes by itself") { FakeServer.asked(save).count == 2 }
        XCTAssertNil((sent(1)["home"] as? [String: Any])?["stops"] as? [String])
        XCTAssertEqual(sent(1)["seen"] as? [String], ["onboarding"])
    }

    func testALanguageChosenOnWelcomeReachesTheSetupAndAsksForNoCard() async {
        let was = Prefs.shared.lang
        defer { Prefs.shared.lang = was }
        Prefs.shared.lang = "en"
        FakeServer.reply(save, .init(body: #"{"lang":"en"}"#))
        let setup = start()
        await FakeServer.until("the first language is saved") { FakeServer.asked(save).count == 1 }
        await FakeServer.quiet()
        setup.back()
        FakeServer.forget()
        Prefs.shared.lang = "zh"
        await FakeServer.quiet(for: 0.3)
        XCTAssertFalse(asked.contains(FakeServer.next), "a card during setup")
        XCTAssertTrue(start() === setup)
        await FakeServer.until("the new language is saved") { !FakeServer.asked(save).isEmpty }
        await FakeServer.quiet()
        XCTAssertEqual(sent()["lang"] as? String, "zh")
    }

    func testAnswersNotYetLoadedAfterARestartStillCount() async {
        FakeServer.reply(save, .init(body: #"{"home":{"stops":["PGP"]}}"#))
        let setup = start()
        setup.setHomeStops(["PGP"])
        await FakeServer.until("saved") { app.paired && !FakeServer.asked(save).isEmpty }
        await FakeServer.quiet()
        let closedInSetup = AppModel()
        XCTAssertTrue(closedInSetup.setupPaused)
        XCTAssertTrue(closedInSetup.hasSetupAnswers)
        closedInSetup.startSetup()
        XCTAssertFalse(closedInSetup.setupPaused)
        closedInSetup.trackSetup(OnboardingModel())
        XCTAssertTrue(closedInSetup.hasSetupAnswers)
        setup.back()
        let closedOnWelcome = AppModel()
        XCTAssertTrue(closedOnWelcome.setupPaused)
        closedOnWelcome.startSetup()
        let unloaded = OnboardingModel()
        closedOnWelcome.trackSetup(unloaded)
        XCTAssertTrue(closedOnWelcome.hasSetupAnswers)
        closedOnWelcome.pauseSetup(unloaded)
        XCTAssertTrue(AppModel().hasSetupAnswers)
        FakeServer.reply(FakeServer.profile, .init(body: #"{"pinnedStops":[]}"#))
        await unloaded.load()
        XCTAssertFalse(closedOnWelcome.hasSetupAnswers)
    }

    func testClosingBeforeAnyAnswerOffersToGetStarted() async {
        let setup = start()
        await FakeServer.until("the account") { app.paired }
        XCTAssertFalse(app.setupPaused)
        let reopened = AppModel()
        XCTAssertTrue(reopened.setupPaused)
        XCTAssertFalse(reopened.hasSetupAnswers)
        setup.setHomeStops(["PGP"])
        app.rememberSetup()
        XCTAssertTrue(AppModel().hasSetupAnswers)
    }

    func testResumingAfterAColdLaunchReturnsToTheStepLeft() async {
        let setup = start()
        await FakeServer.until("the account") { app.paired }
        setup.next()
        app.rememberSetup()
        let reopened = AppModel()
        XCTAssertTrue(reopened.setupPaused)
        XCTAssertFalse(reopened.hasSetupAnswers)
        XCTAssertTrue(reopened.resumesSetup, "past the first step with nothing chosen")
        XCTAssertEqual(OnboardingModel(at: reopened.savedStep).step, 1)
        XCTAssertEqual(OnboardingModel(at: 9).step, OnboardingModel.steps - 1)
        setup.back()
        app.rememberSetup()
        XCTAssertFalse(AppModel().resumesSetup)
        setup.next()
        app.rememberSetup()
        setup.finish(by: .skip)
        await FakeServer.until("Now") { !app.inSetup }
        XCTAssertEqual(app.savedStep, 0)
        app.signedIn(token: "new-token", needsSetup: true)
        XCTAssertEqual(AppModel().savedStep, 0)
    }

    func testResumingPastTheFirstStepTimesNoFirstStep() async {
        let setup = start()
        await FakeServer.until("the account") { app.paired }
        setup.next()
        app.pauseSetup(setup)
        Timings.dropAll()
        WelcomeModel.shared.start()
        XCTAssertFalse(app.setupPaused)
        XCTAssertFalse(Timings.waiting(.getStarted))
        XCTAssertFalse(Timings.waiting(.setupQuestion))
        setup.back()
        setup.back()
        WelcomeModel.shared.start()
        XCTAssertTrue(Timings.waiting(.getStarted))
        Timings.dropAll()
    }

    func testAStepTakenBeforeTheAccountIsMadeIsKeptOnceItIs() async {
        FakeServer.hold(anon)
        let setup = start()
        setup.next()
        app.rememberSetup()
        XCTAssertEqual(app.savedStep, 0)
        FakeServer.release(anon)
        await FakeServer.until("the account") { app.paired }
        XCTAssertEqual(AppModel().savedStep, 1)
    }

    func testAPairedPhoneStillInSetupReopensOnWelcomeToResume() async {
        app.signedIn(token: "other", needsSetup: true)
        let reopened = AppModel()
        XCTAssertTrue(reopened.inSetup)
        XCTAssertTrue(reopened.setupPaused)
        XCTAssertTrue(reopened.resumesSetup)
        XCTAssertEqual(reopened.savedStep, 0)
    }

    func testAPauseIsNotKeptForAnotherToken() async {
        let setup = start()
        await FakeServer.until("the account") { app.paired }
        setup.back()
        XCTAssertTrue(AppModel().setupPaused)
        XCTAssertTrue(TokenStore.save("other"))
        XCTAssertFalse(AppModel().setupPaused)
    }

    func testAStepIsNotKeptForAnotherToken() async {
        let setup = start()
        await FakeServer.until("the account") { app.paired }
        setup.setHomeStops(["PGP"])
        setup.next()
        app.rememberSetup()
        XCTAssertEqual(AppModel().savedStep, 1)
        XCTAssertTrue(TokenStore.save("other"))
        AppModel().needsSetup = true
        let reopened = AppModel()
        XCTAssertTrue(reopened.setupPaused)
        XCTAssertEqual(reopened.savedStep, 0)
    }

    func testAnAccountMadeAfterAnotherSignInIsOnlyEnded() async {
        FakeServer.hold(anon)
        let setup = start()
        setup.setHomeStops(["PGP"])
        setup.back()
        await FakeServer.until("asked") { FakeServer.waiting(anon) == 1 }
        app.signedIn(token: "other")
        FakeServer.release(anon)
        await FakeServer.until("ended") { !FakeServer.asked(with: "new-token").isEmpty }
        XCTAssertEqual(FakeServer.asked(with: "new-token"), ["POST /api/auth/logout"])
        XCTAssertEqual(TokenStore.read(), "other")
        XCTAssertFalse(app.inSetup)
        XCTAssertFalse(app.setupPaused)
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
        await FakeServer.until("importing") { setup.importer.isImporting }
        await FakeServer.whileHeld()
        XCTAssertEqual(asked, [anon])
        FakeServer.release(anon)
        _ = await done.value
        XCTAssertEqual(FakeServer.asked.filter { $0.contains("/import") }, [FakeServer.previewImport, FakeServer.applyImport])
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
        FakeServer.reply("POST /api/pair/check", .init(body: #"{"name":"Phone of B","platform":"ios","paired":false}"#))
        FakeServer.reply("POST /api/pair", .init(body: #"{"activate":true,"token":"paired-token"}"#))
        let setup = start()
        setup.edit { $0.walkPace = "fast" }
        await FakeServer.until("it failed") { setup.accountFailure != nil }
        WelcomeModel.shared.check("ABC234")
        await FakeServer.until("the question") { WelcomeModel.shared.question != nil }
        WelcomeModel.shared.pair(WelcomeModel.shared.question!)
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
        WelcomeModel.shared.check("ABC234")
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
