import XCTest

@testable import Terminus

private let save = "PUT /api/me/profile"
private let (first, second) = ("first-token", "second-token")

@MainActor final class MapStarTests: XCTestCase {
    private let app = AppModel.shared
    private let map = MapModel.shared
    private let real = Locator.shared

    override func setUp() async throws {
        app.clearLocal()
        Locator.shared = Locator(manager: FakeManager())
        var replies = FakeServer.account
        replies[FakeServer.profile] = profile([], "p1")
        FakeServer.start(replies)
        await FakeServer.untilNowIsUp { app.signedIn(token: first, anonymous: false, email: "a@u.nus.edu") }
        await FakeServer.until("the map's profile") { map.profile != nil }
        await FakeServer.quiet()
        FakeServer.forget()
    }

    override func tearDown() async throws {
        for line in [FakeServer.profile, save] { FakeServer.release(line) }
        Locator.shared = real
        await FakeServer.signOut()
    }

    private func profile(_ places: [String], _ tag: String?) -> FakeServer.Reply {
        let list = places.map { #"{"key":"\#($0.lowercased())","label":"\#($0)","to":"\#($0)"}"# }.joined(separator: ",")
        return .init(
            body: #"{"lang":"\#(Prefs.shared.lang)","clock":"\#(Prefs.shared.clock)","places":[\#(list)]}"#,
            headers: tag.map { ["etag": "\"\($0)\""] } ?? [:])
    }

    private var asked: [String] { FakeServer.asked.filter { $0 == save || $0 == FakeServer.profile } }
    private var tags: [String?] { FakeServer.asked(save).map(\.ifMatch) }

    private var filled: Bool { map.isFavourite("COM3") }
    private var offline: String { L("Not saved. Check your connection.") }
    private func refused(_ why: String) -> String { L("Not saved. %@", why) }
    private func tap() { map.toggleFavourite("COM3", name: "COM3") }

    private func answered(_ saves: Int) async {
        await FakeServer.until("\(saves) saves are sent") { FakeServer.asked(save).count == saves }
        await FakeServer.quiet()
    }

    func testTheStarFillsAtTheTapAndSendsOneRequest() async {
        FakeServer.reply(save, profile(["COM3"], "p2"))
        FakeServer.hold(save)
        tap()
        XCTAssertTrue(filled, "before anything is sent")
        await FakeServer.until("sent") { FakeServer.asked(save).count == 1 }
        FakeServer.release(save)
        await FakeServer.quiet()
        XCTAssertTrue(filled)
        XCTAssertNil(map.notice)
        XCTAssertEqual(asked, [save])
        XCTAssertEqual(tags, ["\"p1\""])
    }

    func testRemovingAndUndoAreOneRequestEachFromTheLastSavesVersion() async {
        FakeServer.reply(save, profile(["COM3"], "p2"))
        tap()
        await answered(1)
        FakeServer.reply(save, profile([], "p3"))
        tap()
        XCTAssertFalse(filled)
        XCTAssertEqual(map.notice, L("%@ removed from favourites", "COM3"))
        await answered(2)
        XCTAssertNotNil(map.noticeUndo)
        FakeServer.reply(save, profile(["COM3"], "p4"))
        map.noticeUndo?()
        XCTAssertTrue(filled)
        XCTAssertNil(map.notice)
        await answered(3)
        XCTAssertTrue(filled)
        XCTAssertEqual(asked, [save, save, save])
        XCTAssertEqual(tags, ["\"p1\"", "\"p2\"", "\"p3\""])
    }

    func testAnEarlierMessageDoesNotTakeALaterOneAway() async {
        map.say("COM3 removed", undo: {})
        try? await Task.sleep(for: .seconds(3))
        map.say("COM3 removed", undo: {})
        try? await Task.sleep(for: .seconds(4))
        XCTAssertNotNil(map.noticeUndo, "the second is only 4 s old")
        map.reset()
    }

    func testAFailedSavePutsTheStarBackAndSaysSo() async {
        FakeServer.reply(save, .init(status: 400, body: #"{"error":"no"}"#))
        tap()
        XCTAssertTrue(filled)
        await FakeServer.until("put back") { !filled }
        XCTAssertEqual(map.notice, refused("No."))
        XCTAssertEqual(asked, [save])
    }

    func testAFailedRemovalFillsTheStarAgainAndTakesItsUndoAway() async {
        FakeServer.reply(save, profile(["COM3"], "p2"))
        tap()
        await answered(1)
        FakeServer.reply(save, .init(status: 400, body: #"{"error":"no"}"#))
        tap()
        XCTAssertFalse(filled)
        await FakeServer.until("filled again") { filled }
        XCTAssertEqual(map.notice, refused("No."))
        XCTAssertNil(map.noticeUndo, "there is nothing to undo")
    }

    func testTwoQuickTapsEndWhereTheyStarted() async throws {
        FakeServer.reply(save, profile(["COM3"], "p2"))
        FakeServer.hold(save)
        tap()
        tap()
        XCTAssertFalse(filled)
        await FakeServer.until("the first is sent") { FakeServer.asked(save).count == 1 }
        await FakeServer.whileHeld()
        XCTAssertEqual(FakeServer.asked(save).count, 1, "one at a time")
        FakeServer.release(save)
        FakeServer.reply(save, profile([], "p3"))
        await answered(2)
        XCTAssertFalse(filled)
        XCTAssertEqual(tags, ["\"p1\"", "\"p2\""], "the second is made on what the first saved")
        let bodies = FakeServer.asked(save).map { $0.body ?? "" }
        XCTAssertEqual(bodies.map { $0.contains("COM3") }, [true, false])
    }

    func testAThirdTapGoesWithTheSecondInOneRequest() async {
        FakeServer.reply(save, profile(["COM3"], "p2"))
        FakeServer.hold(save)
        for _ in 1...3 { tap() }
        XCTAssertTrue(filled)
        await FakeServer.until("the first is sent") { FakeServer.asked(save).count == 1 }
        FakeServer.release(save)
        await answered(2)
        XCTAssertTrue(filled)
        XCTAssertEqual(FakeServer.asked(save).last?.body?.contains("COM3"), true)
    }

    func testOfflineATapIsPutBackAndTheNextOneStillWorks() async {
        FakeServer.fail(save, .notConnectedToInternet)
        tap()
        XCTAssertTrue(filled)
        await FakeServer.until("put back") { !filled }
        XCTAssertEqual(map.notice, offline)
        XCTAssertEqual(asked, [save], "nothing is read: it never left")
        FakeServer.fail(save, nil)
        FakeServer.reply(save, profile(["COM3"], "p2"))
        tap()
        await answered(2)
        XCTAssertTrue(filled)
        XCTAssertEqual(tags, ["\"p1\"", "\"p1\""])
    }

    func testTwoQuickTapsOfflineEndWhereTheyStartedAndSaySo() async {
        FakeServer.fail(save, .notConnectedToInternet)
        tap()
        tap()
        await answered(2)
        XCTAssertFalse(filled)
        XCTAssertEqual(map.notice, offline)
    }

    func testAStaleVersionIsReadAgainAndTheChangeMadeOnThat() async throws {
        FakeServer.reply(save, .init(status: 412, body: #"{"error":"changed"}"#))
        FakeServer.reply(FakeServer.profile, profile(["UTOWN"], "p9"))
        FakeServer.hold(FakeServer.profile)
        tap()
        await FakeServer.until("refused, and read again") { FakeServer.asked(FakeServer.profile).count == 1 }
        FakeServer.reply(save, profile(["UTOWN", "COM3"], "p10"))
        FakeServer.release(FakeServer.profile)
        await answered(2)
        XCTAssertEqual(asked, [save, FakeServer.profile, save])
        XCTAssertEqual(tags, ["\"p1\"", "\"p9\""])
        let sent = try XCTUnwrap(FakeServer.asked(save).last?.body)
        XCTAssertTrue(sent.contains("UTOWN") && sent.contains("COM3"), "on what another device saved: \(sent)")
        XCTAssertTrue(map.isFavourite("UTOWN"))
    }

    func testARemovalTakesTheStopNotAnotherWithItsKey() async throws {
        FakeServer.reply(save, profile(["COM3"], "p2"))
        tap()
        await answered(1)
        FakeServer.reply(save, .init(status: 412, body: #"{"error":"changed"}"#))
        FakeServer.reply(
            FakeServer.profile,
            .init(
                body: #"{"places":[{"key":"com3","label":"Lab","to":"UTOWN"},{"key":"com3-2","label":"COM3","to":"COM3"}]}"#,
                headers: ["etag": "\"p9\""]))
        FakeServer.hold(FakeServer.profile)
        tap()
        await FakeServer.until("read again") { FakeServer.asked(FakeServer.profile).count == 1 }
        FakeServer.reply(save, profile(["UTOWN"], "p10"))
        FakeServer.release(FakeServer.profile)
        await answered(3)
        let sent = try XCTUnwrap(ProfileDoc(data: Data((FakeServer.asked(save).last?.body ?? "").utf8)))
        XCTAssertEqual(sent.places.map(\.to), ["UTOWN"])
    }

    func testAProfileThatKeepsChangingIsGivenUpOn() async {
        FakeServer.reply(save, .init(status: 412, body: #"{"error":"changed"}"#))
        tap()
        await FakeServer.until("put back") { !filled }
        XCTAssertEqual(FakeServer.asked(save).count, 3)
        XCTAssertEqual(FakeServer.asked(FakeServer.profile).count, 2)
        XCTAssertFalse(tags.contains(nil), "never without a version")
        XCTAssertEqual(map.notice, refused("Changed."))
    }

    func testWithNoVersionItReadsFirst() async {
        FakeServer.reply(FakeServer.profile, profile([], nil))
        await map.loadProfile()
        FakeServer.forget()
        FakeServer.reply(FakeServer.profile, profile([], "p5"))
        FakeServer.reply(save, profile(["COM3"], "p6"))
        tap()
        XCTAssertTrue(filled)
        await answered(1)
        XCTAssertEqual(asked, [FakeServer.profile, save])
        XCTAssertEqual(tags, ["\"p5\""])
        XCTAssertTrue(filled)
    }

    func testAReadFromBeforeTheTapDoesNotEmptyTheStar() async {
        FakeServer.hold(FakeServer.profile)
        let reading = Task { await map.loadProfile() }
        await FakeServer.until("reading") { FakeServer.asked(FakeServer.profile).count == 1 }
        FakeServer.reply(save, profile(["COM3"], "p2"))
        tap()
        await FakeServer.until("saved") { FakeServer.asked(save).count == 1 }
        await FakeServer.whileHeld()
        FakeServer.release(FakeServer.profile)
        await reading.value
        XCTAssertTrue(filled)
        FakeServer.reply(save, profile([], "p3"))
        tap()
        await answered(2)
        XCTAssertEqual(tags, ["\"p1\"", "\"p2\""])
    }

    func testBeforeTheNewAccountsProfileIsReadATapDoesNothing() async {
        FakeServer.hold(FakeServer.profile)
        app.signedIn(token: second, anonymous: false, email: "b@u.nus.edu")
        tap()
        XCTAssertFalse(filled)
        await FakeServer.whileHeld()
        XCTAssertEqual(FakeServer.asked(save).count, 0)
    }

    func testTapsWaitingWhenTheAccountChangesNeverReachTheNext() async {
        FakeServer.reply(save, profile(["COM3"], "p2"))
        FakeServer.hold(save)
        tap()
        tap()
        tap()
        await FakeServer.until("sent") { FakeServer.asked(save).count == 1 }
        FakeServer.reply(FakeServer.profile, profile(["UTOWN"], "b1"))
        app.signedIn(token: second, anonymous: false, email: "b@u.nus.edu")
        XCTAssertNil(map.profile)
        FakeServer.release(save)
        await FakeServer.until("the second's profile") { map.profile != nil }
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(save).map(\.token), [first])
        XCTAssertFalse(filled)
        XCTAssertTrue(map.isFavourite("UTOWN"))
        XCTAssertNil(map.notice)
    }

    func testAnUndoOfferedToTheFirstAccountDoesNothingForTheSecond() async throws {
        FakeServer.reply(save, profile(["COM3"], "p2"))
        tap()
        await answered(1)
        FakeServer.reply(save, profile([], "p3"))
        tap()
        await answered(2)
        let undo = try XCTUnwrap(map.noticeUndo)
        FakeServer.reply(FakeServer.profile, profile([], "b1"))
        app.signedIn(token: second, anonymous: false, email: "b@u.nus.edu")
        XCTAssertNil(map.noticeUndo)
        await FakeServer.until("the second's profile") { map.profile != nil }
        FakeServer.forget()
        undo()
        await FakeServer.quiet()
        XCTAssertFalse(filled)
        XCTAssertEqual(FakeServer.asked(save).count, 0)
    }

    func testARefusedTokenSignsOut() async {
        FakeServer.reply(save, .init(status: 401, body: #"{"error":"unauthorized"}"#))
        tap()
        await FakeServer.until("signed out") { !app.paired }
        XCTAssertNil(map.profile)
    }
}
