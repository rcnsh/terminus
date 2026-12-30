import CoreLocation
import XCTest

@MainActor
final class NowUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        stubPost("/__stub/reset")
        stubPost("/__stub/at?t=2026-10-07T01:30:00Z")
        MainActor.assumeIsolated {
            XCUIDevice.shared.location = XCUILocation(location: CLLocation(latitude: 1.2927, longitude: 103.7803))
        }
    }

    override func tearDown() {
        stubPost("/__stub/reset")
    }

    private func launch(lang: String = "en", theme: String = "light", sky: String? = nil, classIn: Int = 50) -> XCUIApplication {
        var extra: [String: String] = [:]
        if let sky { extra["TERMINUS_SKY"] = sky }
        let app = XCUIApplication.terminus(signedIn: true, lang: lang, theme: theme, extra: extra)
        stubPost("/__stub/class?in=\(classIn)")
        app.launch()
        let came = app.descendants(matching: .any)["now.card"].waitForExistence(timeout: 15)
        if !came { shot("failed-no-card-\(name)", app) }
        XCTAssertTrue(came, "no card")
        return app
    }

    private func reveal(_ e: XCUIElement, in app: XCUIApplication) {
        let came = e.waitForExistence(timeout: 15)
        if !came { shot("failed-reveal-\(name)", app) }
        XCTAssertTrue(came, "\(e) never came")
        let bar = app.tabBars.firstMatch
        let bottom = bar.exists ? bar.frame.minY : app.frame.maxY
        for _ in 0..<8 where !(e.isHittable && e.frame.maxY < bottom) {
            app.swipeUp(velocity: .slow)
        }
    }

    private func lastNearbyRow(_ app: XCUIApplication) -> XCUIElement {
        let rows = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'nearbyRow.'"))
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 15))
        return rows.allElementsBoundByIndex.max { $0.frame.maxY < $1.frame.maxY } ?? rows.firstMatch
    }

    func testTheTripInEverySky() {
        for (sky, theme) in [("night", "light"), ("day", "light"), ("golden", "dark"), ("dawn", "dark"), ("dusk", "light")] {
            let app = launch(theme: theme, sky: sky)
            shot("now-\(sky)-\(theme)", app)
            app.swipeUp()
            shot("now-\(sky)-\(theme)-down", app)
            app.terminate()
        }
    }

    func testChinese() {
        let app = launch(lang: "zh", theme: "light", sky: "day")
        shot("now-zh", app)
        app.swipeUp()
        shot("now-zh-down", app)
        XCTAssertFalse(app.buttons["chip.nearby"].exists, "Nearby belongs in Buses")
        app.tabBars.buttons["巴士"].tap()
        allowLocationIfAsked()
        XCTAssertTrue(
            app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'nearby.'")).firstMatch.waitForExistence(
                timeout: 15))
        shot("now-zh-nearby", app)
    }

    func testNearbyOpensAStopsBoardAndLine() {
        resetProfile()
        defer { resetProfile() }
        let app = launch(sky: "night")
        app.tabBars.buttons["Buses"].tap()
        allowLocationIfAsked()
        let stop = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'nearby.'")).firstMatch
        XCTAssertTrue(stop.waitForExistence(timeout: 15))
        let code = String(stop.identifier.dropFirst("nearby.".count))
        let pin = app.buttons["pin-\(code)"]
        XCTAssertTrue(pin.label.hasPrefix("Pin "), pin.label)
        pin.tap()
        XCTAssertTrue(
            app.buttons.matching(NSPredicate(format: "identifier == %@ AND label BEGINSWITH 'Unpin '", "pin-\(code)")).firstMatch
                .waitForExistence(timeout: 5))
        shot("now-nearby", app)
        reveal(lastNearbyRow(app), in: app)
        shot("now-nearby-down", app)
        app.swipeDown()
        app.swipeDown()
        stop.tap()
        XCTAssertTrue(app.tabBars.buttons["Buses"].isSelected)
        XCTAssertTrue(app.staticTexts["stop-name"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Unpin this stop"].exists)
        shot("now-nearby-stop", app)
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(app.buttons["buses-0"].waitForSelected())
        app.buttons["buses-1"].tap()
        XCTAssertTrue(app.buttons["pinned-\(code)"].waitForExistence(timeout: 10))
        app.buttons["buses-0"].tap()
        let row = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "nearbyRow.\(code).")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(app.tabBars.buttons["Buses"].isSelected)
        XCTAssertTrue(app.buttons["line-show-on-map"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Your stop"].waitForExistence(timeout: 10))
        shot("now-nearby-line", app)
    }

    func testNearbyDark() {
        setProfile { $0["pinnedStops"] = ["PGP"] }
        defer { resetProfile() }
        let app = launch(theme: "dark", sky: "night")
        app.tabBars.buttons["Buses"].tap()
        allowLocationIfAsked()
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'nearby.'")).firstMatch.waitForExistence(timeout: 15))
        sleep(1)
        shot("now-nearby-dark", app)
        reveal(lastNearbyRow(app), in: app)
        shot("now-nearby-down-dark", app)
    }

    private func afterClass(lang: String = "en", theme: String = "light") -> XCUIApplication {
        let token = stubSession(devices: "one")
        let lesson: [String: Any] = ["day": 3, "arriveByMin": 500, "endMin": 560, "to": "COM3", "label": "Computing", "venue": ""]
        let profile: [String: Any] = [
            "home": ["stops": ["PGP"]], "manual": [lesson],
            "places": [["key": "mrt", "label": "KR MRT", "to": "KR-MRT"]],
        ]
        XCTAssertNotNil(apiJSON("PUT", "/api/me/profile", token: token, body: profile))
        let app = XCUIApplication.terminus(lang: lang, theme: theme, extra: ["TERMINUS_TOKEN": token, "TERMINUS_SKY": "day"])
        app.resetAuthorizationStatus(for: .location)
        app.launch()
        let card = app.descendants(matching: .any)["now.card"]
        XCTAssertTrue(card.waitForExistence(timeout: 15))
        XCTAssertTrue(card.label.contains("COM 3"), card.label)
        return app
    }

    func testSearchKeyChoosesTheVisibleFavouriteFirst() {
        let app = afterClass()
        app.buttons["search"].tap()
        let field = app.textFields["search.field"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        app.buttons["search.from"].tap()
        field.typeText("kr\n")
        XCTAssertTrue(app.buttons["search.from"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["search.from"].label.contains("KR MRT"))
    }

    func testElsewhereFromFavourite() {
        let app = afterClass(lang: "zh", theme: "dark")
        app.buttons["chip.KR MRT"].tap()
        XCTAssertTrue(app.buttons["journey.from"].waitForExistence(timeout: 5))
        app.buttons["search"].tap()
        let field = app.textFields["search.field"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.typeText("ut")
        app.buttons["search.from"].tap()
        XCTAssertFalse(app.buttons["deadline"].exists)
        field.typeText("pgp")
        let pgp = app.buttons["result.stop:PGP"]
        XCTAssertTrue(pgp.waitForExistence(timeout: 10))
        shot("zh-from", app)
        pgp.tap()
        XCTAssertTrue(app.buttons["search.from"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["search.from"].label.contains("PGP"))
        XCTAssertEqual(field.value as? String, "ut")
        field.typeText("own")
        let town = app.buttons["result.stop:UTOWN"]
        XCTAssertTrue(town.waitForExistence(timeout: 10))
        shot("zh-to", app)
        town.tap()
        XCTAssertTrue(app.buttons["journey.from"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["journey.from"].label.contains("PGP"))
    }

    func testChangingStartWithADraftDestinationReturnsToTheDraft() {
        let app = afterClass()
        app.buttons["search"].tap()
        let field = app.textFields["search.field"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.typeText("com3")
        let com = app.buttons["result.stop:COM3"]
        XCTAssertTrue(com.waitForExistence(timeout: 10))
        com.tap()
        let from = app.buttons["journey.from"]
        XCTAssertTrue(from.waitForExistence(timeout: 5))
        from.tap()
        app.buttons["search.to"].tap()
        field.typeText("utown")
        app.buttons["search.from"].tap()
        field.typeText("pgp")
        app.buttons["result.stop:PGP"].tap()
        XCTAssertTrue(app.buttons["search.from"].waitForExistence(timeout: 5))
        XCTAssertEqual(field.value as? String, "utown")
        app.buttons["result.stop:UTOWN"].tap()
        XCTAssertTrue(from.waitForExistence(timeout: 5))
        XCTAssertTrue(from.label.contains("PGP"))
        XCTAssertTrue(
            app.descendants(matching: .any).matching(
                NSPredicate(format: "identifier == 'now.card' AND label CONTAINS 'UTown' AND label CONTAINS 'PGP'")
            ).firstMatch.waitForExistence(timeout: 10))
    }

    func testElsewhereAfterClass() {
        let app = afterClass()
        let card = app.descendants(matching: .any)["now.card"]
        shot("home-from-com3", app)
        app.buttons["search"].tap()
        let field = app.textFields["search.field"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["search.from"].label.contains("COM 3"))
        field.typeText("utown")
        let town = app.buttons["result.stop:UTOWN"]
        XCTAssertTrue(town.waitForExistence(timeout: 10))
        shot("utown-search", app)
        town.tap()
        let from = app.buttons["journey.from"]
        XCTAssertTrue(from.waitForExistence(timeout: 5))
        XCTAssertTrue(from.label.contains("COM 3"))
        XCTAssertTrue(
            app.descendants(matching: .any).matching(
                NSPredicate(format: "identifier == 'now.card' AND label CONTAINS 'UTown' AND label CONTAINS 'COM 3'")
            ).firstMatch.waitForExistence(timeout: 10), card.label)
        shot("utown-from-com3", app)
        from.tap()
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["deadline"].exists)
        field.typeText("pgp")
        let pgp = app.buttons["result.stop:PGP"]
        XCTAssertTrue(pgp.waitForExistence(timeout: 10))
        pgp.tap()
        XCTAssertTrue(from.waitForExistence(timeout: 5))
        XCTAssertTrue(from.label.contains("PGP"))
        XCTAssertTrue(
            app.descendants(matching: .any).matching(
                NSPredicate(format: "identifier == 'now.card' AND label CONTAINS 'UTown' AND label CONTAINS 'PGP'")
            ).firstMatch.waitForExistence(timeout: 10), card.label)
        shot("utown-from-pgp", app)
        let deadline = app.buttons["deadline"]
        reveal(deadline, in: app)
        deadline.tap()
        shot("arrive-by", app)
        app.buttons["deadline.ok"].tap()
        XCTAssertTrue(app.buttons["Go now"].waitForExistence(timeout: 10))
        shot("arrive-by-result", app)
        app.swipeDown()
        app.buttons["chip.next"].tap()
        XCTAssertFalse(from.exists)
        XCTAssertTrue(
            app.descendants(matching: .any).matching(
                NSPredicate(format: "identifier == 'now.card' AND label CONTAINS 'Home' AND label CONTAINS 'COM 3'")
            ).firstMatch.waitForExistence(timeout: 10), card.label)
        shot("back-to-home", app)
        app.buttons["chip.KR MRT"].tap()
        XCTAssertTrue(from.waitForExistence(timeout: 5))
        XCTAssertTrue(from.label.contains("COM 3"))
    }

    func testRemoveFromTodayAndUndo() {
        let app = launch(sky: "day")
        let remove = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'remove.'")).firstMatch
        reveal(remove, in: app)
        shot("now-today", app)
        remove.tap()
        let undo = app.buttons["undo"]
        XCTAssertTrue(undo.waitForExistence(timeout: 5))
        shot("now-removed", app)
        undo.tap()
        XCTAssertTrue(remove.waitForExistence(timeout: 10))
        shot("now-undone", app)
    }

    func testAFlickTakesARowOffAndASlowDragDoesNot() {
        let app = launch(sky: "day")
        let remove = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'remove.'")).firstMatch
        reveal(remove, in: app)
        let key = remove.identifier
        let start = remove.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).withOffset(CGVector(dx: -120, dy: 0))
        let short = start.withOffset(CGVector(dx: -80, dy: 0))
        start.press(forDuration: 0.05, thenDragTo: short, withVelocity: XCUIGestureVelocity(150), thenHoldForDuration: 0.4)
        sleep(1)
        XCTAssertTrue(app.buttons[key].exists, "a slow short drag left the row in place")
        XCTAssertFalse(app.buttons["undo"].exists)
        start.press(forDuration: 0.05, thenDragTo: short, withVelocity: XCUIGestureVelocity(2_500), thenHoldForDuration: 0)
        XCTAssertTrue(app.buttons["undo"].waitForExistence(timeout: 5), "a flick took the row off, with Undo")
        XCTAssertFalse(app.buttons[key].exists)
        shot("now-flicked", app)
        app.buttons["undo"].tap()
        XCTAssertTrue(app.buttons[key].waitForExistence(timeout: 10), "Undo put it back")
    }

    func testChooseABusAndGoBackToTheRecommendedOne() throws {
        stubPost("/__stub/at?t=2026-10-09T01:26:00Z")
        stubPost("/__stub/freeze")
        let app = XCUIApplication.terminus(signedIn: true, theme: "dark", extra: ["TERMINUS_SKY": "night"])
        let token = try XCTUnwrap(app.launchEnvironment["TERMINUS_TOKEN"])
        let profile = try XCTUnwrap(apiJSON("GET", "/api/me/profile", token: token))
        defer { apiJSON("PUT", "/api/me/profile", token: token, body: profile) }
        var trip = profile
        trip["home"] = ["stops": ["PGP"]]
        trip["homeWalkMin"] = 1
        trip["walkPace"] = "slow"
        trip["manual"] = [["day": 5, "arriveByMin": 600, "endMin": 660, "to": "COM3", "label": "CS2030 @ COM 3", "venue": ""]]
        apiJSON("PUT", "/api/me/profile", token: token, body: trip)
        app.launch()
        let compare = app.buttons["compareBuses"]
        reveal(compare, in: app)
        let card = app.descendants(matching: .any)["now.card"]
        let original = card.label
        XCTAssertTrue(original.contains("CS2030"), original)
        shot("now-closed", app)
        compare.tap()
        let rows = app.buttons.matching(identifier: "busRow")
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 10))
        XCTAssertEqual(rows.matching(NSPredicate(format: "selected == true")).count, 1)
        shot("now-compare", app)
        let later = rows.matching(NSPredicate(format: "selected == false AND label CONTAINS 'Later'")).firstMatch
        later.tap()
        XCTAssertTrue(rows.firstMatch.waitForNonExistence(timeout: 10), "the sheet closes on a choice")
        let changed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label != %@", original), object: card)
        XCTAssertEqual(XCTWaiter().wait(for: [changed], timeout: 10), .completed, "the card shows the chosen bus")
        reveal(compare, in: app)
        XCTAssertTrue(compare.label.contains("Your choice"), compare.label)
        shot("now-chosen", app)
        compare.tap()
        let recommended = rows.matching(NSPredicate(format: "label CONTAINS 'Recommended'")).firstMatch
        XCTAssertTrue(recommended.waitForExistence(timeout: 10))
        shot("now-compare-chosen", app)
        recommended.tap()
        XCTAssertTrue(card.wait(for: \.label, toEqual: original, timeout: 10), "the recommended bus is back")
        XCTAssertFalse(compare.label.contains("Your choice"), compare.label)
    }

    func testReportAWrongAnswer() {
        let app = launch(sky: "day")
        reveal(app.buttons["report"], in: app)
        app.buttons["report"].tap()
        let reason = app.buttons["reason.never-came"]
        XCTAssertTrue(reason.waitForExistence(timeout: 5))
        shot("now-report", app)
        reason.tap()
        app.buttons["report.send"].tap()
        XCTAssertTrue(app.buttons["report.done"].waitForExistence(timeout: 10))
        shot("now-report-sent", app)
        app.buttons["report.done"].tap()
    }

    func testReportSaysLiveTimesAreNUSs() {
        stubPost("/__stub/freeze")
        stubPost("/__stub/at?t=2026-10-09T01:26:00Z")
        let app = launch(sky: "day", classIn: 34)
        reveal(app.buttons["report"], in: app)
        app.buttons["report"].tap()
        let reason = app.buttons["reason.never-came"]
        XCTAssertTrue(reason.waitForExistence(timeout: 5))
        reason.tap()
        XCTAssertTrue(app.descendants(matching: .any)["report.nus"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.buttons["report.send"].label, "Send anyway")
        shot("now-report-nus", app)
        app.buttons["reason.wrong-stop"].tap()
        XCTAssertFalse(app.descendants(matching: .any)["report.nus"].exists)
        XCTAssertEqual(app.buttons["report.send"].label, "Send")
    }

    func testReportOnAnEstimateSaysNothingOfNUS() {
        stubPost("/__stub/freeze")
        stubPost("/__stub/at?t=2026-10-07T02:00:00Z")
        let app = launch(sky: "day")
        reveal(app.buttons["report"], in: app)
        app.buttons["report"].tap()
        let reason = app.buttons["reason.never-came"]
        XCTAssertTrue(reason.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS '~'")).firstMatch.exists, "not an estimate")
        reason.tap()
        XCTAssertFalse(app.descendants(matching: .any)["report.nus"].waitForExistence(timeout: 2))
        XCTAssertEqual(app.buttons["report.send"].label, "Send")
    }

    func testAReportTakesAWayToReachYou() {
        for (lang, theme) in [("en", "light"), ("zh", "dark")] {
            stubPost("/__stub/class?in=50")
            let extra = ["TERMINUS_TOKEN": stubSession(devices: "one"), "TERMINUS_SKY": "day"]
            let app = XCUIApplication.terminus(lang: lang, theme: theme, extra: extra)
            app.launch()
            let report = app.buttons["report"]
            reveal(report, in: app)
            report.tap()
            let reason = app.buttons["reason.never-came"]
            XCTAssertTrue(reason.waitForExistence(timeout: 5))
            reason.tap()
            let contact = app.textFields["feedback.contact"]
            for _ in 0..<4 where !(contact.exists && contact.isHittable) { app.swipeUp() }
            contact.tap()
            contact.typeText("@bus_rider")
            shot("report-contact-\(lang)-\(theme)", app)
            app.buttons["report.send"].tap()
            XCTAssertTrue(app.buttons["report.done"].waitForExistence(timeout: 10))
            app.terminate()
        }
    }

    func testTheCardIsReadAsSentences() {
        let app = launch(sky: "day")
        let card = app.descendants(matching: .any)["now.card"]
        let said = card.label
        XCTAssertTrue(said.contains(". "), said)
        XCTAssertFalse(said.contains("~"), said)
        XCTAssertFalse(said.contains(" · "), said)
    }

    func testLargeText() {
        let app = XCUIApplication.terminus(signedIn: true, extra: ["TERMINUS_SKY": "day"])
        app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"]
        app.launch()
        XCTAssertTrue(app.descendants(matching: .any)["now.card"].waitForExistence(timeout: 15))
        shot("now-large-text", app)
        app.swipeUp()
        shot("now-large-text-down", app)
    }
}
