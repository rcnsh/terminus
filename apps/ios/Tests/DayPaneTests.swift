import Foundation
import XCTest

@testable import Terminus

private func planData(_ date: Date, rows: Int) -> Data {
    let items: [[String: Any]] = (0..<rows).map {
        [
            "kind": "class", "key": "k\($0)", "label": "GEA1000",
            "startsAt": ISO8601DateFormatter().string(from: date.addingTimeInterval(1800)),
        ]
    }
    return try! JSONSerialization.data(withJSONObject: ["date": OfflineDay.sgtDate(date), "items": items])
}

private func plan(_ date: Date, rows: Int) -> DayPlan {
    try! JSONDecoder().decode(DayPlan.self, from: planData(date, rows: rows))
}

@MainActor final class DayPaneTests: XCTestCase {
    func testTheFirstFrameByTheKeptDay() {
        let now = Date()
        let yesterday = now.addingTimeInterval(-24 * 3600)
        XCTAssertEqual(DayPane.of(kept: plan(now, rows: 2), now: now), .rows)
        XCTAssertEqual(DayPane.of(kept: plan(now, rows: 0), now: now), .oneColumn)
        XCTAssertEqual(DayPane.of(kept: plan(yesterday, rows: 2), now: now), .skeleton)
        XCTAssertEqual(DayPane.of(kept: plan(yesterday, rows: 0), now: now), .oneColumn)
        XCTAssertEqual(DayPane.of(kept: nil, now: now), .skeleton)
        XCTAssertTrue(DayPane.skeleton.isPlaceholder)
        XCTAssertFalse(DayPane.oneColumn.isPlaceholder)
    }

    func testAnEmptyDayWaitsForTheCard() {
        var pane = DayPane.skeleton
        pane.dayAnswered(rows: false, cardToCome: true)
        XCTAssertTrue(pane.isPlaceholder, "one move, with the card")
        pane.cardAnswered()
        XCTAssertEqual(pane, .oneColumn)
        pane = .skeleton
        pane.dayAnswered(rows: false, cardToCome: false)
        XCTAssertEqual(pane, .oneColumn)
    }

    func testAFailedDayKeepsThePanes() {
        var pane = DayPane.skeleton
        pane.dayFailed()
        XCTAssertEqual(pane, .blank)
        XCTAssertTrue(pane.isPlaceholder)
        pane.dayAnswered(rows: true, cardToCome: false)
        XCTAssertEqual(pane, .rows)
        pane.dayFailed()
        XCTAssertEqual(pane, .rows)
    }

    func testTheAppOpensOnIt() async {
        AppModel.shared.clearLocal()
        FakeServer.start(FakeServer.account)
        TokenStore.save("test-token")
        Shared.lastDay = planData(Date(), rows: 1)
        let today = AppModel()
        XCTAssertEqual(today.day?.items.count, 1)
        XCTAssertEqual(today.dayPane, .rows)
        Shared.lastDay = planData(Date().addingTimeInterval(-24 * 3600), rows: 1)
        let app = AppModel()
        XCTAssertNil(app.day)
        XCTAssertEqual(app.dayPane, .skeleton)
        Shared.lastDay = nil
        XCTAssertEqual(AppModel().dayPane, .skeleton)
        await FakeServer.signOut()
    }
}
