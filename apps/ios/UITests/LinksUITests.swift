import XCTest

@MainActor
final class LinksUITests: XCTestCase {
    nonisolated override func setUp() {
        continueAfterFailure = false
        stubPost("/__stub/reset")
    }

    func testEachLinkLandsWhereItSays() {
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        for _ in 0..<6 where springboard.buttons["Cancel"].exists { springboard.buttons["Cancel"].tap() }
        let app = XCUIApplication.terminus(signedIn: true, extra: ["TERMINUS_SKY": "day"])
        app.launch()
        let came = app.descendants(matching: .any)["now.card"].waitForExistence(timeout: 15)
        if !came { shot("links-no-card", app) }
        XCTAssertTrue(came, "no card")
        let tabs = app.tabBars.buttons
        for (link, tab) in [("map", "Map"), ("buses", "Stops"), ("settings", "Settings")] {
            app.open(URL(string: "terminus://\(link)")!)
            XCTAssertTrue(tabs[tab].waitForSelected(timeout: 10), "terminus://\(link) didn't open \(tab)")
        }
        app.open(URL(string: "terminus://place/mrt")!)
        XCTAssertTrue(app.buttons["chip.KR MRT"].waitForSelected(timeout: 10))
        XCTAssertTrue(tabs["Now"].isSelected)
        shot("link-place", app)
        app.open(URL(string: "terminus://nearby")!)
        XCTAssertTrue(tabs["Nearby"].waitForSelected(timeout: 10), "terminus://nearby didn't open Nearby")
        allowLocationIfAsked()
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'nearby.'")).firstMatch.waitForExistence(timeout: 15))
        shot("link-nearby", app)
        app.open(URL(string: "terminus://plan")!)
        XCTAssertTrue(app.buttons["chip.next"].waitForSelected(timeout: 10))
        XCTAssertTrue(tabs["Now"].isSelected)
        app.open(URL(string: "terminus://to/COM3?label=Somewhere")!)
        sleep(2)
        XCTAssertFalse(app.buttons["chip.Somewhere"].exists)
    }
}
