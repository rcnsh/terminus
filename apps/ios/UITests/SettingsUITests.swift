import XCTest

@MainActor
final class SettingsUITests: XCTestCase {
    private var saved: [String: Any]?

    override func setUp() async throws {
        continueAfterFailure = false
        stubFreshDay()
        let t = stubSession()
        saved = apiJSON("GET", "/api/me/profile", token: t)
        token = t
    }

    override func tearDown() async throws {
        guard let saved, let t = token else { return }
        apiJSON("PUT", "/api/me/profile", token: t, body: saved)
    }

    private static let pages = ["trips", "timetable", "favourites", "notifications", "language", "appearance", "devices", "feedback"]

    private func open(
        lang: String = "en", theme: String? = "light", signedIn: Bool = true, textSize: String? = nil, extra: [String: String] = [:]
    ) -> XCUIApplication {
        let app = XCUIApplication.terminus(signedIn: signedIn, lang: lang, theme: theme, extra: extra)
        if let textSize { app.launchArguments += ["-UIPreferredContentSizeCategoryName", textSize] }
        app.launch()
        XCTAssertTrue(app.descendants(matching: .any)["now.card"].waitForExistence(timeout: 15))
        app.settingsTab.tap()
        XCTAssertTrue(app.buttons["settings.tile.account"].waitForExistence(timeout: 10))
        return app
    }

    private func tile(_ app: XCUIApplication, _ page: String) -> XCUIElement {
        let t = app.buttons["settings.tile.\(page)"]
        if !t.isHittable { app.swipeUp() }
        return t
    }

    private func back(_ app: XCUIApplication) {
        if app.buttons["settings.back"].exists { app.buttons["settings.back"].firstMatch.tap() }
        XCTAssertTrue(app.buttons["settings.tile.account"].waitForExistence(timeout: 5))
    }

    private func walk(lang: String, theme: String) {
        let app = open(lang: lang, theme: theme)
        let tag = "\(lang)-\(theme)"
        _ = app.staticTexts["PGP · \(lang == "zh" ? "步速：正常" : "Normal pace")"].waitForExistence(timeout: 8)
        shot("settings-\(tag)-00-list", app)
        for (i, page) in Self.pages.enumerated() {
            tile(app, page).tap()
            XCTAssertTrue(app.buttons["settings.back"].waitForExistence(timeout: 5), page)
            sleep(1)
            shot("settings-\(tag)-\(String(format: "%02d", i + 1))-\(page)", app)
            if ["trips", "timetable", "appearance"].contains(page) {
                app.swipeUp()
                shot("settings-\(tag)-\(String(format: "%02d", i + 1))-\(page)-more", app)
            }
            back(app)
        }
        tile(app, "account").tap()
        XCTAssertTrue(app.buttons["settings.delete"].waitForExistence(timeout: 5))
        shot("settings-\(tag)-09-account", app)
        back(app)
        app.swipeUp()
        app.buttons["settings.about"].tap()
        XCTAssertTrue(app.staticTexts["settings.version"].waitForExistence(timeout: 5))
        shot("settings-\(tag)-10-about", app)
        app.swipeUp()
        shot("settings-\(tag)-10-about-more", app)
        app.buttons["settings.sources"].tap()
        sleep(1)
        shot("settings-\(tag)-11-sources", app)
        app.buttons["settings.back"].firstMatch.tap()
        XCTAssertTrue(app.buttons["settings.licences"].waitForExistence(timeout: 5))
        app.buttons["settings.licences"].tap()
        sleep(1)
        shot("settings-\(tag)-12-licences", app)
    }

    func testEveryPageEnglishLight() { walk(lang: "en", theme: "light") }
    func testEveryPageEnglishDark() { walk(lang: "en", theme: "dark") }
    func testEveryPageChineseLight() { walk(lang: "zh", theme: "light") }
    func testEveryPageChineseDark() { walk(lang: "zh", theme: "dark") }

    func testLargeText() throws {
        let app = open(theme: nil, textSize: "UICTContentSizeCategoryAccessibilityL")
        sleep(1)
        shot("settings-large-list", app)
        for page in ["trips", "devices", "appearance"] {
            let t = app.buttons["settings.tile.\(page)"]
            while !t.isHittable { app.swipeUp() }
            t.tap()
            XCTAssertTrue(app.buttons["settings.back"].waitForExistence(timeout: 5))
            sleep(1)
            shot("settings-large-\(page)", app)
            app.swipeUp()
            shot("settings-large-\(page)-more", app)
            back(app)
        }
    }

    func testTripsSaves() throws {
        let app = open()
        tile(app, "trips").tap()
        let publicBuses = app.switches["settings.public"]
        XCTAssertTrue(publicBuses.waitForExistence(timeout: 8))
        while !publicBuses.isHittable { app.swipeUp() }
        publicBuses.switches.firstMatch.exists ? publicBuses.switches.firstMatch.tap() : publicBuses.tap()
        app.swipeDown()
        app.buttons["One minute more"].tap()
        app.buttons["One minute more"].tap()
        sleep(2)
        let p = profile()
        XCTAssertEqual(p["publicBuses"] as? Bool, true)
        XCTAssertEqual(p["homeWalkMin"] as? Int, 7)
        shot("settings-trips-edited", app)
    }

    func testFavourites() throws {
        let app = open()
        tile(app, "favourites").tap()
        XCTAssertTrue(app.buttons["settings.addFavourite"].waitForExistence(timeout: 8))
        app.buttons["settings.addFavourite"].tap()
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        shot("settings-favourites-search-empty", app)
        search.tap()
        search.typeText("COM3")
        let result = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'where.'")).firstMatch
        XCTAssertTrue(result.waitForExistence(timeout: 8))
        shot("settings-favourites-search", app)
        result.tap()
        XCTAssertTrue(app.staticTexts["COM 3"].waitForExistence(timeout: 5))
        sleep(2)
        XCTAssertTrue(places().contains("COM 3"))
        shot("settings-favourites-added", app)
        let gym = app.buttons["Remove Gym"]
        XCTAssertTrue(gym.waitForExistence(timeout: 5))
        gym.tap()
        XCTAssertTrue(app.buttons["settings.undo"].waitForExistence(timeout: 3))
        shot("settings-favourites-removed", app)
        sleep(1)
        XCTAssertFalse(places().contains("Gym"))
        app.buttons["settings.undo"].tap()
        sleep(2)
        XCTAssertTrue(places().contains("Gym"))
    }

    func testAddClass() throws {
        let app = open()
        tile(app, "timetable").tap()
        let add = app.buttons["settings.addClass"]
        XCTAssertTrue(add.waitForExistence(timeout: 8))
        while !add.isHittable { app.swipeUp() }
        add.tap()
        let name = app.textFields["settings.className"]
        XCTAssertTrue(name.waitForExistence(timeout: 5))
        name.tap()
        name.typeText("Gym session")
        app.buttons["settings.classWhere"].tap()
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("UTown")
        let result = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'where.'")).firstMatch
        XCTAssertTrue(result.waitForExistence(timeout: 8))
        result.tap()
        shot("settings-timetable-add", app)
        app.buttons["settings.addClassDone"].tap()
        sleep(2)
        XCTAssertTrue(classes().contains("Gym session"))
        shot("settings-timetable-added", app)
        app.buttons["settings.class.Gym session"].tap()
        let remove = app.buttons["Remove Gym session"]
        XCTAssertTrue(remove.waitForExistence(timeout: 5))
        remove.tap()
        sleep(2)
        XCTAssertFalse(classes().contains("Gym session"))
    }

    func testImportRefused() throws {
        let app = open()
        tile(app, "timetable").tap()
        let field = app.textFields["settings.nusmodsLink"]
        let change = app.buttons["settings.changeLink"]
        if change.waitForExistence(timeout: 2) { change.tap() }
        XCTAssertTrue(field.waitForExistence(timeout: 8))
        field.tap()
        field.typeText("not a link")
        app.buttons["settings.import"].tap()
        XCTAssertTrue(app.staticTexts["Not a valid NUSMods share link."].waitForExistence(timeout: 8))
        shot("settings-timetable-import-refused", app)
    }

    func testPairCode() throws {
        let app = open()
        tile(app, "devices").tap()
        let add = app.buttons["settings.addDevice"]
        XCTAssertTrue(add.waitForExistence(timeout: 8))
        add.tap()
        XCTAssertTrue(app.staticTexts["settings.pairCode"].waitForExistence(timeout: 8))
        shot("settings-devices-pair", app)
        app.buttons["settings.pairDone"].tap()
    }

    func testFeedback() throws {
        let app = open()
        tile(app, "feedback").tap()
        let note = app.textViews["settings.feedbackNote"]
        XCTAssertTrue(note.waitForExistence(timeout: 5))
        note.tap()
        note.typeText("The map could show the bus number bigger.")
        let contact = app.textFields["feedback.contact"]
        for _ in 0..<4 where !contact.isHittable { app.swipeUp() }
        contact.tap()
        contact.typeText("@bus_rider")
        shot("settings-feedback-typed", app)
        app.buttons["settings.feedbackSend"].tap()
        let thanks = app.staticTexts["Thanks. Your feedback was sent."]
        XCTAssertTrue(thanks.waitForExistence(timeout: 8))
        shot("settings-feedback-sent", app)
    }

    func testLanguageSwitch() throws {
        let app = open()
        tile(app, "language").tap()
        let zh = app.segmentedControls["settings.lang"].buttons["中文"]
        XCTAssertTrue(zh.waitForExistence(timeout: 5))
        zh.tap()
        sleep(2)
        shot("settings-language-after", app)
        XCTAssertTrue(app.staticTexts["语言和时间"].waitForExistence(timeout: 5))
        shot("settings-language-zh", app)
        sleep(1)
        XCTAssertEqual(profile()["lang"] as? String, "zh")
        app.segmentedControls["settings.lang"].buttons["English"].tap()
        XCTAssertTrue(app.staticTexts["Language and time"].waitForExistence(timeout: 5))
    }

    func testNewToNus() throws {
        let app = open()
        tile(app, "appearance").tap()
        let toggle = app.switches["settings.newToNus"]
        XCTAssertTrue(toggle.waitForExistence(timeout: 5))
        while !toggle.isHittable { app.swipeUp() }
        toggle.switches.firstMatch.exists ? toggle.switches.firstMatch.tap() : toggle.tap()
        XCTAssertEqual(toggle.value as? String, "1")
        shot("settings-appearance-new-to-nus", app)
        back(app)
        XCTAssertTrue(
            app.staticTexts.matching(NSPredicate(format: "label ENDSWITH 'Show destinations'")).firstMatch.waitForExistence(timeout: 5))
    }

    func testAboutDeveloper() throws {
        let app = open()
        app.swipeUp()
        app.buttons["settings.about"].tap()
        let version = app.staticTexts["settings.version"]
        XCTAssertTrue(version.waitForExistence(timeout: 5))
        for _ in 0..<7 { version.tap() }
        app.swipeUp()
        XCTAssertTrue(app.staticTexts["DEVELOPER"].waitForExistence(timeout: 3))
        shot("settings-about-developer", app)
        let copy = app.buttons["settings.diagnostics.copy"]
        while !copy.isHittable { app.swipeUp() }
        XCTAssertTrue(app.staticTexts["DIAGNOSTICS"].exists)
        shot("settings-about-diagnostics", app)
        copy.tap()
        XCTAssertTrue(app.staticTexts["Diagnostics copied"].waitForExistence(timeout: 3))
        app.swipeUp()
        XCTAssertTrue(app.staticTexts["RECENT REQUESTS"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.staticTexts["GET /api/me/next"].firstMatch.exists)
        shot("settings-about-requests", app)
    }

    func testLeavingInEveryLook() throws {
        for (lang, theme) in [("en", "light"), ("en", "dark"), ("zh", "light"), ("zh", "dark")] {
            for devices in ["one", "several"] {
                let tag = "\(devices)-\(lang)-\(theme)"
                let app = open(lang: lang, theme: theme, signedIn: false, extra: ["TERMINUS_TOKEN": stubSession(devices: devices)])
                shot("settings-\(tag)", app)
                tile(app, "devices").tap()
                XCTAssertTrue(app.buttons["settings.addDevice"].waitForExistence(timeout: 8))
                sleep(1)
                shot("devices-\(tag)", app)
                back(app)
                tile(app, "account").tap()
                let delete = app.buttons["settings.delete"]
                let unpair = app.buttons["settings.unpair"]
                XCTAssertTrue(delete.waitForExistence(timeout: 5))
                XCTAssertEqual(unpair.exists, devices == "several")
                shot("leaving-\(tag)", app)
                delete.tap()
                XCTAssertTrue(app.alerts.firstMatch.waitForExistence(timeout: 5))
                sleep(1)
                shot("leaving-delete-\(tag)", app)
                app.alerts.buttons[lang == "zh" ? "取消" : "Cancel"].tap()
                guard devices == "several" else {
                    app.terminate()
                    continue
                }
                unpair.tap()
                let yes = app.alerts.buttons[lang == "zh" ? "取消配对" : "Unpair"]
                XCTAssertTrue(yes.waitForExistence(timeout: 5))
                sleep(1)
                shot("leaving-unpair-\(tag)", app)
                yes.tap()
                XCTAssertTrue(app.buttons["welcome.start"].waitForExistence(timeout: 10))
                shot("left-\(tag)", app)
                app.terminate()
            }
        }
    }

    func testPairingAgainReplacesTheTimetable() throws {
        for (lang, theme) in [("en", "light"), ("zh", "dark")] {
            let mine = stubSession(devices: "one")
            let app = open(lang: lang, theme: theme, signedIn: false, extra: ["TERMINUS_TOKEN": mine])
            tile(app, "devices").tap()
            let pair = app.buttons["settings.pair"]
            XCTAssertTrue(pair.waitForExistence(timeout: 8))
            pair.tap()
            let field = app.textFields["pair.code"]
            XCTAssertTrue(field.waitForExistence(timeout: 5))
            field.typeText(pairCode(from: mine))
            XCTAssertTrue(app.alerts.firstMatch.waitForExistence(timeout: 10), "its own code says nothing")
            sleep(1)
            shot("pair-already-\(lang)-\(theme)", app)
            app.alerts.buttons.firstMatch.tap()
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 6))
            field.typeText(stubPairCode())
            let yes = app.alerts.buttons[lang == "zh" ? "替换并配对" : "Replace and pair"]
            XCTAssertTrue(yes.waitForExistence(timeout: 10))
            sleep(1)
            shot("pair-replaces-\(lang)-\(theme)", app)
            yes.tap()
            XCTAssertTrue(app.descendants(matching: .any)["now.card"].waitForExistence(timeout: 20))
            app.terminate()
        }
    }

    private var token: String?

    private func profile() -> [String: Any] { apiJSON("GET", "/api/me/profile", token: token) ?? [:] }

    private func places() -> [String] { (profile()["places"] as? [[String: Any]] ?? []).compactMap { $0["label"] as? String } }

    private func classes() -> [String] { (profile()["manual"] as? [[String: Any]] ?? []).compactMap { $0["label"] as? String } }
}
