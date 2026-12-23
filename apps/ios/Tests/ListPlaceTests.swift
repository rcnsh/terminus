import CoreLocation
import XCTest

@testable import Terminus

@MainActor final class ListPlaceTests: XCTestCase {
    private let app = AppModel.shared
    private let real = Locator.shared
    private var gps = FakeManager()

    override func setUp() async throws {
        app.clearLocal()
        await FakeServer.signIn()
        gps = FakeManager()
        Locator.shared = Locator(manager: gps, grace: .milliseconds(100), longest: .milliseconds(1_500))
        app.clearLocal()
        FakeServer.start(FakeServer.account)
        TokenStore.save("test-token")
        NotificationCenter.default.post(name: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil)
    }

    override func tearDown() async throws {
        Locator.shared = real
        await FakeServer.signOut()
    }

    private func listAsked() async {
        await FakeServer.until("the list is asked for") { !FakeServer.asked(FakeServer.day).isEmpty }
        await FakeServer.quiet()
    }

    private func assertListAskedFromTheCardsPlace(asked times: Int, _ why: String, line: UInt = #line) {
        let (card, list) = (latitudes(sentTo: FakeServer.next), latitudes(sentTo: FakeServer.day))
        XCTAssertEqual(list.count, times, why, line: line)
        XCTAssertEqual(list.last ?? -1, card.last ?? -2, why, line: line)
    }

    func testTheListFollowsAFixThatArrivesLate() async {
        await app.load()
        try? await Task.sleep(for: .milliseconds(300))
        gps.arrive(fix())
        await listAsked()
        XCTAssertEqual(latitudes(sentTo: FakeServer.next).count, 2)
        assertListAskedFromTheCardsPlace(asked: 1, "with the second card")
    }

    func testTheListFollowsALateFixWhileTheFirstCardIsStillComing() async {
        FakeServer.hold(FakeServer.next)
        let first = Task { await app.load() }
        await FakeServer.until("asked") { FakeServer.asked.contains(FakeServer.next) }
        try? await Task.sleep(for: .milliseconds(300))
        FakeServer.release(FakeServer.next)
        gps.arrive(fix())
        await first.value
        await listAsked()
        assertListAskedFromTheCardsPlace(asked: 1, "once, with the place")
    }

    func testWithNoFixTheListComesWithoutAPlace() async {
        await app.load()
        XCTAssertEqual(FakeServer.asked(FakeServer.day).count, 0, "held for the fix")
        gps.fail()
        await listAsked()
        XCTAssertEqual(latitudes(sentTo: FakeServer.next).count, 1)
        assertListAskedFromTheCardsPlace(asked: 1, "alone, once the fix has failed")
    }
}
