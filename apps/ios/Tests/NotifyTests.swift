import UIKit
import UserNotifications
import XCTest

@testable import Terminus

@MainActor final class NotifyTests: XCTestCase {
    private var status = UNAuthorizationStatus.notDetermined
    private var answer = UNAuthorizationStatus.authorized
    private var liveAllowed = true
    private var prompts = 0
    private var opened: [String] = []
    private var undo: () -> Void = {}

    override func setUp() async throws {
        await FakeServer.signIn()
        let seams = (Push.status, Push.request, Push.liveAllowed, Push.open)
        let prefs = (TripPrefs.leaveAlerts, TripPrefs.liveActivity)
        undo = {
            (Push.status, Push.request, Push.liveAllowed, Push.open) = seams
            (TripPrefs.leaveAlerts, TripPrefs.liveActivity) = prefs
        }
        Push.status = { self.status }
        Push.request = {
            self.prompts += 1
            self.status = self.answer
            return self.status == .authorized
        }
        Push.liveAllowed = { self.liveAllowed }
        Push.open = { self.opened.append($0.absoluteString) }
        (TripPrefs.leaveAlerts, TripPrefs.liveActivity) = (false, false)
        await Push.checkPermission()
    }

    override func tearDown() async throws {
        undo()
        await Push.checkPermission()
        await FakeServer.signOut()
    }

    private func opened(status: UNAuthorizationStatus) async -> NotifyModel {
        self.status = status
        let model = NotifyModel()
        await model.opened()
        return model
    }

    func testAFirstTapAsks() async {
        let model = await opened(status: .notDetermined)
        XCTAssertFalse(model.warns(.leave))
        await model.turn(.leave, true)
        XCTAssertEqual(prompts, 1)
        XCTAssertTrue(model.isOn(.leave) && TripPrefs.leaveAlerts)
        XCTAssertFalse(model.justAllowed)
        XCTAssertFalse(model.isOn(.live))
    }

    func testAllowingFromThePromptSaysNothingMore() async {
        let model = await opened(status: .notDetermined)
        Push.request = {
            self.status = .authorized
            await model.cameBack()
            return true
        }
        await model.turn(.leave, true)
        XCTAssertTrue(model.isOn(.leave))
        XCTAssertFalse(model.justAllowed)
    }

    func testARefusalWarnsAndOpensSettingsOnlyWhenAsked() async {
        let model = await opened(status: .notDetermined)
        answer = .denied
        await model.turn(.leave, true)
        XCTAssertTrue(model.warns(.leave) && !model.isOn(.leave))
        XCTAssertEqual(model.access(.leave), .blocked)
        XCTAssertEqual(opened, [])
        model.openSettings(.leave)
        XCTAssertEqual(opened, [UIApplication.openNotificationSettingsURLString])
    }

    func testComingBackAllowedFromSettingsTurnsOnOnlyTheTappedSwitch() async {
        let model = await opened(status: .denied)
        await model.turn(.leave, true)
        model.openSettings(.leave)
        status = .authorized
        await model.cameBack()
        XCTAssertTrue(model.isOn(.leave) && model.justAllowed)
        XCTAssertFalse(model.warns(.leave) || model.isOn(.live))
    }

    func testAllowingWithoutBeingSentTurnsNothingOn() async {
        let model = await opened(status: .denied)
        await model.turn(.leave, true)
        status = .authorized
        await model.cameBack()
        XCTAssertTrue(model.justAllowed)
        XCTAssertFalse(model.isOn(.leave) || model.warns(.leave) || TripPrefs.leaveAlerts)
    }

    func testComingBackStillBlockedKeepsTheWarningAndForgetsTheVisit() async {
        let model = await opened(status: .denied)
        await model.turn(.leave, true)
        model.openSettings(.leave)
        await model.cameBack()
        XCTAssertTrue(model.warns(.leave))
        XCTAssertFalse(model.justAllowed)
        status = .authorized
        await model.cameBack()
        XCTAssertFalse(model.isOn(.leave))
    }

    func testRemindersBlockedInTheBackgroundKeepTheRidersChoice() async {
        TripPrefs.leaveAlerts = true
        let model = await opened(status: .authorized)
        XCTAssertTrue(model.isOn(.leave))
        status = .denied
        await model.cameBack()
        XCTAssertTrue(model.warns(.leave) && !model.isOn(.leave) && TripPrefs.leaveAlerts)
        XCTAssertFalse(NotifyState.shared.isOn(.leave))
        status = .authorized
        await model.cameBack()
        XCTAssertTrue(model.isOn(.leave) && !model.warns(.leave))
    }

    func testLiveActivitiesOffLeavesRemindersAlone() async {
        (TripPrefs.leaveAlerts, TripPrefs.liveActivity) = (true, true)
        let model = await opened(status: .authorized)
        liveAllowed = false
        await model.cameBack()
        XCTAssertTrue(model.warns(.live) && !model.isOn(.live))
        XCTAssertTrue(model.isOn(.leave) && !model.warns(.leave))
        model.openSettings(.live)
        XCTAssertEqual(opened, [UIApplication.openSettingsURLString])
        (liveAllowed, status) = (true, .denied)
        await model.cameBack()
        XCTAssertTrue(model.isOn(.live) && !model.warns(.live))
        XCTAssertTrue(model.warns(.leave))
    }

    func testTheLiveSwitchTurnsOnOnceLiveActivitiesAreAllowed() async {
        liveAllowed = false
        let model = await opened(status: .denied)
        await model.turn(.live, true)
        XCTAssertEqual(prompts, 0)
        XCTAssertTrue(model.warns(.live) && !TripPrefs.liveActivity)
        model.openSettings(.live)
        liveAllowed = true
        await model.cameBack()
        XCTAssertTrue(model.isOn(.live))
        XCTAssertFalse(model.justAllowed || model.warns(.leave))
    }

    func testTheNoteGoesByItself() async {
        let model = await opened(status: .denied)
        model.saysFor = .milliseconds(20)
        status = .authorized
        await model.cameBack()
        XCTAssertTrue(model.justAllowed)
        for _ in 0..<200 where model.justAllowed { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertFalse(model.justAllowed)
    }

    func testSetupSendsABlockedRiderToSettingsAndTurnsRemindersOnWhenTheyComeBackAllowed() async {
        let setup = OnboardingModel()
        answer = .denied
        await setup.turnOnAlerts()
        XCTAssertTrue(setup.notificationsRefused && !setup.alertsOn)
        XCTAssertEqual(opened, [])
        await setup.turnOnAlerts()
        XCTAssertEqual([prompts, opened.count], [1, 1])
        await setup.refreshAlerts()
        XCTAssertTrue(setup.notificationsRefused && !setup.alertsOn)
        await setup.turnOnAlerts()
        status = .authorized
        await setup.refreshAlerts()
        XCTAssertTrue(setup.alertsOn && TripPrefs.leaveAlerts && !setup.notificationsRefused)
    }

    func testSetupLeavesRemindersOffWhenTheyWereAllowedSomeOtherWay() async {
        status = .denied
        let setup = OnboardingModel()
        await setup.refreshAlerts()
        status = .authorized
        await setup.refreshAlerts()
        XCTAssertFalse(setup.alertsOn || setup.notificationsRefused || TripPrefs.leaveAlerts)
    }
}
