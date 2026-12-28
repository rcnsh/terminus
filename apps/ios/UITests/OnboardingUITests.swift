import XCTest

@MainActor
final class OnboardingUITests: XCTestCase {
    nonisolated override func setUp() {
        continueAfterFailure = false
        stubPost("/__stub/reset")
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
        XCTAssertTrue(app.buttons["Get started"].waitForExistence(timeout: 10))
        app.buttons["welcome.lang.zh"].tap()
        XCTAssertTrue(app.buttons["开始"].waitForExistence(timeout: 5))
        app.buttons["welcome.lang.en"].tap()
        XCTAssertTrue(app.buttons["Get started"].waitForExistence(timeout: 5))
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
            XCTAssertTrue(app.buttons["welcome.signIn"].waitForExistence(timeout: 5))
            XCTAssertEqual(app.buttons["welcome.start"].label, lang == "en" ? "Get started" : "开始")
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

    func testGetStartedThroughSetup() {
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
        link.typeText("https://nusmods.com/timetable/sem-1/share?CS2030=LAB:1,TUT:1,LEC:1")
        app.buttons["classes.import"].tap()
        XCTAssertTrue(app.staticTexts["classes.summary"].waitForExistence(timeout: 15))
        dismissKeyboard(app)
        shot("setup-2-classes-imported", app)
        let skip = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'classes.skip.'"))
        XCTAssertEqual(skip.count, 1)
        let search = app.textFields["Choose a stop"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("COM3")
        let result = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'COM3'")).firstMatch
        XCTAssertTrue(result.waitForExistence(timeout: 5))
        shot("setup-2-classes-placing", app)
        result.tap()
        XCTAssertEqual(skip.count, 0)
        dismissKeyboard(app)
        shot("setup-2-classes-week", app)
        app.buttons["setup.next"].tap()

        XCTAssertTrue(app.buttons["setup.back"].waitForExistence(timeout: 5))
        shot("setup-3-alerts", app)
        allowSystemAlert(app, tapping: app.buttons["alerts.notify"])
        allowSystemAlert(app, tapping: app.buttons["alerts.location"])
        XCTAssertTrue(app.descendants(matching: .any)["alerts.location.done"].waitForExistence(timeout: 10))
        shot("setup-3-alerts-done", app)
        app.buttons["setup.next"].tap()
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 10))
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
            app.buttons["classes.import"].tap()
            XCTAssertTrue(app.staticTexts["classes.summary"].waitForExistence(timeout: 15))
            dismissKeyboard(app)
            shot("look-\(lang)-\(theme)-2-classes", app)
            app.buttons["setup.next"].tap()
            XCTAssertTrue(
                app.buttons["alerts.notify"].waitForExistence(timeout: 5) || app.descendants(matching: .any)["alerts.notify.done"].exists)
            shot("look-\(lang)-\(theme)-3-alerts", app)
            app.buttons["setup.skipAll"].tap()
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

    func testSignInWithTheCode() {
        let app = XCUIApplication.terminus(lang: "en", theme: "light")
        app.launch()
        XCTAssertTrue(app.buttons["welcome.signIn"].waitForExistence(timeout: 10))
        app.buttons["welcome.signIn"].tap()
        let email = app.textFields["signIn.email"]
        XCTAssertTrue(email.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["signIn.action"].isEnabled)
        email.typeText("you@u")
        XCTAssertFalse(app.buttons["signIn.action"].isEnabled, "not an address yet")
        email.typeText(".nus.edu")
        shot("signin-1-email", app)
        let before = logLines()
        app.buttons["signIn.action"].tap()
        let field = app.textFields["signIn.code"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        let (code, _) = signInEmail(after: before)
        shot("signin-2-waiting", app)
        field.typeText(code == "222222" ? "333333" : "222222")
        XCTAssertTrue(app.staticTexts["signIn.message"].waitForExistence(timeout: 10))
        shot("signin-3-wrong-code", app)
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 6))
        field.typeText(code)
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 15))
    }

    func testSignInApprovedFromTheEmail() {
        let app = XCUIApplication.terminus(lang: "zh", theme: "dark")
        app.launch()
        XCTAssertTrue(app.buttons["welcome.signIn"].waitForExistence(timeout: 10))
        app.buttons["welcome.signIn"].tap()
        let email = app.textFields["signIn.email"]
        XCTAssertTrue(email.waitForExistence(timeout: 5))
        email.typeText("new\(Int.random(in: 10_000...99_999))@u.nus.edu")
        let before = logLines()
        app.buttons["signIn.action"].tap()
        let match = app.descendants(matching: .any).matching(identifier: "signIn.match").firstMatch
        XCTAssertTrue(match.waitForExistence(timeout: 10))
        dismissKeyboard(app)
        shot("signin-zh-dark-waiting", app)
        let (_, link) = signInEmail(after: before)
        let number = match.label.components(separatedBy: CharacterSet.decimalDigits.inverted).joined()
        approve(link: link, number: number)
        XCTAssertTrue(app.descendants(matching: .any)["setup.progress"].waitForExistence(timeout: 15))
        shot("signin-zh-dark-then-setup", app)
    }

    func testDifferentEmailAndBack() {
        let app = XCUIApplication.terminus(lang: "en")
        app.launch()
        XCTAssertTrue(app.buttons["welcome.signIn"].waitForExistence(timeout: 10))
        app.buttons["welcome.signIn"].tap()
        let email = app.textFields["signIn.email"]
        XCTAssertTrue(email.waitForExistence(timeout: 5))
        email.typeText("other\(Int.random(in: 10_000...99_999))@u.nus.edu")
        app.buttons["signIn.action"].tap()
        XCTAssertTrue(app.buttons["Use a different email"].waitForExistence(timeout: 10))
        app.buttons["Use a different email"].tap()
        XCTAssertTrue(app.textFields["signIn.email"].waitForExistence(timeout: 5))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.buttons["welcome.start"].waitForExistence(timeout: 5))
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
        let code = freshPairCode()
        field.typeText(String(code.prefix(3)))
        shot("pair-3-typing", app)
        field.typeText(String(code.dropFirst(3)))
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
        let first = freshPairCode()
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
        let second = freshPairCode()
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

    func testPairAndSignInLooks() {
        let app = XCUIApplication.terminus(lang: "zh", theme: "dark")
        app.launch()
        XCTAssertTrue(app.buttons["welcome.pair"].waitForExistence(timeout: 10))
        app.buttons["welcome.pair"].tap()
        let field = app.textFields["pair.code"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.typeText("TES")
        shot("pair-zh-dark", app)
        app.navigationBars.buttons.firstMatch.tap()
        app.buttons["welcome.signIn"].tap()
        XCTAssertTrue(app.textFields["signIn.email"].waitForExistence(timeout: 5))
        shot("signin-zh-dark-email", app)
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

    private var logPath: String { ProcessInfo.processInfo.environment["TERMINUS_STUB_LOG"] ?? "/tmp/stub-onboarding.log" }

    private func logLines() -> Int {
        ((try? String(contentsOfFile: logPath, encoding: .utf8)) ?? "").components(separatedBy: "\n").count
    }

    private func signInEmail(after: Int) -> (String, String) {
        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline {
            let lines = ((try? String(contentsOfFile: logPath, encoding: .utf8)) ?? "").components(separatedBy: "\n")
            if let line = lines.dropFirst(max(0, after - 1)).last(where: { $0.hasPrefix("sign-in code:") }) {
                let parts = line.split(separator: " ").map(String.init)
                if let i = parts.firstIndex(of: "code:"), let l = parts.firstIndex(of: "link:"), i + 1 < parts.count, l + 1 < parts.count {
                    return (parts[i + 1], parts[l + 1])
                }
            }
            Thread.sleep(forTimeInterval: 0.3)
        }
        XCTFail("no sign-in email in \(logPath)")
        return ("", "")
    }

    private func approve(link: String, number: String) {
        guard let url = URL(string: link),
            let r = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "r" })?.value
        else {
            return XCTFail("bad link \(link)")
        }
        var req = URLRequest(url: URL(string: stub + "/auth/approve")!)
        req.httpMethod = "POST"
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "content-type")
        req.httpBody = Data("r=\(r)&n=\(number)".utf8)
        XCTAssertEqual(send(req), 200)
    }

    private func freshPairCode() -> String {
        let (token, _) = stubSession()
        let code = apiJSON("POST", "/api/me/pair-code", token: token, body: [:])?["code"] as? String ?? ""
        XCTAssertEqual(code.count, 6)
        return code
    }

    private func send(_ req: URLRequest) -> Int {
        final class Box: @unchecked Sendable { var status = 0 }
        let box = Box()
        let done = DispatchSemaphore(value: 0)
        URLSession.shared.dataTask(with: req) { _, resp, _ in
            box.status = (resp as? HTTPURLResponse)?.statusCode ?? 0
            done.signal()
        }.resume()
        done.wait()
        return box.status
    }
}
