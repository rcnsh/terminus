import XCTest

@testable import Terminus

@MainActor final class KeptPlaceTests: XCTestCase {
    private let nearby = "GET /api/me/nearby"

    override func setUp() async throws {
        AppModel.shared.clearLocal()
        await FakeServer.signIn()
        WidgetStore.forgetLocation()
    }

    override func tearDown() async throws {
        WidgetStore.forgetLocation()
        await FakeServer.signOut()
    }

    private func keep(acc: Double?, minutesAgo: Double) {
        let at = Date(timeIntervalSinceNow: -minutesAgo * 60)
        WidgetStore.saveLocation(lat: 1.2927, lon: 103.7803, acc: acc, at: at, savedAt: at)
    }

    private func acc(_ line: String) throws -> Int {
        let query = try XCTUnwrap(FakeServer.asked(line).last?.query)
        return try XCTUnwrap(URLComponents(string: "?" + query)?.queryItems?.first { $0.name == "acc" }?.value.flatMap(Int.init))
    }

    func testAnOldPlaceIsTooRoughForAPlanButStillListsStops() async throws {
        keep(acc: 10, minutesAgo: 60)
        FakeServer.reply(nearby, .init(body: #"{"stops":[]}"#))
        _ = await WidgetStore.refreshPlan(force: true)
        XCTAssertEqual(try acc(FakeServer.next), 4_690, accuracy: 30)
        await WidgetStore.choose(.to(id: "place:home", label: "Home"), slot: "places.medium")
        XCTAssertEqual(try acc(FakeServer.next), 4_690, accuracy: 30)
        await NearbyShared.refresh(tapped: false)
        XCTAssertEqual(try acc(nearby), 10)
        XCTAssertTrue(NearbyShared.placed)
    }

    func testAPlaceOfUnknownAccuracyAgesToo() throws {
        keep(acc: nil, minutesAgo: 60)
        XCTAssertFalse(Api.takesPlace(acc: try XCTUnwrap(WidgetStore.location).acc))
    }

    func testTheAgeBeforeAPlaceWasSavedIsCountedOnce() throws {
        WidgetStore.saveLocation(lat: 1.2927, lon: 103.7803, acc: 140, at: Date(timeIntervalSinceNow: -100))
        XCTAssertEqual(try XCTUnwrap(WidgetStore.location?.acc), 140, accuracy: 5)
    }
}
