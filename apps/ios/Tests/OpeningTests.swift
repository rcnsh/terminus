import CoreLocation
import XCTest

@testable import Terminus

private let (first, second) = ("first-token", "second-token")

@MainActor final class OpeningTests: XCTestCase {
    private let app = AppModel.shared
    private let real = Locator.shared
    private var gps = FakeManager()
    private var active: Task<Void, Never>?

    override func setUp() async throws {
        app.clearLocal()
        FakeServer.start(replies("A"))
        locate(at: fix(ago: 5))
        await FakeServer.untilNowIsUp { app.signedIn(token: first, anonymous: false, email: "a@u.nus.edu") }
        await FakeServer.until("the first card") { app.plan != nil && app.day != nil && !app.loading }
        await FakeServer.quiet()
        FakeServer.forget()
    }

    override func tearDown() async throws {
        active?.cancel()
        for line in [FakeServer.next, FakeServer.day] { FakeServer.release(line) }
        Locator.shared = real
        ServerClock.assume(skew: 0)
        KeptClock.forget()
        await FakeServer.signOut()
    }

    private func replies(_ name: String) -> [String: FakeServer.Reply] {
        var all = FakeServer.account
        let today = OfflineDay.sgtDate(ServerClock.now)
        all[FakeServer.next] = .init(body: #"{"label":"\#(name)","mode":"trip","places":[{"key":"home","label":"Home of \#(name)"}]}"#)
        all[FakeServer.day] = .init(
            body:
                #"{"date":"\#(today)","items":[{"kind":"class","key":"trip-\#(name)","label":"\#(name)","title":"\#(name)","status":"later","startsAt":"\#(today)T23:00:00+08:00"}]}"#
        )
        return all
    }

    private func answerAs(_ name: String) {
        for (line, reply) in replies(name) { FakeServer.reply(line, reply) }
    }

    private func locate(at place: CLLocation?) {
        gps = FakeManager()
        gps.held = place
        Locator.shared = Locator(manager: gps, grace: .milliseconds(150), longest: .seconds(5))
    }

    private func comeBack() {
        goAway()
        comeToFront()
    }

    private func comeToFront() { NotificationCenter.default.post(name: UIApplication.willEnterForegroundNotification, object: nil) }
    private func goAway() { NotificationCenter.default.post(name: UIApplication.didEnterBackgroundNotification, object: nil) }

    private func becomeActive() {
        active?.cancel()
        active = Task { await app.poll() }
    }

    private var cards: [FakeServer.Asked] { FakeServer.asked(FakeServer.next) }
    private var asked: [String] { FakeServer.asked.filter { $0 != FakeServer.push }.sorted() }

    private var cardsAndLists: [String] { asked.filter { [FakeServer.next, FakeServer.day].contains($0) } }

    private func openHeld() async {
        FakeServer.hold(FakeServer.next)
        comeBack()
        await FakeServer.until("asked for before the screen is active") { cards.count == 1 }
    }

    func testTheCardIsAskedForBeforeTheScreenIsActive() async {
        await openHeld()
        becomeActive()
        await FakeServer.whileHeld()
        FakeServer.release(FakeServer.next)
        await FakeServer.quiet()
        XCTAssertEqual(asked, [FakeServer.next], "the active screen takes the request already sent")
    }

    func testAReplyThatBeatsTheScreenIsNotAskedForAgain() async {
        comeBack()
        await FakeServer.quiet()
        becomeActive()
        await FakeServer.quiet()
        XCTAssertEqual(asked, [FakeServer.next])
    }

    func testAScreenActiveAgainWithNoOpeningAsksAsBefore() async {
        comeBack()
        becomeActive()
        await FakeServer.quiet()
        becomeActive()
        await FakeServer.quiet()
        XCTAssertEqual(asked, [FakeServer.next, FakeServer.next])
    }

    func testALaunchAsksOnceItIsActiveAsBefore() async {
        goAway()
        comeToFront()
        await FakeServer.quiet()
        FakeServer.forget()
        comeToFront()
        await FakeServer.quiet()
        XCTAssertEqual(asked, [], "in front with no going away before it: the first frame comes first")
        becomeActive()
        await FakeServer.quiet()
        XCTAssertEqual(asked, [FakeServer.next])
    }

    func testAModelMadeInTheBackgroundAsksNothing() async {
        let made = AppModel()
        XCTAssertTrue(made.paired)
        goAway()
        await FakeServer.quiet()
        XCTAssertEqual(asked, [])
    }

    func testAnOpeningThatShowsNoCardAsksForNone() async {
        app.tab = .settings
        await FakeServer.quiet()
        FakeServer.forget()
        comeBack()
        await FakeServer.quiet()
        XCTAssertEqual(cards.count, 0, "another tab")
        app.tab = .now
        await FakeServer.quiet()
        app.needsSetup = true
        FakeServer.forget()
        comeBack()
        await FakeServer.quiet()
        XCTAssertEqual(cardsAndLists, [], "setup")
        app.clearLocal()
        await FakeServer.quiet()
        FakeServer.forget()
        comeBack()
        await FakeServer.quiet()
        XCTAssertEqual(cardsAndLists, [], "signed out")
    }

    func testALinkToAPlaceAsksForItsCardAlone() async {
        comeBack()
        Links.open(URL(string: "terminus://place/home")!)
        becomeActive()
        await FakeServer.quiet()
        XCTAssertEqual(cards.count, 1)
        XCTAssertTrue(cards.first?.query?.contains("place=home") == true)
    }

    func testALinkToThePlanAsksOnce() async {
        comeBack()
        Links.open(URL(string: "terminus://plan")!)
        becomeActive()
        await FakeServer.quiet()
        XCTAssertEqual(asked, [FakeServer.next])
    }

    func testALinkToAnotherTabAsksForNoCardUntilNowIsShown() async {
        comeBack()
        app.tab = .settings
        await FakeServer.quiet()
        XCTAssertEqual(cards.count, 0)
        app.tab = .now
        becomeActive()
        await FakeServer.quiet()
        XCTAssertGreaterThanOrEqual(cards.count, 1)
    }

    func testAnOpeningLeftBeforeItIsActiveIsNotTakenForTheNext() async {
        comeBack()
        await FakeServer.quiet()
        goAway()
        becomeActive()
        await FakeServer.quiet()
        XCTAssertEqual(cards.count, 2)
    }

    func testARequestFromBeforeThatDiesIsAskedAgain() async {
        FakeServer.hold(FakeServer.next)
        let before = Task { await app.load() }
        await FakeServer.until("asked") { cards.count == 1 }
        FakeServer.reply(FakeServer.next, .init(status: 500, body: "{}"))
        comeBack()
        becomeActive()
        await FakeServer.whileHeld()
        XCTAssertEqual(cards.count, 1, "joined while it may still answer")
        FakeServer.release(FakeServer.next)
        await before.value
        await FakeServer.quiet()
        XCTAssertEqual(cards.count, 2)
    }

    func testAPlaceThatMovedStillBringsTheSecondCard() async {
        for landsWhenActive in [true, false] {
            locate(at: fix(ago: 100))
            FakeServer.forget()
            comeBack()
            await FakeServer.until("asked") { cards.count == 1 }
            if landsWhenActive { becomeActive() }
            gps.arrive(fix(metresAway: 200))
            await FakeServer.until("asked again") { cards.count == 2 }
            if !landsWhenActive { becomeActive() }
            await FakeServer.quiet()
            let sent = latitudes(sentTo: FakeServer.next).map { (($0 ?? 0) - pgp.lat) * 111_195 }
            guard sent.count == 2 else { return XCTFail("\(sent.count) cards asked for") }
            XCTAssertEqual(sent[0], 0, accuracy: 12)
            XCTAssertEqual(sent[1], 200, accuracy: 12)
            active?.cancel()
        }
    }

    func testAnOpeningLeftAtOnceLooksForNoPlace() async {
        app.onScreen = false
        locate(at: fix(ago: 100))
        comeBack()
        await FakeServer.until("asked") { cards.count == 1 }
        await FakeServer.quiet(for: 0.1)
        goAway()
        gps.arrive(fix(metresAway: 200))
        await FakeServer.quiet()
        XCTAssertEqual(cards.count, 1)
    }

    func testTheClockUsesTheTimeTheRequestWasSent() async {
        FakeServer.hold(FakeServer.next)
        let sent = Date()
        comeBack()
        await FakeServer.until("asked") { cards.count == 1 }
        try? await Task.sleep(for: .seconds(4))
        let server = Date(timeIntervalSince1970: Date().timeIntervalSince1970.rounded(.down) + 100)
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "GMT")
        f.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
        var reply = replies("A")[FakeServer.next]!
        reply.headers = ["date": f.string(from: server), "cache-control": "no-store"]
        FakeServer.reply(FakeServer.next, reply)
        FakeServer.release(FakeServer.next)
        await FakeServer.until("the clock") { ServerClock.skew != 0 }
        let middle = sent.addingTimeInterval(Date().timeIntervalSince(sent) / 2)
        XCTAssertEqual(ServerClock.skew, server.addingTimeInterval(0.5).timeIntervalSince(middle), accuracy: 0.5)
        let learnt = ServerClock.skew
        becomeActive()
        await FakeServer.quiet()
        XCTAssertEqual(ServerClock.skew, learnt)
    }

    private func assertNothingOfA(_ why: String, at line: UInt = #line) {
        XCTAssertNotEqual(app.plan?.label, "A", why, line: line)
        XCTAssertNotEqual(app.day?.items.first?.key, "trip-A", why, line: line)
        XCTAssertFalse(app.places.map(\.label).contains("Home of A"), why, line: line)
        XCTAssertNotEqual(WidgetStore.plan()?.0.label, "A", why, line: line)
        XCTAssertNotEqual(WidgetStore.day()?.items.first?.key, "trip-A", why, line: line)
        for file in [Shared.lastAnswer, Shared.lastDay] {
            XCTAssertFalse(file.map { String(decoding: $0, as: UTF8.self).contains("A\"") } ?? false, why, line: line)
        }
    }

    private func openWithListHeld() async {
        locate(at: fix(metresAway: 300, ago: 5))
        FakeServer.hold(FakeServer.day)
        await openHeld()
        await FakeServer.until("and its list") { FakeServer.asked(FakeServer.day).count == 1 }
        XCTAssertEqual(FakeServer.asked.count, FakeServer.asked(with: first).count)
    }

    private func land() async {
        FakeServer.release(FakeServer.next)
        FakeServer.release(FakeServer.day)
        await FakeServer.quiet()
    }

    func testAnEarlyReplyIsDroppedOnceAnotherAccountIsIn() async {
        await openWithListHeld()
        app.signedIn(token: second, anonymous: false, email: "b@u.nus.edu", needsSetup: true)
        await land()
        assertNothingOfA("signed in as another, before the reply")
        XCTAssertNil(app.plan)
        XCTAssertNil(Shared.lastAnswer)
    }

    func testAnEarlyReplyIsDroppedWhenOnlyTheKeychainHasChanged() async {
        await openWithListHeld()
        TokenStore.save(second)
        FakeServer.release(FakeServer.next)
        answerAs("B")
        await FakeServer.until("the new account's card is asked for") { cards.contains { $0.token == second } }
        await land()
        XCTAssertEqual(TokenStore.read(), second)
        XCTAssertEqual(app.plan?.label, "B")
        assertNothingOfA("the card landed after the change")
        XCTAssertEqual(cards.map(\.token), [first, second])
    }

    func testAnEarlyListIsDroppedWhenOnlyTheKeychainHasChanged() async {
        await openWithListHeld()
        FakeServer.release(FakeServer.next)
        await FakeServer.until("the card") { !app.loading }
        TokenStore.save(second)
        FakeServer.hold(FakeServer.next)
        FakeServer.release(FakeServer.day)
        answerAs("B")
        await FakeServer.until("the new account's card is asked for") { cards.contains { $0.token == second } }
        assertNothingOfA("the list landed after the change")
    }

    func testAnEarlyReplyAfterSigningOutIsNotKept() async {
        await openWithListHeld()
        app.signOut()
        await land()
        XCTAssertFalse(app.paired)
        XCTAssertNil(app.plan)
        XCTAssertNil(app.day)
        XCTAssertNil(Shared.lastAnswer)
        XCTAssertNil(Shared.lastDay)
        XCTAssertNil(WidgetStore.location)
    }

    func testAnEarlyReplyAfterTheTokenVanishedSignsOutAndKeepsNothing() async {
        await openWithListHeld()
        TokenStore.clear()
        await land()
        XCTAssertFalse(app.paired)
        XCTAssertNil(app.plan)
        XCTAssertNil(Shared.lastAnswer)
        XCTAssertNil(Shared.lastDay)
    }

    func testAnEarlyReplyIsDroppedAfterThereAndBack() async {
        await openWithListHeld()
        app.signedIn(token: second, anonymous: false, email: "b@u.nus.edu", needsSetup: true)
        app.signedIn(token: first, anonymous: false, email: "a@u.nus.edu", needsSetup: true)
        await land()
        XCTAssertNil(app.plan, "the session number, not only the token")
        XCTAssertNil(Shared.lastAnswer)
    }

    func testALateRefusalOfTheFirstDoesNotSignTheSecondOut() async {
        await openHeld()
        FakeServer.reply(FakeServer.next, .init(status: 401, body: #"{"error":"unauthorized"}"#))
        app.signedIn(token: second, anonymous: false, email: "b@u.nus.edu", needsSetup: true)
        FakeServer.release(FakeServer.next)
        await FakeServer.quiet()
        XCTAssertTrue(app.paired)
        XCTAssertEqual(TokenStore.read(), second)
    }

    func testARefusedEarlyRequestSignsOutOnce() async {
        await openHeld()
        FakeServer.reply(FakeServer.next, .init(status: 401, body: #"{"error":"unauthorized"}"#))
        becomeActive()
        FakeServer.release(FakeServer.next)
        await FakeServer.quiet()
        XCTAssertFalse(app.paired)
        XCTAssertEqual(cards.count, 1)
    }

    func testATokenChangedWhileAwayIsTheOnlyOneAskedWith() async {
        TokenStore.save(second)
        answerAs("B")
        comeBack()
        becomeActive()
        await FakeServer.quiet()
        XCTAssertEqual(cards.map(\.token), [second])
        XCTAssertEqual(app.plan?.label, "B")
        assertNothingOfA("changed while away")
    }

    func testAnAccountChangedAfterTheReplyButBeforeTheScreenIsActive() async {
        comeBack()
        await FakeServer.until("the first account's card asked for") { cards.count == 1 }
        await FakeServer.quiet()
        answerAs("B")
        app.signedIn(token: second, anonymous: false, email: "b@u.nus.edu")
        becomeActive()
        await FakeServer.until("the second account's card shown") { app.plan?.label == "B" }
        await FakeServer.quiet()
        XCTAssertEqual(cards.map(\.token), [first, second])
        XCTAssertEqual(app.plan?.label, "B")
        assertNothingOfA("changed after the reply")
    }

    func testANewAccountWaitingForSetupGetsItsCardAfterIt() async {
        comeBack()
        await FakeServer.quiet()
        app.signedIn(token: second, anonymous: false, email: "b@u.nus.edu", needsSetup: true)
        answerAs("B")
        FakeServer.forget()
        app.setupDone(saves: nil)
        becomeActive()
        await FakeServer.quiet()
        XCTAssertGreaterThanOrEqual(cards.count, 1)
        XCTAssertEqual(app.plan?.label, "B")
    }
}
