import CoreLocation
import XCTest

@MainActor
final class StoreShotsUITests: XCTestCase {
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    let env = ProcessInfo.processInfo.environment
    var lang: String { env["STORE_LANG"] ?? "en" }

    override func setUpWithError() throws {
        continueAfterFailure = false
        guard env["STORE_LANG"] != nil else { throw XCTSkip("store screenshots only with STORE_LANG") }
        stubPost("/__stub/freeze")
        stubPost("/__stub/at?t=2026-10-09T01:26:00Z")
        stubPost("/__stub/class?in=34")
        XCUIDevice.shared.orientation = env["STORE_TURN"] == "1" ? .landscapeLeft : .portrait
    }

    func place(_ lat: Double, _ lng: Double) {
        XCUIDevice.shared.location = XCUILocation(location: CLLocation(latitude: lat, longitude: lng))
    }

    func launch(sky: String = "dawn", token: String? = nil, extra: [String: String] = [:]) -> XCUIApplication {
        if extra["at"] == nil { place(1.2927, 103.7803) }
        let fixed = ["TERMINUS_SKY": sky, "TERMINUS_TOKEN": token ?? stubSession().0, "TERMINUS_EMAIL": "you@u.nus.edu"]
        let app = XCUIApplication.terminus(lang: lang, theme: "light", extra: fixed.merging(extra.filter { $0.key != "at" }) { $1 })
        app.launch()
        XCTAssertTrue(tab(app, 0).waitForExistence(timeout: 15))
        return app
    }

    func tab(_ app: XCUIApplication, _ i: Int) -> XCUIElement {
        if app.tabBars.buttons.count > i { return app.tabBars.buttons.element(boundBy: i) }
        let names = lang == "zh" ? ["现在", "附近", "车站", "地图", "设置"] : ["Now", "Nearby", "Stops", "Map", "Settings"]
        return app.buttons[names[i]].firstMatch
    }

    func save(_ file: String, _ target: XCUIApplication) {
        guard env["STORE_HOST_SHOT"] == "1", let dir = env["TERMINUS_SHOTS"] else { return shot("\(lang)-\(file)", target) }
        let png = "\(dir)/\(lang)-\(file).png"
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        FileManager.default.createFile(atPath: "\(dir)/\(lang)-\(file).ready", contents: nil)
        for _ in 0..<60 where !FileManager.default.fileExists(atPath: png) { usleep(500_000) }
        XCTAssertTrue(FileManager.default.fileExists(atPath: png), "capture.sh took no screenshot")
    }

    func saveTime(_ file: String) {
        guard let dir = env["TERMINUS_SHOTS"] else { return }
        let clock = DateFormatter()
        clock.locale = Locale(identifier: "en_US_POSIX")
        clock.dateFormat = "HH:mm"
        let kept = URL(fileURLWithPath: dir).appendingPathComponent("\(lang)-\(file).time")
        XCTAssertNoThrow(try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true))
        XCTAssertNoThrow(try Data("\(clock.string(from: Date()))\n".utf8).write(to: kept))
    }

    func test1LeaveBy() {
        let app = launch()
        XCTAssertTrue(app.descendants(matching: .any)["now.card"].waitForExistence(timeout: 15))
        sleep(2)
        save("1-leave-by", app)
    }

    func test2Widget() {
        stubPost("/__stub/thaw")
        stubPost("/__stub/at?t=\(ISO8601DateFormatter().string(from: Date()))")
        stubPost("/__stub/class?in=34")
        let app = launch()
        sleep(3)
        let system = SystemUITests()
        system.fetchNearby(app)
        system.clearWidgets()
        system.addWidget(page: 7)
        system.addWidget(page: 4)
        system.doneEditing()
        sleep(2)
        let chip = springboard.buttons.matching(NSPredicate(format: "label == 'Show Timetable' OR label == '查看 课表'")).firstMatch
        if chip.waitForExistence(timeout: 10) { chip.tap() }
        sleep(5)
        let refresh = springboard.buttons.matching(NSPredicate(format: "label == 'Refresh' OR label == '刷新'"))
        XCTAssertEqual(refresh.count, 2)
        let clocks = ["HH:mm", "h:mm"].map { format in
            let clock = DateFormatter()
            clock.locale = Locale(identifier: "en_US_POSIX")
            clock.dateFormat = format
            return clock
        }
        let current = {
            let (now, words) = (Date(), "(label CONTAINS 'Now' OR label CONTAINS '现在')")
            return clocks.contains { clock in
                let shown = NSPredicate(format: "label CONTAINS %@ AND \(words)", clock.string(from: now))
                return self.springboard.staticTexts.matching(shown).count > 0
            }
        }
        let second = { Calendar.current.component(.second, from: Date()) }
        for _ in 0..<4 where second() >= 45 || !current() {
            let past = second()
            if past >= 10 { sleep(UInt32(62 - past)) }
            for i in 0..<refresh.count { refresh.element(boundBy: i).tap() }
            sleep(8)
        }
        XCTAssertTrue(current(), "Buses near you does not show the current minute")
        saveTime("2-widget")
        save("2-widget", springboard)
    }

    func test2Nearby() {
        let app = launch(sky: "day")
        tab(app, 1).tap()
        allowLocationIfAsked()
        XCTAssertTrue(
            app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'nearbyRow.'")).firstMatch.waitForExistence(timeout: 15))
        sleep(5)
        save("2-nearby", app)
    }

    func test3Map() {
        let app = launch(sky: "golden", extra: ["TERMINUS_MAP_SVC": "A1"])
        tab(app, 3).tap()
        XCTAssertTrue(app.buttons["map.pill.A1"].waitForExistence(timeout: 20))
        let downloading = app.staticTexts.containing(NSPredicate(format: "label CONTAINS '4 MB'")).firstMatch
        for _ in 0..<30 where downloading.exists { sleep(1) }
        sleep(8)
        save("3-map", app)
    }

    func test4Buses() {
        setProfile { $0["pinnedStops"] = ["COM3", "UTOWN"] }
        defer { resetProfile() }
        let app = launch(sky: "day")
        tab(app, 2).tap()
        XCTAssertTrue(
            app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'nearbyRow.COM3.'")).firstMatch.waitForExistence(timeout: 15))
        if env["STORE_WIDE"] == "1" { app.buttons["nearby.COM3"].firstMatch.tap() }
        sleep(3)
        save("4-buses", app)
    }

    func test5OnTheBus() {
        let token = stubSession().0
        place(1.291765, 103.780419)
        stubPost("/__stub/at?t=2026-10-09T01:42:00Z")
        let app = launch(token: token, extra: ["at": "PGP"])
        sleep(4)
        for (t, lat, lng) in [
            ("2026-10-09T01:44:00Z", 1.291765, 103.780419),
            ("2026-10-09T01:46:00Z", 1.292798, 103.774978),
            ("2026-10-09T01:47:00Z", 1.293208, 103.772618),
        ] {
            stubPost("/__stub/at?t=\(t)")
            place(lat, lng)
            app.terminate()
            app.launchEnvironment["TERMINUS_RESET"] = "0"
            app.launch()
            sleep(6)
        }
        save("5-on-the-bus", app)
    }
}
