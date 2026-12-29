import XCTest

final class WatchUITests: XCTestCase {
    private let stub = ProcessInfo.processInfo.environment["TERMINUS_STUB"] ?? "http://localhost:8787"

    override func setUp() {
        continueAfterFailure = false
    }

    private func post(_ path: String) -> Data {
        var req = URLRequest(url: URL(string: stub + path)!)
        req.httpMethod = "POST"
        let done = DispatchSemaphore(value: 0)
        nonisolated(unsafe) var out = Data()
        URLSession.shared.dataTask(with: req) { d, _, _ in
            out = d ?? Data()
            done.signal()
        }.resume()
        done.wait()
        return out
    }

    private func app(signedIn: Bool) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["TERMINUS_API_BASE"] = stub
        app.launchEnvironment["TERMINUS_RESET"] = "1"
        app.launchEnvironment["TERMINUS_LANG"] = "en"
        if signedIn {
            _ = post("/__stub/reset")
            _ = post("/__stub/class?in=50")
            let o = (try? JSONSerialization.jsonObject(with: post("/__stub/session?platform=ios&devices=one"))) as? [String: Any]
            app.launchEnvironment["TERMINUS_TOKEN"] = try? XCTUnwrap(o?["token"] as? String)
        }
        return app
    }

    private func shot(_ name: String, _ app: XCUIApplication) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    func testUnpairedSaysWhereToSetUp() {
        let app = app(signedIn: false)
        app.launch()
        XCTAssertTrue(app.staticTexts["setup.title"].waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons["targets"].firstMatch.exists)
        shot("setup", app)
    }

    func testNowNearbyAndUnpair() {
        let app = app(signedIn: true)
        app.launch()
        let trip = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'GEA1000'")).firstMatch
        XCTAssertTrue(trip.waitForExistence(timeout: 30), "the trip to the class")
        shot("now", app)

        app.buttons["targets"].firstMatch.tap()
        XCTAssertTrue(app.buttons["target.Next"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["target.KR MRT"].exists, "the account's favourites")
        app.buttons["target.Nearby"].tap()
        XCTAssertTrue(
            app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'nearby.stop.'")).firstMatch
                .waitForExistence(timeout: 30))
        shot("nearby", app)

        app.buttons["targets"].firstMatch.tap()
        XCTAssertTrue(app.buttons["target.Next"].waitForExistence(timeout: 10))
        let unpair = app.buttons["unpair"]
        for _ in 0..<6 where !(unpair.exists && unpair.isHittable) { app.swipeUp() }
        XCTAssertTrue(unpair.waitForExistence(timeout: 5))
        unpair.tap()
        shot("unpair-question", app)
        let confirm = app.buttons["Unpair"].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 10))
        confirm.tap()
        XCTAssertTrue(app.staticTexts["setup.title"].waitForExistence(timeout: 15))
        shot("unpaired", app)
    }
}
