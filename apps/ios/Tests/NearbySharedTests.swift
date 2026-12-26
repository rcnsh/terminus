import XCTest

@testable import Terminus

private let nearby = "GET /api/me/nearby"
private let token = "nearby-token"

@MainActor final class NearbySharedTests: XCTestCase {
    override func setUp() async throws {
        AppModel.shared.clearLocal()
        FakeServer.start([nearby: .init(body: #"{"stops":[]}"#)])
        TokenStore.save(token)
        NearbyShared.forget()
        WidgetStore.forgetLocation()
        FakeServer.forget()
    }

    override func tearDown() async throws {
        FakeServer.release(nearby)
        NearbyShared.forget()
        await FakeServer.signOut()
    }

    private func asks() -> Int { FakeServer.asked(nearby).count }

    private func stand() { WidgetStore.saveLocation(lat: 1.2927, lon: 103.7803, acc: 10, at: Date()) }

    func testWidgetsAskingAtOnceShareOneRequest() async {
        stand()
        FakeServer.hold(nearby)
        let all = (0..<4).map { i in Task { i == 0 ? _ = await NearbyShared.refresh(tapped: true) : await NearbyShared.refreshIfDue() } }
        await FakeServer.until("the board is asked for") { FakeServer.waiting(nearby) > 0 }
        await FakeServer.whileHeld()
        FakeServer.release(nearby)
        for t in all { await t.value }
        XCTAssertEqual(asks(), 1)
        XCTAssertNotNil(NearbyShared.stops())
    }

    func testALateBoardWithoutAPlaceDoesNotReplaceOneWithIt() async {
        FakeServer.hold(nearby)
        let before = Task { await NearbyShared.refresh(tapped: false) }
        await FakeServer.until("asked without a place") { FakeServer.waiting(nearby) == 1 }
        stand()
        let after = Task { await NearbyShared.refresh(tapped: false) }
        await FakeServer.until("asked with one") { FakeServer.waiting(nearby) == 2 }
        FakeServer.release(nearby, nth: 1)
        _ = await after.value
        FakeServer.release(nearby)
        _ = await before.value
        XCTAssertTrue(NearbyShared.placed)
    }

    func testAChipAsksNothingWithinAMinuteOfTheLastBoardAndATapDoes() async {
        stand()
        await WidgetStore.choose(.nearby, slot: "next.large")
        XCTAssertEqual(asks(), 1)
        await WidgetStore.choose(.nearby, slot: "places.medium")
        XCTAssertEqual(asks(), 1)
        await WidgetStore.fetch(slot: "next.large", tapped: true)
        XCTAssertEqual(asks(), 2)
    }

    func testABoardKnowsWhetherItWasAskedForWithAPlace() async {
        await NearbyShared.refresh(tapped: false)
        XCTAssertNotNil(NearbyShared.stops())
        XCTAssertFalse(NearbyShared.placed)
        stand()
        await NearbyShared.refresh(tapped: false)
        XCTAssertTrue(NearbyShared.placed)
        NearbyShared.forget()
        XCTAssertFalse(NearbyShared.placed)
    }
}
