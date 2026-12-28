import XCTest

@testable import Terminus

private let anon = "POST /api/auth/anon"
private let save = "PUT /api/me/profile"
private let signal = "POST /api/me/signal"
private let unregister = "DELETE /api/me/push"
private let (first, second) = ("first-token", "second-token")

@MainActor final class AccountSwitchTests: XCTestCase {
    private let app = AppModel.shared
    private let real = Locator.shared
    private var gps = FakeManager()

    override func setUp() async throws {
        app.clearLocal()
        await CampusStore.shared.readKept()
        FakeServer.start(replies(place: "Home of A", trip: "trip-of-a"))
        gps = FakeManager()
        gps.held = fix()
        Locator.shared = Locator(manager: gps, grace: .milliseconds(400), longest: .milliseconds(1_500))
    }

    override func tearDown() async throws {
        for line in [anon, save, signal, FakeServer.next, FakeServer.day] { FakeServer.release(line) }
        Locator.shared = real
        await FakeServer.signOut()
        Shared.defaults.removeObject(forKey: "push.sent")
    }

    private func replies(place: String, trip: String) -> [String: FakeServer.Reply] {
        var all = FakeServer.account
        let today = OfflineDay.sgtDate(ServerClock.now)
        all[FakeServer.next] = .init(
            body: #"{"label":"\#(place)","mode":"trip","places":[{"key":"home","label":"\#(place)"}]}"#)
        all[FakeServer.day] = .init(
            body:
                #"{"date":"\#(today)","items":[{"kind":"class","key":"\#(trip)","label":"\#(place)","title":"\#(place)","status":"later","startsAt":"\#(today)T23:00:00+08:00"}]}"#
        )
        all.merge(FakeServer.newAccount(first)) { $1 }
        return all
    }

    private func signInAsFirst() async {
        await FakeServer.untilNowIsUp { app.signedIn(token: first, anonymous: true) }
        await FakeServer.until("the first account is on screen") { app.plan != nil && app.day != nil && !app.loading }
        await FakeServer.quiet()
    }

    private func signInAsSecond(needsSetup: Bool = false) {
        app.signedIn(token: second, anonymous: false, email: "b@u.nus.edu", needsSetup: needsSetup)
    }

    private func assertNothingSentAsFirstOrFromIt(_ why: String, line: UInt = #line) {
        XCTAssertEqual(FakeServer.asked(with: first).filter { $0 != unregister }, [], why, line: line)
        XCTAssertFalse(FakeServer.bodies.contains { $0.contains("trip-of-a") || $0.contains("fast") }, why, line: line)
    }

    func testNothingOfTheFirstAccountIsOnScreenOrKept() async {
        await signInAsFirst()
        XCTAssertEqual(app.places.map(\.label), ["Home of A"])
        XCTAssertNotNil(app.updatedAt)
        FakeServer.hold(FakeServer.next)
        FakeServer.hold(FakeServer.day)
        signInAsSecond()
        XCTAssertNil(app.plan)
        XCTAssertNil(app.day)
        XCTAssertTrue(app.places.isEmpty, "the chips")
        XCTAssertNil(app.updatedAt, "the time the first card came")
        XCTAssertNil(NearbyTabModel.shared.stops)
        XCTAssertNil(Shared.lastAnswer)
        XCTAssertNil(Shared.lastDay)
        XCTAssertNil(WidgetStore.location)
    }

    func testTheNextAccountOpensOnItsPlanNotOnTheFirstsChip() async {
        await signInAsFirst()
        app.select(.place(key: "home"))
        await FakeServer.quiet()
        app.clearLocal()
        XCTAssertEqual(app.target, .plan)
    }

    func testARemovedTripCannotBePutBackIntoTheOtherAccount() async throws {
        await signInAsFirst()
        app.removeFromToday(try XCTUnwrap(app.day?.items.first))
        await FakeServer.quiet()
        XCTAssertNotNil(app.removed)
        signInAsSecond()
        XCTAssertNil(app.removed)
        await FakeServer.quiet()
        FakeServer.forget()
        app.undoRemove()
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(signal).count, 0)
    }

    func testAStepSendsTheAgedAccuracyOfThePlace() async throws {
        await signInAsFirst()
        gps.held = fix(acc: 100, ago: 20)
        let line = "POST /api/me/step"
        FakeServer.reply(line, .init(body: #"{"label":"D2","mode":"trip","places":[]}"#))
        let s = try JSONDecoder().decode(
            Step.self, from: Data(#"{"trip":"a","moved":false,"earlierLabel":"","laterLabel":"","bestLabel":""}"#.utf8))
        app.step(s, to: nil, dir: "later")
        await FakeServer.until("the step is sent") { FakeServer.asked(line).count == 1 }
        await FakeServer.quiet()
        let body = try XCTUnwrap(FakeServer.asked(line).first?.body)
        let sent = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any])
        XCTAssertEqual(try XCTUnwrap(sent["acc"] as? Double), 126, accuracy: 10)
    }

    func testAPollWaitingForAFixSendsNothingAsTheFirst() async {
        await signInAsFirst()
        gps.held = nil
        let poll = Task { await app.load(waiting: false) }
        await FakeServer.until("looking") { gps.asked == 1 }
        FakeServer.forget()
        app.signedIn(token: second, anonymous: false, email: "b@u.nus.edu", needsSetup: true)
        gps.arrive(fix())
        await poll.value
        await FakeServer.quiet()
        assertNothingSentAsFirstOrFromIt("the poll went with its account")
        XCTAssertNil(app.plan)
    }

    func testASecondRequestWaitingForAFixSendsNothingAsTheFirst() async {
        gps.held = nil
        Locator.shared = Locator(manager: gps, grace: .milliseconds(400), longest: .seconds(30))
        await FakeServer.untilNowIsUp { app.signedIn(token: first, anonymous: true) }
        await FakeServer.until("looking") { app.finding && app.plan != nil }
        await FakeServer.quiet(for: 0.3)
        XCTAssertTrue(app.finding)
        FakeServer.forget()
        app.signedIn(token: second, anonymous: false, email: "b@u.nus.edu", needsSetup: true)
        XCTAssertFalse(app.finding)
        gps.arrive(fix())
        await FakeServer.quiet()
        assertNothingSentAsFirstOrFromIt("the second request went with its account")
        XCTAssertNil(app.plan)
        XCTAssertNil(app.day)
    }

    func testAnswersStillComingForTheFirstAreDropped() async {
        await signInAsFirst()
        FakeServer.hold(FakeServer.next)
        let late = Task { await app.load() }
        await FakeServer.until("asked") { FakeServer.asked(FakeServer.next).count == 2 }
        app.signedIn(token: second, anonymous: false, email: "b@u.nus.edu", needsSetup: true)
        FakeServer.release(FakeServer.next)
        await late.value
        await FakeServer.quiet()
        XCTAssertNil(app.plan)
        XCTAssertNil(Shared.lastAnswer)
    }

    func testSetupsUnsentChoicesDoNotReachTheOtherAccount() async {
        WelcomeModel.shared.start()
        let setup = app.starting!
        await FakeServer.until("the account") { app.paired }
        await FakeServer.quiet(for: 0.6)
        let shown = app.setupID
        setup.edit { $0.walkPace = "fast" }
        signInAsSecond(needsSetup: true)
        FakeServer.forget()
        XCTAssertNotEqual(app.setupID, shown, "a setup of its own")
        await FakeServer.quiet(for: 0.8)
        setup.edit { $0.walkPace = "slow" }
        setup.finish()
        await FakeServer.quiet(for: 0.8)
        XCTAssertEqual(FakeServer.asked(save).count, 0)
        XCTAssertTrue(app.inSetup, "the first setup's last button doesn't end the second's")
    }

    func testSetupsChoicesBehindASaveDoNotReachTheOtherAccount() async {
        WelcomeModel.shared.start()
        let setup = app.starting!
        await FakeServer.until("the account") { app.paired }
        await FakeServer.quiet(for: 0.6)
        FakeServer.hold(save)
        setup.edit { $0.walkPace = "fast" }
        await FakeServer.until("saving") { FakeServer.asked(save).count == 1 }
        setup.edit { $0.walkPace = "slow" }
        signInAsSecond(needsSetup: true)
        FakeServer.release(save)
        await FakeServer.quiet(for: 0.8)
        XCTAssertEqual(FakeServer.asked(save).map(\.token), [first])
    }

    func testAnAccountStillBeingMadeIsDroppedWithItsChoices() async {
        FakeServer.hold(anon)
        WelcomeModel.shared.start()
        let setup = app.starting!
        setup.edit { $0.walkPace = "fast" }
        await FakeServer.until("asked") { FakeServer.asked(anon).count == 1 }
        app.signedIn(token: second, anonymous: false, email: "b@u.nus.edu")
        XCTAssertFalse(app.inSetup)
        FakeServer.release(anon)
        setup.finish()
        await FakeServer.quiet(for: 0.8)
        XCTAssertEqual(TokenStore.read(), second)
        XCTAssertEqual(FakeServer.asked(save).count, 0)
        XCTAssertEqual(FakeServer.asked(anon).count, 1)
        XCTAssertFalse(app.anonymous)
    }

    func testTheSetupItselfIsKeptWhenItsAccountArrives() async {
        FakeServer.hold(anon)
        WelcomeModel.shared.start()
        let shown = app.setupID
        FakeServer.release(anon)
        await FakeServer.until("the account") { app.paired }
        XCTAssertEqual(app.setupID, shown)
        XCTAssertTrue(app.inSetup)
    }

    func testThePhoneStopsGettingTheFirstAccountsAlerts() async {
        await signInAsFirst()
        Shared.defaults.set(["sent"], forKey: "push.sent")
        FakeServer.forget()
        signInAsSecond()
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(unregister).map(\.token), [first])
    }

    private func assertNothingOfTheFirstIsLeft(_ why: String, line: UInt = #line) {
        XCTAssertNotEqual(app.plan?.label, "Home of A", why, line: line)
        XCTAssertNotEqual(app.day?.items.first?.key, "trip-of-a", why, line: line)
        XCTAssertFalse(app.places.map(\.label).contains("Home of A"), why, line: line)
        XCTAssertNotEqual(WidgetStore.plan()?.0.label, "Home of A", why, line: line)
        XCTAssertNotEqual(WidgetStore.day()?.items.first?.key, "trip-of-a", why, line: line)
        XCTAssertNil(NearbyTabModel.shared.stops, why, line: line)
    }

    func testATokenThatVanishesTakesItsAccountWithIt() async {
        await signInAsFirst()
        TokenStore.clear()
        await app.load(restart: true)
        XCTAssertFalse(app.paired)
        assertNothingOfTheFirstIsLeft("found by a request")
        XCTAssertNil(WidgetStore.location)
    }

    func testAVanishedTokenIsFoundWhenThePushComes() async {
        await signInAsFirst()
        TokenStore.clear()
        _ = await TripSync.refresh(force: true)
        XCTAssertFalse(app.paired)
        assertNothingOfTheFirstIsLeft("found in the background")
    }

    func testAReplacedTokenTakesTheFirstAccountWithIt() async {
        await signInAsFirst()
        TokenStore.save(second)
        FakeServer.forget()
        FakeServer.hold(FakeServer.next)
        FakeServer.hold(FakeServer.day)
        let load = Task { await app.load(restart: true) }
        await FakeServer.until("asked") { !FakeServer.asked(FakeServer.next).isEmpty }
        assertNothingOfTheFirstIsLeft("before the second account's card")
        assertNothingSentAsFirstOrFromIt("nor asked for")
        FakeServer.release(FakeServer.next)
        FakeServer.release(FakeServer.day)
        await load.value
    }

    func testATokenRefusedInTheBackgroundForgetsItsAccount() async {
        await signInAsFirst()
        FakeServer.reply(FakeServer.next, .init(status: 401, body: #"{"error":"unauthorized"}"#))
        _ = await TripSync.refresh(force: true)
        XCTAssertFalse(app.paired)
        XCTAssertNotNil(app.signedOutReason)
        assertNothingOfTheFirstIsLeft("refused")
    }

    func testTheReasonForASignOutFollowsTheLanguage() async {
        await signInAsFirst()
        let before = Prefs.shared.lang
        defer { Prefs.shared.lang = before }
        Prefs.shared.lang = "zh"
        app.rejected(first, reason: signedOutHere)
        let chinese = app.signedOutReason
        XCTAssertEqual(chinese, signedOutHere)
        Prefs.shared.lang = "en"
        XCTAssertEqual(app.signedOutReason, signedOutHere)
        XCTAssertNotEqual(app.signedOutReason, chinese)
    }

    func testATokenRefusedInAWidgetForgetsWhatIsKept() async {
        await signInAsFirst()
        FakeServer.reply(FakeServer.next, .init(status: 401, body: #"{"error":"unauthorized"}"#))
        _ = await WidgetStore.refreshPlan(force: true)
        XCTAssertNil(Shared.lastAnswer)
        XCTAssertNil(Shared.lastDay)
        XCTAssertNil(WidgetStore.location)
        XCTAssertEqual(WidgetStore.error, signedOutHere)
    }

    func testWhatIsKeptIsRefusedForAnotherToken() async {
        await signInAsFirst()
        XCTAssertNotNil(WidgetStore.plan())
        NearbyShared.keep(Data(#"{"stops":[]}"#.utf8), sentWith: first, placed: true)
        WidgetStore.save(.init(mode: "place:home", label: "Home of A"), "next.large")
        TokenStore.save(second)
        XCTAssertNil(WidgetStore.plan())
        XCTAssertNil(WidgetStore.day())
        XCTAssertNil(NearbyShared.stops())
        XCTAssertNil(WidgetStore.location)
        XCTAssertNil(WidgetStore.slot("next.large").label)
        let reopened = AppModel()
        XCTAssertNil(reopened.plan)
        XCTAssertNil(reopened.day)
        XCTAssertNil(reopened.email)
        XCTAssertTrue(reopened.places.isEmpty)
    }

    func testWhatIsKeptGoesWhenTheTokenDid() async {
        await signInAsFirst()
        let files = ["next.json", "day.json"].map { Shared.folder.appendingPathComponent($0).path }
        XCTAssertTrue(files.allSatisfy(FileManager.default.fileExists))
        TokenStore.clear()
        XCTAssertFalse(AppModel().paired)
        XCTAssertFalse(files.contains(where: FileManager.default.fileExists))
    }

    func testTheKeptMarkIsNotTheToken() async {
        await signInAsFirst()
        XCTAssertFalse("\(Shared.defaults.dictionaryRepresentation())".contains(first))
    }

    func testAButtonOnTheFirstsCardIsNotSentAsTheSecond() async throws {
        await signInAsFirst()
        let item = try XCTUnwrap(app.day?.items.first)
        TokenStore.save(second)
        FakeServer.forget()
        app.removeFromToday(item)
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(signal).count, 0)
        XCTAssertNil(app.removed)
    }

    func testTheListAndItsUndoStayWhenAButtonsListFails() async throws {
        await signInAsFirst()
        FakeServer.reply(signal, .init(body: #"{"label":"Home of A","mode":"trip","places":[]}"#))
        FakeServer.reply(FakeServer.day, .init(status: 503, body: "{}"))
        gps.held = fix(metresAway: 300)
        app.removeFromToday(try XCTUnwrap(app.day?.items.first))
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(signal).count, 1)
        XCTAssertNotNil(app.day)
        XCTAssertNotNil(app.removed)
        XCTAssertEqual(app.removed?.failed, false)
    }

    func testAReplacedTokenStopsTheFirstAccountsAlerts() async {
        await signInAsFirst()
        Shared.defaults.set(["sent"], forKey: "push.sent")
        FakeServer.forget()
        TokenStore.save(second)
        app.checkToken()
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(unregister).map(\.token), [first])
    }

    func testAnAlertFromBeforeTheSwitchSkipsNothing() async throws {
        await signInAsFirst()
        let shown = Date()
        await TripSync.skip(trip: "trip-of-a", shownAt: shown)
        XCTAssertEqual(FakeServer.asked(signal).map(\.token), [first])
        signInAsSecond()
        FakeServer.forget()
        await TripSync.skip(trip: "trip-of-a", shownAt: shown)
        XCTAssertEqual(FakeServer.asked(signal).count, 0)
        TokenStore.save(first)
        await TripSync.skip(trip: "trip-of-b", shownAt: Date())
        XCTAssertEqual(FakeServer.asked(signal).count, 0)
    }

    func testAnAlertFromAnotherDaySkipsNothing() async throws {
        await signInAsFirst()
        let shown = Date()
        await TripSync.skip(trip: "trip-of-a", shownAt: shown, now: ServerClock.now.addingTimeInterval(86_400))
        XCTAssertEqual(FakeServer.asked(signal).count, 0)
        await TripSync.skip(trip: "trip-of-a", shownAt: shown)
        XCTAssertEqual(FakeServer.asked(signal).count, 1)
    }

    func testAWidgetTakingTheNewTokenFirstLeavesNothingInTheApp() async throws {
        await signInAsFirst()
        app.select(.code("COM3", label: "COM3"))
        await FakeServer.quiet()
        XCTAssertEqual(app.added.count, 1)
        TokenStore.save(second)
        WidgetStore.keep(try NextAnswer.decode(Data(#"{"label":"Home of B","mode":"trip","places":[]}"#.utf8)))
        XCTAssertNil(WidgetStore.day())
        XCTAssertTrue(WidgetStore.added.isEmpty)
        let reopened = AppModel()
        XCTAssertNil(reopened.email)
        XCTAssertTrue(reopened.added.isEmpty)
    }

    func testAnAnswerKeptByAnOlderVersionStillOpens() async {
        await signInAsFirst()
        for k in ["kept.for", "account.for"] { Shared.defaults.removeObject(forKey: k) }
        XCTAssertEqual(AppModel().plan?.label, "Home of A")
        TokenStore.save(second)
        XCTAssertNil(AppModel().plan)
    }

    func testAChangeAfterSwitchingDuringAnImportIsSent() async {
        let line = "POST /api/me/import"
        await signInAsFirst()
        let settings = SettingsModel.shared
        settings.sharedLink = "https://nusmods.com/timetable/sem-1/share?A=1"
        FakeServer.hold(line)
        settings.importTimetable("https://nusmods.com/timetable/sem-1/share?A=1")
        await FakeServer.until("importing") { FakeServer.asked(line).count == 1 }
        signInAsSecond()
        XCTAssertFalse(settings.importing)
        XCTAssertNil(settings.sharedLink)
        await settings.refresh()
        await FakeServer.whileHeld()
        FakeServer.forget()
        settings.edit { $0.walkPace = "fast" }
        await FakeServer.until("the change is sent") { FakeServer.asked(save).count == 1 }
        XCTAssertEqual(FakeServer.asked(save).map(\.token), [second])
        FakeServer.hold(line)
        settings.importTimetable("https://nusmods.com/timetable/sem-1/share?B=1")
        await FakeServer.until("the second imports") { FakeServer.asked(line).count == 1 }
        XCTAssertTrue(settings.importing)
        FakeServer.release(line)
        await FakeServer.quiet()
        XCTAssertFalse(settings.importing)
        XCTAssertEqual(FakeServer.asked(line).map(\.token), [second])
    }
}
