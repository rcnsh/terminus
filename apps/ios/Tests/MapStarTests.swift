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

    private var asked: [String] { FakeServer.asked.filter { $0 != FakeServer.push } }
    private var tags: [String?] { FakeServer.asked(save).map(\.ifMatch) }

    func testAStarSendsItsChangeAtOnce() async {
        FakeServer.reply(save, profile(["COM3"], "p2"))
        await map.save(code: "COM3", name: "COM3")
        XCTAssertEqual(asked, [save])
        XCTAssertEqual(tags, ["\"p1\""])
        XCTAssertEqual(map.savedAs("COM3"), "com3")
        FakeServer.reply(save, profile([], "p3"))
        await map.unsave(key: "com3")
        XCTAssertEqual(asked, [save, save])
        XCTAssertEqual(tags, ["\"p1\"", "\"p2\""], "the version its last save made")
        XCTAssertNil(map.savedAs("COM3"))
        FakeServer.reply(save, profile(["COM3"], "p4"))
        map.noticeUndo?()
        await FakeServer.until("put back") { map.savedAs("COM3") != nil }
        XCTAssertEqual(asked, [save, save, save])
        XCTAssertEqual(tags.last, "\"p3\"")
    }

    func testTheStarFillsOnlyOnceSaved() async {
        FakeServer.reply(save, profile(["COM3"], "p2"))
        FakeServer.hold(save)
        let saving = Task { await map.save(code: "COM3", name: "COM3") }
        await FakeServer.until("sent") { FakeServer.asked(save).count == 1 }
        XCTAssertNil(map.savedAs("COM3"))
        XCTAssertTrue(map.saving)
        FakeServer.release(save)
        await saving.value
        XCTAssertNotNil(map.savedAs("COM3"))
    }

    func testAStaleVersionIsReadAgainAndTheChangeMadeOnThat() async throws {
        FakeServer.reply(save, .init(status: 412, body: #"{"error":"changed"}"#))
        FakeServer.reply(FakeServer.profile, profile(["UTOWN"], "p9"))
        FakeServer.hold(FakeServer.profile)
        let saving = Task { await map.save(code: "COM3", name: "COM3") }
        await FakeServer.until("refused, and read again") { FakeServer.asked(FakeServer.profile).count == 1 }
        FakeServer.reply(save, profile(["UTOWN", "COM3"], "p10"))
        FakeServer.release(FakeServer.profile)
        await saving.value
        XCTAssertEqual(asked, [save, FakeServer.profile, save])
        XCTAssertEqual(tags, ["\"p1\"", "\"p9\""])
        let sent = try XCTUnwrap(FakeServer.asked(save).last?.body)
        XCTAssertTrue(sent.contains("UTOWN") && sent.contains("COM3"), "on what another device saved: \(sent)")
        XCTAssertNotNil(map.savedAs("UTOWN"))
    }

    func testAProfileThatKeepsChangingIsGivenUpOn() async {
        FakeServer.reply(save, .init(status: 412, body: #"{"error":"changed"}"#))
        await map.save(code: "COM3", name: "COM3")
        XCTAssertEqual(FakeServer.asked(FakeServer.profile).count, 3)
        XCTAssertFalse(tags.contains(nil), "never without a version")
        XCTAssertNil(map.savedAs("COM3"))
        XCTAssertNotNil(map.notice)
    }

    func testWithNoVersionItReadsFirst() async {
        FakeServer.reply(FakeServer.profile, profile([], nil))
        await map.loadProfile()
        FakeServer.forget()
        FakeServer.reply(FakeServer.profile, profile([], "p5"))
        FakeServer.reply(save, profile(["COM3"], "p6"))
        await map.save(code: "COM3", name: "COM3")
        XCTAssertEqual(asked, [FakeServer.profile, save])
        XCTAssertEqual(tags, ["\"p5\""])
    }

    func testAnotherAccountsVersionIsNeverSent() async {
        FakeServer.hold(FakeServer.profile)
        app.signedIn(token: second, anonymous: false, email: "b@u.nus.edu")
        FakeServer.reply(save, profile(["COM3"], "b2"))
        let saving = Task { await map.save(code: "COM3", name: "COM3") }
        await FakeServer.whileHeld()
        XCTAssertEqual(FakeServer.asked(save).count, 0, "nothing held for the new account yet")
        FakeServer.reply(FakeServer.profile, profile([], "b1"))
        FakeServer.release(FakeServer.profile)
        await saving.value
        XCTAssertEqual(FakeServer.asked(save).map(\.token), [second])
        XCTAssertEqual(tags, ["\"b1\""])
    }

    func testAReplyForTheFirstAccountIsNotKeptForTheSecond() async {
        FakeServer.reply(save, profile(["COM3"], "p2"))
        FakeServer.hold(save)
        let saving = Task { await map.save(code: "COM3", name: "COM3") }
        await FakeServer.until("sent") { FakeServer.asked(save).count == 1 }
        app.signedIn(token: second, anonymous: false, email: "b@u.nus.edu", needsSetup: true)
        FakeServer.release(save)
        await saving.value
        XCTAssertNil(map.profile)
    }
}
