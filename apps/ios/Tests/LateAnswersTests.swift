import XCTest

@testable import Terminus

private let signal = "POST /api/me/signal"
private let step = "POST /api/me/step"
private let choice = "POST /api/me/choice"
private let history = "DELETE /api/me/history"
private let device = "DELETE /api/me/devices/d1"
private let export = "GET /api/me/export"
private let pairCode = "POST /api/me/pair-code"
private let deletion = "DELETE /api/me"
private let (first, second) = ("first-token", "second-token")

@MainActor final class LateAnswersTests: XCTestCase {
    private let app = AppModel.shared
    private let settings = SettingsModel.shared
    private let real = Locator.shared

    override func setUp() async throws {
        app.clearLocal()
        await CampusStore.shared.readKept()
        FakeServer.start(FakeServer.account)
        Locator.shared = Locator(manager: FakeManager())
        await FakeServer.untilNowIsUp { app.signedIn(token: first, anonymous: true) }
        await FakeServer.quiet()
    }

    override func tearDown() async throws {
        for line in [signal, step, choice, history, device, export, pairCode, deletion] { FakeServer.release(line) }
        Locator.shared = real
        await FakeServer.signOut()
    }

    private func failsForTheNextAccount(_ line: String, _ press: () -> Void) async {
        FakeServer.reply(line, .init(status: 500, body: #"{"error":"It broke"}"#))
        FakeServer.hold(line)
        press()
        await FakeServer.until("sent") { FakeServer.waiting(line) == 1 }
        app.signedIn(token: second, anonymous: false, email: "b@u.nus.edu")
        await FakeServer.until("the next account's card") { app.plan != nil && !app.loading }
        FakeServer.release(line)
        await FakeServer.quiet()
        XCTAssertNil(app.error)
        XCTAssertNil(settings.message)
        XCTAssertEqual(TokenStore.read(), second)
    }

    private func untilKept(_ label: String) {
        for _ in 0..<5000 where WidgetStore.plan()?.0.label != label { usleep(1000) }
    }

    func testABackgroundCardThatLandsAsTheAccountChangesIsNotUsed() async {
        FakeServer.reply(FakeServer.next, .init(body: #"{"label":"Late card","mode":"trip","places":[]}"#))
        FakeServer.hold(FakeServer.next)
        let refresh = Task { await TripSync.refresh(force: true) }
        await FakeServer.until("asked in the background") { FakeServer.waiting(FakeServer.next) == 1 }
        FakeServer.release(FakeServer.next)
        untilKept("Late card")
        XCTAssertEqual(WidgetStore.plan()?.0.label, "Late card")
        app.signedIn(token: second, anonymous: false, email: "b@u.nus.edu")
        let used = await refresh.value
        XCTAssertFalse(used)
    }

    func testAButtonsFailureIsNotShownToTheNextAccount() async throws {
        let action = try JSONDecoder().decode(CardAction.self, from: Data(#"{"id":"going","label":"","trip":"a"}"#.utf8))
        await failsForTheNextAccount(signal) { app.signal(action) }
    }

    func testAStepsFailureIsNotShownToTheNextAccount() async throws {
        let s = try JSONDecoder().decode(
            Step.self, from: Data(#"{"trip":"a","moved":false,"earlierLabel":"","laterLabel":"","bestLabel":""}"#.utf8))
        await failsForTheNextAccount(step) { app.step(s, to: nil, dir: "later") }
    }

    func testAChoicesFailureIsNotShownToTheNextAccount() async throws {
        let s = try JSONDecoder().decode(Suggestion.self, from: Data(#"{"id":"s","text":"","accept":"","dismiss":""}"#.utf8))
        await failsForTheNextAccount(choice) { app.choose(s, accept: true) }
    }

    func testSettingsFailuresAreNotShownToTheNextAccount() async throws {
        await failsForTheNextAccount(history) { settings.clearHistory() }
    }

    func testAnOlderListOfChoicesDoesNotBringBackAnUndoneOne() async throws {
        let old = FakeServer.Reply(body: #"{"choices":[{"trip":"1:600:COM3","pref":"skip"}],"history":4}"#)
        for press in ["undo", "clear"] {
            FakeServer.reply(FakeServer.choices, old)
            await settings.loadChoices()
            let made = try XCTUnwrap(settings.choices.first)
            XCTAssertEqual(settings.history, 4)
            FakeServer.hold(FakeServer.choices)
            defer { FakeServer.release(FakeServer.choices) }
            let older = Task { await settings.loadChoices() }
            await FakeServer.until("asked") { FakeServer.waiting(FakeServer.choices) == 1 }
            if press == "undo" { settings.undoChoice(made) } else { settings.clearHistory() }
            await FakeServer.until("asked again") { FakeServer.waiting(FakeServer.choices) == 2 }
            FakeServer.release(FakeServer.choices, nth: 0)
            await older.value
            XCTAssertEqual(settings.choices.count, press == "undo" ? 0 : 1, press)
            XCTAssertEqual(settings.history, press == "undo" ? 4 : 0, press)
            FakeServer.reply(FakeServer.choices, .init(body: #"{"choices":[],"history":0}"#))
            FakeServer.release(FakeServer.choices)
            await FakeServer.until("the newest") { settings.choices.isEmpty && settings.history == 0 }
        }
    }

    func testARemovedDevicesFailureIsNotShownToTheNextAccount() async throws {
        let d = try JSONDecoder().decode(Device.self, from: Data(#"{"id":"d1","name":"Mac","current":false}"#.utf8))
        await failsForTheNextAccount(device) { settings.removeDevice(d) }
    }

    func testAnAccountWithoutAnEmailListsItsWatchAndCanRemoveIt() async throws {
        FakeServer.reply(FakeServer.me, .init(body: #"{"email":null,"anonymous":true}"#))
        FakeServer.reply(
            FakeServer.devices,
            .init(body: #"{"devices":[{"id":"d0","name":"iPhone","current":true},{"id":"d1","name":"Watch","current":false}]}"#))
        await settings.refresh()
        XCTAssertNil(app.email)
        let devices = try XCTUnwrap(settings.devices)
        XCTAssertEqual(devices.map(\.id), ["d0", "d1"])
        XCTAssertEqual(devices.map { SettingsDevicesPane.canRemove($0, email: nil) }, [false, true])
        XCTAssertEqual(devices.map { SettingsDevicesPane.canRemove($0, email: "a@u.nus.edu") }, [true, true])
        settings.removeDevice(devices[1])
        await FakeServer.until("it is removed") { !FakeServer.asked(device).isEmpty }
    }

    func testAPairingCodesFailureIsNotShownToTheNextAccount() async {
        await failsForTheNextAccount(pairCode) { settings.newPairCode() }
    }

    func testAnotherAccountsRequestDoesNotFreeTheNextOnesButtons() async {
        FakeServer.hold(pairCode)
        settings.newPairCode()
        await FakeServer.until("sent") { FakeServer.waiting(pairCode) == 1 }
        app.signedIn(token: second, anonymous: false, email: "b@u.nus.edu")
        await FakeServer.whileHeld()
        settings.newPairCode()
        await FakeServer.until("the next one's") { FakeServer.waiting(pairCode) == 2 }
        FakeServer.release(pairCode, nth: 0)
        await FakeServer.whileHeld()
        XCTAssertTrue(settings.busy)
    }

    func testOneAccountsDownloadIsNotGivenToTheNext() async {
        FakeServer.reply(export, .init(body: #"{"timetable":"of the first"}"#))
        FakeServer.hold(export)
        let asked = Task { await settings.export() }
        await FakeServer.until("sent") { FakeServer.waiting(export) == 1 }
        app.signedIn(token: second, anonymous: false, email: "b@u.nus.edu")
        FakeServer.release(export)
        let data = await asked.value
        XCTAssertNil(data)
    }

    func testAWatchIsNotSetUpWithASignedOutAccount() async {
        FakeServer.reply(pairCode, .init(body: #"{"code":"ABC234"}"#))
        FakeServer.hold(pairCode)
        let link = WatchLink.shared
        link.closed()
        link.setUp(token: first)
        await FakeServer.until("sent") { FakeServer.waiting(pairCode) == 1 }
        app.signOut()
        FakeServer.release(pairCode)
        await FakeServer.until("done") { !link.sending }
        XCTAssertNil(link.result, "it went no further")
    }
}
