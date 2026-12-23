import XCTest

@testable import Terminus

@MainActor final class DayTests: XCTestCase {
    private let app = AppModel.shared

    override func setUp() async throws {
        app.clearLocal()
        FakeServer.start(FakeServer.account)
        FakeServer.hold(FakeServer.next)
        app.signedIn(token: "test-token", anonymous: false, email: "you@u.nus.edu")
        await FakeServer.until("the card is asked for") { FakeServer.asked.contains(FakeServer.next) }
    }

    override func tearDown() async throws { await FakeServer.signOut() }

    func testTheDayComesWithTheCardNotAfterIt() async {
        await FakeServer.until("the day") { self.app.day != nil }
        XCTAssertNil(app.answer)
        FakeServer.release(FakeServer.next)
        await FakeServer.quiet()
        XCTAssertNotNil(app.answer)
        XCTAssertEqual(FakeServer.asked(FakeServer.day).count, 1, "\(FakeServer.asked)")
    }

    func testAFirstLoadStartedAgainKeepsTheDayItHas() async {
        await FakeServer.until("the day") { self.app.day != nil }
        let again = Task { await app.load(restart: true) }
        await FakeServer.until("the card is asked for again") { FakeServer.asked(FakeServer.next).count == 2 }
        FakeServer.release(FakeServer.next)
        await again.value
        await FakeServer.quiet()
        XCTAssertNotNil(app.answer)
        XCTAssertEqual(FakeServer.asked(FakeServer.day).count, 1, "\(FakeServer.asked)")
    }

    func testTwoLoadsAtOnceAskForTheDayOnce() async {
        await FakeServer.until("the day") { self.app.day != nil }
        app.signedIn(token: "test-token", anonymous: false, email: "you@u.nus.edu")
        FakeServer.forget()
        for _ in 0..<3 { Task { await app.load(restart: true) } }
        await FakeServer.until("the day") { self.app.day != nil }
        FakeServer.release(FakeServer.next)
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(FakeServer.day).count, 1, "\(FakeServer.asked)")
    }

    func testAnOutageIsAskedAboutOnceARound() async {
        FakeServer.reply(FakeServer.day, .init(status: 503))
        FakeServer.reply(FakeServer.next, .init(status: 503))
        FakeServer.release(FakeServer.next)
        await FakeServer.until("the error") { self.app.error != nil }
        await FakeServer.quiet()
        FakeServer.forget()
        await app.load()
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked, [FakeServer.next])
    }
}
