import XCTest

@MainActor
final class OnboardingUITests: XCTestCase {
    nonisolated override func setUp() {
        continueAfterFailure = false
        stubFreshDay()
    }

    nonisolated override func tearDown() {
        stubPost("/__stub/reset")
    }

    func testWelcomeInEveryLook() {
        for (lang, theme) in [("en", "light"), ("en", "dark"), ("zh", "light"), ("zh", "dark")] {
            let app = XCUIApplication.terminus(lang: lang, theme: theme)
            app.launch()
            XCTAssertTrue(app.buttons["welcome.start"].waitForExistence(timeout: 10))
            shot("welcome-\(lang)-\(theme)", app)
            app.terminate()
        }
    }

    func testLanguageSwitchRedrawsInChinese() {
        let app = XCUIApplication.terminus(lang: "en")
        app.launch()
        XCTAssertTrue(app.buttons["Start"].waitForExistence(timeout: 10))
        app.buttons["welcome.lang.zh"].tap()
        XCTAssertTrue(app.buttons["开始"].waitForExistence(timeout: 5))
        app.buttons["welcome.lang.en"].tap()
        XCTAssertTrue(app.buttons["Start"].waitForExistence(timeout: 5))
    }

    func testATapSkipsTheFirstLaunchAndTheNextOpeningIsStill() {
        let app = XCUIApplication.terminus(lang: "en", extra: ["TERMINUS_OPENED": "0", "TERMINUS_SLOW": "20"])
        app.launch()
        let button = app.buttons["welcome.start"]
        XCTAssertFalse(button.waitForExistence(timeout: 3) && button.isHittable, "still playing")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(button.waitForExistence(timeout: 3))
        XCTAssertTrue(button.isHittable)
        shot("welcome-first-launch-skipped", app)
        app.terminate()
        app.launchEnvironment["TERMINUS_RESET"] = nil
        app.launch()
        XCTAssertTrue(button.waitForExistence(timeout: 5))
        XCTAssertTrue(button.isHittable, "the second opening does not play it again")
        start(app)
        XCTAssertTrue(app.buttons["home.PGP"].waitForExistence(timeout: 10))
    }

    func testBackToWelcomeAndResume() {
        for (lang, theme) in [("en", "light"), ("zh", "dark")] {
            let app = XCUIApplication.terminus(lang: lang, theme: theme)
            app.launch()
            start(app)
            let back = app.buttons["setup.back"]
            XCTAssertTrue(back.waitForExistence(timeout: 10))
            back.tap()
            XCTAssertTrue(app.buttons["welcome.pair"].waitForExistence(timeout: 5))
            XCTAssertEqual(app.buttons["welcome.start"].label, lang == "en" ? "Start" : "开始")
            start(app)
            XCTAssertTrue(app.buttons["home.PGP"].waitForExistence(timeout: 10))
            app.buttons["home.PGP"].tap()
            back.tap()
            XCTAssertTrue(app.buttons["welcome.pair"].waitForExistence(timeout: 5))
            XCTAssertEqual(app.buttons["welcome.start"].label, lang == "en" ? "Resume setup" : "继续设置")
            shot("welcome-resume-\(lang)", app)
            start(app)
            XCTAssertTrue(app.steppers["home.walk"].waitForExistence(timeout: 10))
            shot("setup-resumed-\(lang)", app)
            app.terminate()
        }
    }

    func testClosingDuringSetupReopensOnWelcome() {
        let app = XCUIApplication.terminus(lang: "en", theme: "dark")
        app.launch()
        start(app)
        XCTAssertTrue(app.buttons["home.PGP"].waitForExistence(timeout: 10))
        app.buttons["home.PGP"].tap()
        XCTAssertTrue(app.buttons["setup.next"].waitForExistence(timeout: 5))
        app.buttons["setup.next"].tap()
        XCTAssertTrue(app.textFields["classes.link"].waitForExistence(timeout: 5))
        app.terminate()
        app.launchEnvironment["TERMINUS_RESET"] = nil
        app.launch()
        XCTAssertTrue(app.buttons["Resume setup"].waitForExistence(timeout: 10))
        shot("welcome-reopened", app)
        start(app)
        XCTAssertTrue(app.textFields["classes.link"].waitForExistence(timeout: 10))
        shot("setup-reopened-classes", app)
        app.buttons["setup.back"].tap()
        XCTAssertTrue(app.steppers["home.walk"].waitForExistence(timeout: 5))
    }

    private func continueAfterImport(_ app: XCUIApplication) {
        XCTAssertTrue(app.descendants(matching: .any)["classes.week"].firstMatch.waitForExistence(timeout: 15))
        XCTAssertFalse(app.staticTexts["classes.summary"].exists)
        app.buttons["setup.next"].tap()
        XCTAssertTrue(app.staticTexts["classes.summary"].waitForExistence(timeout: 5))
    }

    func testStartThroughSetup() {
        stubPost("/__stub/at?t=2026-10-09T01:26:00Z")
        let app = XCUIApplication.terminus(lang: "en", theme: "light")
        app.launch()
        start(app)

        XCTAssertTrue(app.buttons["setup.later"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["home.PGP"].waitForExistence(timeout: 10))
        shot("setup-1-home-empty", app)
        app.buttons["home.PGP"].tap()
        XCTAssertTrue(app.buttons["setup.next"].waitForExistence(timeout: 5))
        let walk = app.steppers["home.walk"]
        XCTAssertTrue(walk.waitForExistence(timeout: 5))
        walk.buttons.element(boundBy: 1).tap()
        shot("setup-1-home-pgp", app)
        app.buttons["home.off"].tap()
        XCTAssertTrue(app.buttons["home.stop"].waitForExistence(timeout: 5))
        shot("setup-1-home-off", app)
        app.buttons["home.UTR"].tap()
        app.buttons["setup.next"].tap()

        let link = app.textFields["classes.link"]
        XCTAssertTrue(link.waitForExistence(timeout: 5))
        shot("setup-2-classes-empty", app)
        link.tap()
        link.typeText("https://nusmods.com/timetable/sem-1/share?CS2030=LAB:1&FE5214=SEM:1&GMS1000=LEC:1")
        app.buttons["setup.next"].tap()
        continueAfterImport(app)
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 4))
        XCTAssertTrue(
            app.buttons["alerts.notify"].waitForExistence(timeout: 5) || app.descendants(matching: .any)["alerts.notify.done"].exists)
        XCTAssertFalse(app.buttons["venue.review"].exists)
        XCTAssertTrue(app.staticTexts["1 class needs a stop"].exists)

        XCTAssertTrue(app.buttons["setup.back"].waitForExistence(timeout: 5))
        shot("setup-3-alerts", app)
        allowSystemAlert(app, tapping: app.buttons["alerts.notify"])
        allowSystemAlert(app, tapping: app.buttons["alerts.location"])
        XCTAssertTrue(app.descendants(matching: .any)["alerts.location.done"].waitForExistence(timeout: 10))
        shot("setup-3-alerts-done", app)
        app.buttons["setup.next"].tap()
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 10))
        app.terminate()
        app.launchEnvironment["TERMINUS_RESET"] = nil
        app.launch()
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 10))
        app.settingsTab.tap()
        let timetable = app.buttons["settings.tile.timetable"]
        XCTAssertTrue(timetable.waitForExistence(timeout: 10))
        timetable.tap()
        let review = app.buttons["venue.review"]
        XCTAssertTrue(review.waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["settings.class.CS2030 @ COM3"].exists)
        XCTAssertFalse(app.textFields["settings.nusmodsLink"].exists)
        shot("settings-venue-pending", app)
        review.tap()
        let choose = app.buttons["venue.choose.FE5214.4"]
        XCTAssertTrue(choose.waitForExistence(timeout: 5))
        shot("settings-venue-expanded", app)
        choose.tap()
        let skip = app.buttons["Skip this class"]
        XCTAssertTrue(skip.waitForExistence(timeout: 5))
        skip.tap()
        XCTAssertTrue(review.waitForNonExistence(timeout: 5))
        let skipped = app.buttons["Skipped classes"]
        XCTAssertTrue(skipped.waitForExistence(timeout: 5))
        shot("settings-venue-skipped", app)
        skipped.tap()
        let restore = app.buttons["venue.restore.FE5214.4"]
        XCTAssertTrue(restore.waitForExistence(timeout: 5))
        restore.tap()
        XCTAssertTrue(review.waitForExistence(timeout: 5))
        if !choose.exists { review.tap() }
        choose.tap()
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("COM3")
        let result = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'where.'")).firstMatch
        XCTAssertTrue(result.waitForExistence(timeout: 8))
        result.tap()
        XCTAssertTrue(choose.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.buttons["settings.class.FE5214 @ E-Hybrid_B"].waitForExistence(timeout: 5))
        shot("settings-venue-placed", app)
    }

    func testSetupLooks() {
        for (lang, theme) in [("en", "dark"), ("zh", "light"), ("zh", "dark")] {
            let app = XCUIApplication.terminus(lang: lang, theme: theme)
            app.launch()
            start(app)
            XCTAssertTrue(app.buttons["home.PGP"].waitForExistence(timeout: 10))
            app.buttons["home.PGP"].tap()
            XCTAssertTrue(app.buttons["setup.next"].waitForExistence(timeout: 5))
            shot("look-\(lang)-\(theme)-1-home", app)
            app.buttons["setup.next"].tap()
            let link = app.textFields["classes.link"]
            XCTAssertTrue(link.waitForExistence(timeout: 5))
            link.tap()
            link.typeText("https://nusmods.com/timetable/sem-1/share?CS2030=LAB:1&XX9999=LEC:1")
            app.buttons["setup.next"].tap()
            continueAfterImport(app)
            XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 4))
            XCTAssertTrue(
                app.buttons["alerts.notify"].waitForExistence(timeout: 5) || app.descendants(matching: .any)["alerts.notify.done"].exists)
            shot("look-\(lang)-\(theme)-3-alerts", app)
            XCTAssertTrue(app.buttons["setup.skipAll"].waitForNonExistence(timeout: 2))
            app.buttons["setup.next"].tap()
            XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 10))
            app.terminate()
        }
    }

    func testImportFailureIsSaid() {
        let app = XCUIApplication.terminus(lang: "en")
        app.launch()
        start(app)
        XCTAssertTrue(app.buttons["setup.later"].waitForExistence(timeout: 10))
        app.buttons["setup.later"].tap()
        let link = app.textFields["classes.link"]
        XCTAssertTrue(link.waitForExistence(timeout: 5))
        link.tap()
        link.typeText("not a link")
        app.buttons["setup.next"].tap()
        let why = app.staticTexts["classes.error"]
        XCTAssertTrue(why.waitForExistence(timeout: 10))
        XCTAssertTrue(link.exists)
        let said = why.label
        dismissKeyboard(app)
        shot("setup-2-classes-error", app)
        app.buttons["setup.back"].tap()
        XCTAssertTrue(app.buttons["setup.later"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts[said].waitForExistence(timeout: 1), "the home step repeats it")
        shot("setup-2-classes-error-back", app)
    }

    func testPairWithACode() {
        let app = XCUIApplication.terminus(lang: "en", theme: "light")
        app.launch()
        XCTAssertTrue(app.buttons["welcome.pair"].waitForExistence(timeout: 10))
        app.buttons["welcome.pair"].tap()
        let field = app.textFields["pair.code"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        shot("pair-1-empty", app)
        field.typeText("zz-zz zz")
        XCTAssertTrue(app.staticTexts["pair.error"].waitForExistence(timeout: 10))
        shot("pair-2-wrong", app)
        let said = app.staticTexts["pair.error"].label
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.buttons["welcome.start"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts[said].waitForExistence(timeout: 1), "the welcome screen repeats it")
        shot("pair-2-back", app)
        app.buttons["welcome.pair"].tap()
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.typeText("zz-zz zz")
        XCTAssertTrue(app.staticTexts["pair.error"].waitForExistence(timeout: 10))
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 6))
        let code = stubPairCode()
        field.typeText(String(code.prefix(3)))
        shot("pair-3-typing", app)
        field.typeText(String(code.dropFirst(3)))
        let yes = app.alerts.buttons["Pair"]
        XCTAssertTrue(yes.waitForExistence(timeout: 10), "no question")
        app.alerts.buttons["Cancel"].tap()
        XCTAssertFalse(app.tabBars.firstMatch.waitForExistence(timeout: 1), "paired without a yes")
        app.buttons["pair.pair"].tap()
        XCTAssertTrue(yes.waitForExistence(timeout: 10), "not asked again")
        yes.tap()
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 15))
    }

    func testAPairingLinkDuringSetup() { pairByLinkDuringSetup(lang: "en", theme: "light") }

    func testAPairingLinkDuringSetupInChineseAndDark() { pairByLinkDuringSetup(lang: "zh", theme: "dark") }

    private func pairByLinkDuringSetup(lang: String, theme: String) {
        stubPost("/__stub/at?t=2026-10-07T01:30:00Z")
        stubPost("/__stub/class?in=50")
        let zh = lang == "zh"
        let name = { (state: String) in "setup-pair-\(state)-\(lang)-\(theme)" }
        let yes = zh ? "配对" : "Pair"
        let app = XCUIApplication.terminus(lang: lang, theme: theme)
        app.launch()
        start(app)
        let progress = app.descendants(matching: .any)["setup.progress"]
        XCTAssertTrue(progress.waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["setup.later"].waitForExistence(timeout: 10))
        app.buttons["setup.later"].tap()
        sleep(1)
        shot(name("0-before"), app)
        openPairLink("ZZZZZZ", app)
        let why = app.staticTexts["setup.pairError"]
        XCTAssertTrue(why.waitForExistence(timeout: 10), "a wrong code says nothing")
        shot(name("1-wrong"), app)
        let first = stubPairCode()
        openPairLink(first, app)
        XCTAssertTrue(app.alerts.buttons[yes].waitForExistence(timeout: 10), "no question")
        XCTAssertFalse(why.exists)
        shot(name("2-question"), app)
        app.alerts.buttons[zh ? "取消" : "Cancel"].tap()
        XCTAssertTrue(progress.waitForExistence(timeout: 5))
        XCTAssertFalse(app.alerts.firstMatch.exists)
        shot(name("3-cancelled"), app)
        openPairLink(first, app)
        XCTAssertTrue(app.alerts.buttons[yes].waitForExistence(timeout: 10), "not asked a second time")
        let second = stubPairCode()
        openPairLink(second, app)
        sleep(3)
        XCTAssertTrue(app.alerts.buttons[yes].waitForExistence(timeout: 10), "the second link's question")
        app.alerts.buttons[yes].tap()
        usleep(700_000)
        shot(name("4-pairing"), app)
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 15), "the first link's code was used up by the second's")
        XCTAssertTrue(app.descendants(matching: .any)["now.card"].waitForExistence(timeout: 15))
        shot(name("5-paired"), app)
    }

    private func openPairLink(_ code: String, _ app: XCUIApplication) {
        XCUIDevice.shared.system.open(URL(string: "terminus://pair?code=\(code)")!)
        let open = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.buttons["Open"]
        if open.waitForExistence(timeout: 5) { open.tap() }
    }

    func testPairingInEveryLook() {
        for (lang, theme) in looks {
            let app = XCUIApplication.terminus(lang: lang, theme: theme)
            app.launch()
            XCTAssertTrue(app.buttons["welcome.pair"].waitForExistence(timeout: 10))
            app.buttons["welcome.pair"].tap()
            let field = app.textFields["pair.code"]
            XCTAssertTrue(field.waitForExistence(timeout: 5))
            shot("pair-empty-\(lang)-\(theme)", app)
            field.typeText("ZZZZZZ")
            XCTAssertTrue(app.staticTexts["pair.error"].waitForExistence(timeout: 10))
            shot("pair-wrong-\(lang)-\(theme)", app)
            retype("TEST55", field)
            let yes = app.alerts.buttons.element(boundBy: 1)
            XCTAssertTrue(yes.waitForExistence(timeout: 10))
            yes.tap()
            XCTAssertTrue(app.staticTexts["pair.error"].waitForExistence(timeout: 10), "a full timetable says nothing")
            sleep(1)
            XCTAssertLessThanOrEqual(app.staticTexts["pair.error"].frame.maxY, app.buttons["pair.pair"].frame.minY, "hidden by the button")
            shot("pair-full-\(lang)-\(theme)", app)
            retype(stubPairCode(), field)
            XCTAssertTrue(yes.waitForExistence(timeout: 10))
            sleep(1)
            shot("pair-question-\(lang)-\(theme)", app)
            yes.tap()
            XCTAssertTrue(app.descendants(matching: .any)["now.card"].waitForExistence(timeout: 20))
            shot("pair-done-\(lang)-\(theme)", app)
            app.terminate()
        }
    }

    func testABackupBringsTheTimetableBack() {
        for (lang, theme) in looks {
            let app = XCUIApplication.terminus(lang: lang, theme: theme, extra: ["TERMINUS_TICKET": restoreTicket()])
            app.launch()
            XCTAssertTrue(app.descendants(matching: .any)["now.card"].waitForExistence(timeout: 20))
            shot("restore-done-\(lang)-\(theme)", app)
            app.terminate()
        }
    }

    func testABackupWithNoConnectionCanBeTriedAgainOrLeft() {
        for (lang, theme) in looks {
            let app = XCUIApplication.terminus(
                lang: lang, theme: theme, extra: ["TERMINUS_TICKET": "kept", "TERMINUS_API_BASE": "http://127.0.0.1:9"])
            app.launch()
            XCTAssertTrue(app.staticTexts["restore.failed"].waitForExistence(timeout: 30))
            shot("restore-failed-\(lang)-\(theme)", app)
            app.buttons["restore.again"].tap()
            XCTAssertTrue(app.staticTexts["restore.failed"].waitForExistence(timeout: 30))
            app.buttons["restore.leave"].tap()
            XCTAssertTrue(app.buttons["welcome.start"].waitForExistence(timeout: 5))
            app.terminate()
        }
    }

    func testABackupOfAFullTimetableCanBeTriedAgainOrPairedPast() {
        for (lang, theme) in looks {
            let app = XCUIApplication.terminus(lang: lang, theme: theme, extra: ["TERMINUS_TICKET": restoreTicket(devices: "full")])
            app.launch()
            let why = app.staticTexts["restore.failed"]
            XCTAssertTrue(why.waitForExistence(timeout: 30))
            shot("restore-full-\(lang)-\(theme)", app)
            app.buttons["restore.again"].tap()
            XCTAssertTrue(why.waitForExistence(timeout: 30))
            XCTAssertTrue(why.label.contains("5"))
            openPairLink(stubPairCode(), app)
            let yes = app.alerts.buttons.element(boundBy: 1)
            XCTAssertTrue(yes.waitForExistence(timeout: 10))
            yes.tap()
            XCTAssertTrue(app.descendants(matching: .any)["now.card"].waitForExistence(timeout: 20))
            XCTAssertFalse(why.exists)
            app.terminate()
        }
    }

    func testARefusedBackupStartsAtTheWelcomeScreen() {
        let app = XCUIApplication.terminus(extra: ["TERMINUS_TICKET": "refused"])
        app.launch()
        XCTAssertTrue(app.buttons["welcome.start"].waitForExistence(timeout: 15))
        shot("restore-refused-en", app)
        start(app)
        XCTAssertTrue(app.buttons["home.PGP"].waitForExistence(timeout: 10))
    }

    func testARemovedPhoneSaysSoOnTheWelcomeScreen() {
        for (lang, theme) in looks {
            let token = stubSession(devices: "several")
            let app = XCUIApplication.terminus(lang: lang, theme: theme, extra: ["TERMINUS_TOKEN": token])
            app.launch()
            XCTAssertTrue(app.descendants(matching: .any)["now.card"].waitForExistence(timeout: 20))
            removeEveryOtherDevice(than: pairedDevice(with: token))
            app.settingsTab.tap()
            let said = app.staticTexts.matching(NSPredicate(format: "label CONTAINS '150'")).firstMatch
            XCTAssertTrue(said.waitForExistence(timeout: 15), "nothing says why")
            XCTAssertTrue(app.buttons["welcome.start"].exists)
            sleep(1)
            shot("removed-\(lang)-\(theme)", app)
            app.terminate()
        }
    }

    private let looks = [("en", "light"), ("en", "dark"), ("zh", "light"), ("zh", "dark")]

    private func retype(_ code: String, _ field: XCUIElement) {
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 6))
        field.typeText(code)
    }

    private func start(_ app: XCUIApplication) {
        let start = app.buttons["welcome.start"]
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        start.tap()
    }

    private func dismissKeyboard(_ app: XCUIApplication) {
        guard app.keyboards.count > 0 else { return }
        app.swipeDown()
    }

    private func allowSystemAlert(_ app: XCUIApplication, tapping button: XCUIElement) {
        guard button.waitForExistence(timeout: 3) else { return }
        button.tap()
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        for label in ["Allow While Using App", "Allow"] {
            let b = springboard.alerts.buttons[label]
            if b.waitForExistence(timeout: 4) {
                b.tap()
                return
            }
        }
    }
}
