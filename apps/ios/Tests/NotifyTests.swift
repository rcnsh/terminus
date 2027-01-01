import SwiftUI
import UIKit
import UserNotifications
import XCTest

@testable import Terminus

@MainActor final class NotifyTests: XCTestCase {
    private var status = UNAuthorizationStatus.notDetermined
    private var answer = UNAuthorizationStatus.authorized
    private var liveAllowed = true
    private var prompts = 0
    private var checks = 0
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
        Push.status = {
            self.checks += 1
            return self.status
        }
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
        XCTAssertTrue(model.warns(.leave) && model.isOn(.leave) && TripPrefs.leaveAlerts)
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
        XCTAssertTrue(model.warns(.live) && model.isOn(.live))
        XCTAssertFalse(NotifyState.shared.isOn(.live))
        XCTAssertTrue(model.isOn(.leave) && !model.warns(.leave))
        model.openSettings(.live)
        XCTAssertEqual(opened, [UIApplication.openSettingsURLString])
        (liveAllowed, status) = (true, .denied)
        await model.cameBack()
        XCTAssertTrue(model.isOn(.live) && !model.warns(.live))
        XCTAssertTrue(model.warns(.leave))
    }

    func testABlockedSwitchCanBeTurnedOffWhichEndsItsWarning() async {
        (TripPrefs.leaveAlerts, TripPrefs.liveActivity) = (true, true)
        liveAllowed = false
        let model = await opened(status: .denied)
        for kind in [NotifyKind.leave, .live] {
            XCTAssertTrue(model.isOn(kind) && model.warns(kind))
            await model.turn(kind, false)
            XCTAssertFalse(model.isOn(kind) || model.warns(kind))
        }
        XCTAssertFalse(TripPrefs.leaveAlerts || TripPrefs.liveActivity)
        XCTAssertEqual([prompts, opened.count], [0, 0])
    }

    func testTurningASwitchOffForgetsItsVisitToSettings() async {
        let model = await opened(status: .denied)
        await model.turn(.leave, true)
        model.openSettings(.leave)
        await model.turn(.leave, false)
        XCTAssertFalse(model.warns(.leave))
        status = .authorized
        await model.cameBack()
        XCTAssertFalse(model.isOn(.leave) || TripPrefs.leaveAlerts)
    }

    func testOnlyTheSwitchWhoseButtonWasPressedTurnsOn() async {
        liveAllowed = false
        let model = await opened(status: .denied)
        await model.turn(.leave, true)
        await model.turn(.live, true)
        model.openSettings(.live)
        (liveAllowed, status) = (true, .authorized)
        await model.cameBack()
        XCTAssertTrue(model.isOn(.live) && !model.isOn(.leave))
        XCTAssertFalse(model.warns(.leave) || TripPrefs.leaveAlerts)
    }

    func testATapIsForgottenWhenItsPageOrTabOrAccountIsLeft() async {
        let model = await opened(status: .denied)
        await model.turn(.leave, true)
        model.openSettings(.leave)
        model.left()
        XCTAssertFalse(model.warns(.leave))
        status = .authorized
        await model.cameBack()
        XCTAssertFalse(model.isOn(.leave) || TripPrefs.leaveAlerts)
    }

    private func shown(_ model: NotifyModel) async -> UIWindow {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 400, height: 800))
        window.rootViewController = UIHostingController(rootView: SettingsNotificationsPane(model: model))
        window.isHidden = false
        window.layoutIfNeeded()
        await FakeServer.until("the pane looks") { model.access(.leave) == .blocked }
        return window
    }

    func testLeavingThePageForgetsItsTaps() async {
        status = .denied
        let model = NotifyModel()
        let window = await shown(model)
        await model.turn(.leave, true)
        XCTAssertTrue(model.warns(.leave))
        window.rootViewController = UIViewController()
        await FakeServer.until("the tap is forgotten") { !model.warns(.leave) }
        window.isHidden = true
    }

    func testAChangeMadeBesideTheOpenAppIsSeenWhenItsWindowIsUsedAgain() async {
        (status, TripPrefs.leaveAlerts) = (.denied, true)
        let model = NotifyModel()
        let window = await shown(model)
        window.traitOverrides.activeAppearance = .inactive
        window.layoutIfNeeded()
        await FakeServer.quiet()
        let before = checks
        status = .authorized
        await FakeServer.quiet()
        XCTAssertEqual(checks, before, "nothing is asked while Settings is in front")
        XCTAssertTrue(model.warns(.leave))
        window.traitOverrides.activeAppearance = .active
        window.layoutIfNeeded()
        await FakeServer.until("it is seen") { !model.warns(.leave) && model.justAllowed }
        window.isHidden = true
    }

    func testWhatTheServerIsToldFollowsTheChoiceAndNotTheBlock() async throws {
        let d = Shared.defaults
        let keys = ["push.apns", "push.sent", "push.sentAt", "push.for"]
        let before = keys.map { d.object(forKey: $0) }
        defer { for (k, v) in zip(keys, before) { d.set(v, forKey: k) } }
        for k in keys { d.removeObject(forKey: k) }
        d.set("apns:aa", forKey: "push.apns")
        func told() async throws -> [[Bool]] {
            await Push.send()
            await FakeServer.quiet()
            let sent = FakeServer.asked("POST /api/me/push").compactMap(\.body)
            FakeServer.forget()
            return try sent.compactMap {
                let body = try JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any]
                guard let alerts = body?["alerts"] as? Bool, let live = body?["live"] as? Bool else { return nil }
                return [alerts, live]
            }
        }
        (TripPrefs.leaveAlerts, TripPrefs.liveActivity) = (true, true)
        let model = await opened(status: .authorized)
        let first = try await told()
        XCTAssertEqual(first, [[true, true]])
        (status, liveAllowed) = (.denied, false)
        await model.cameBack()
        let blocked = try await told()
        XCTAssertEqual(blocked, [], "blocking tells it nothing new")
        await model.turn(.leave, false)
        let off = try await told()
        XCTAssertEqual(off, [[false, true]])
        await model.turn(.leave, true)
        model.openSettings(.leave)
        await model.cameBack()
        let tapped = try await told()
        XCTAssertEqual(tapped, [], "a tap that stays off tells it nothing")
        (status, liveAllowed) = (.authorized, true)
        await model.cameBack()
        let allowed = try await told()
        XCTAssertEqual(allowed, [], "allowing tells it nothing when nothing was chosen")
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

    func testSetupForgetsTheVisitWhenItsPageIsLeft() async {
        let setup = OnboardingModel()
        status = .denied
        await setup.turnOnAlerts()
        XCTAssertEqual(opened.count, 1)
        setup.leftAlerts()
        status = .authorized
        await setup.refreshAlerts()
        XCTAssertFalse(setup.alertsOn || TripPrefs.leaveAlerts)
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
