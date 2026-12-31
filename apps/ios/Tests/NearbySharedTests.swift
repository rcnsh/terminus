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

    private func stand(acc: Double = 10) { WidgetStore.saveLocation(lat: 1.2927, lon: 103.7803, acc: acc, at: Date()) }

    func testWidgetsAskingAtOnceShareOneRequest() async {
        stand()
        FakeServer.hold(nearby)
        let tap = Task { await NearbyShared.refresh(tapped: true) }
        await FakeServer.until("the board is asked for") { FakeServer.waiting(nearby) > 0 }
        let others = (0..<3).map { _ in Task { await NearbyShared.refreshIfDue() } }
        await FakeServer.whileHeld()
        FakeServer.release(nearby)
        _ = await tap.value
        for t in others { await t.value }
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

    func testAWidgetListingFromAnOldPlaceSaysSo() async throws {
        let anHourAgo = Date(timeIntervalSinceNow: -3_600)
        WidgetStore.saveLocation(lat: 1.2927, lon: 103.7803, acc: 10, at: anHourAgo, savedAt: anHourAgo)
        await NearbyShared.refresh(tapped: false)
        XCTAssertEqual(NearbyShared.board()?.origin, .lastPlace)
        stand()
        await NearbyShared.refresh(tapped: false)
        XCTAssertEqual(NearbyShared.board()?.origin, .here)
        let home = try String(contentsOf: fixtures.appendingPathComponent("answers/nearby-home.json"), encoding: .utf8)
        FakeServer.reply(nearby, .init(body: home))
        await NearbyShared.refresh(tapped: false)
        XCTAssertEqual(NearbyShared.board()?.origin.label, "Near home")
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

    func testAFailedBoardIsNotAskedForAgainWithinAMinuteUnlessTapped() async {
        FakeServer.reply(nearby, .init(status: 400, body: #"{"error":"no"}"#))
        await WidgetStore.choose(.nearby, slot: "next.large")
        await WidgetStore.choose(.nearby, slot: "places.medium")
        XCTAssertEqual(asks(), 1)
        XCTAssertNotNil(WidgetStore.slot("next.large").error)
        XCTAssertEqual(WidgetStore.slot("places.medium").error, WidgetStore.slot("next.large").error)
        await WidgetStore.fetch(slot: "next.large", tapped: true)
        XCTAssertEqual(asks(), 2)
        stand()
        await WidgetStore.fetch(slot: "places.medium")
        XCTAssertEqual(asks(), 3, "a location is news")
    }

    func testAPlaceTooRoughForTheServerIsNoPlace() async {
        stand(acc: 201)
        await NearbyShared.refresh(tapped: false)
        XCTAssertFalse(NearbyShared.placed)
        stand(acc: 200)
        await NearbyShared.refresh(tapped: false)
        XCTAssertTrue(NearbyShared.placed)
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
