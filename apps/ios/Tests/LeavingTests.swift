import XCTest

@testable import Terminus

private let logout = "POST /api/auth/logout"
private let delete = "DELETE /api/me"
private let token = "first-token"

@MainActor final class LeavingTests: XCTestCase {
    private let app = AppModel.shared
    private let settings = SettingsModel.shared

    override func setUp() async throws {
        app.clearLocal()
        await FakeServer.signIn()
        app.signedIn(token: token, devices: 1)
        await FakeServer.quiet()
        FakeServer.forget()
    }

    override func tearDown() async throws {
        FakeServer.release(logout)
        FakeServer.fail(logout, nil)
        FakeServer.fail(FakeServer.me, nil)
        await FakeServer.signOut()
    }

    private func devices(_ n: Int) {
        FakeServer.reply(FakeServer.me, .init(body: #"{"devices":\#(n)}"#))
        let list = (1...n).map { #"{"id":"p\#($0)","platform":"ios","watch":false,"current":\#($0 == 1)}"# }
        FakeServer.reply(FakeServer.devices, .init(body: #"{"devices":[\#(list.joined(separator: ","))]}"#))
    }

    private func asked(deleting: Bool) async -> SettingsModel.Leaving? {
        settings.leaving = nil
        settings.askToLeave(deleting: deleting)
        await FakeServer.until("answered") { !settings.busy }
        return settings.leaving
    }

    private func english(_ way: SettingsModel.Leaving) -> String {
        let was = Lang.pref
        defer { Lang.pref = was }
        Lang.pref = "en"
        return SettingsAccountPane.message(way)
    }

    func testTheOnlyDeviceCanOnlyDelete() async {
        devices(1)
        await settings.refresh()
        XCTAssertFalse(app.sharesTimetable)
        let way = await asked(deleting: true)
        XCTAssertEqual(way, .delete(others: false))
        XCTAssertEqual(
            english(.delete(others: false)),
            "This deletes your timetable, favourites and settings. Any API keys will stop working. This cannot be undone.")
    }

    func testADeviceAmongOthersCanUnpairOrDeleteEverywhere() async {
        devices(2)
        let unpair = await asked(deleting: false)
        XCTAssertTrue(app.sharesTimetable)
        XCTAssertEqual(unpair, .unpair)
        let everywhere = await asked(deleting: true)
        XCTAssertEqual(everywhere, .delete(others: true))
        XCTAssertEqual(
            english(.delete(others: true)),
            "This deletes your timetable, favourites and settings on all your devices. Any API keys will stop working. This cannot be undone."
        )
        XCTAssertEqual(
            english(.unpair), "Your timetable stays on your other devices. Pair again with a code from one of them.")
    }

    func testTheLastDeviceLeftIsNotToldItsTimetableStays() async {
        devices(2)
        await settings.refresh()
        XCTAssertTrue(app.sharesTimetable)
        devices(1)
        let way = await asked(deleting: false)
        XCTAssertNil(way)
        XCTAssertFalse(app.sharesTimetable)
        XCTAssertNotNil(settings.message)
    }

    func testNothingIsAskedWhenTheCountCannotBeRead() async {
        devices(2)
        await settings.refresh()
        FakeServer.fail(FakeServer.me, .notConnectedToInternet)
        let way = await asked(deleting: false)
        XCTAssertNil(way)
        XCTAssertNotNil(settings.message)
        XCTAssertEqual(TokenStore.read(), token)
    }

    func testDeleteAlwaysWarnsAboutKeysInChinese() {
        let was = Lang.pref
        defer { Lang.pref = was }
        Lang.pref = "zh"
        for others in [true, false] {
            XCTAssertTrue(SettingsAccountPane.message(.delete(others: others)).contains("如有 API 密钥也会失效"))
        }
    }

    func testAnOutdatedAppCanStillDeleteItsData() async {
        devices(2)
        await settings.refresh()
        FakeServer.reply(FakeServer.me, .init(status: 426, body: "{}"))
        defer { Outdated.served() }
        let unpair = await asked(deleting: false)
        XCTAssertNil(unpair)
        let way = await asked(deleting: true)
        XCTAssertEqual(way, .delete(others: true))
        FakeServer.reply(delete, .init(body: #"{"ok":true}"#))
        settings.deleteAccount()
        await FakeServer.until("deleted") { !app.paired }
        XCTAssertEqual(FakeServer.asked(delete).count, 1)
    }

    func testAnOutdatedAppThatKnowsOfNoOtherDeviceDeletesItsOwn() async {
        FakeServer.reply(FakeServer.me, .init(status: 426, body: "{}"))
        defer { Outdated.served() }
        let way = await asked(deleting: true)
        XCTAssertEqual(way, .delete(others: false))
    }

    func testUnpairingEndsThisDeviceAlone() async {
        FakeServer.hold(logout)
        settings.unpair()
        settings.unpair()
        await FakeServer.until("waiting") { FakeServer.waiting(logout) == 1 }
        XCTAssertEqual(TokenStore.read(), token)
        XCTAssertTrue(settings.busy)
        FakeServer.release(logout)
        await FakeServer.until("ended") { !app.paired }
        XCTAssertNil(app.signedOutReason, "it was asked for")
        XCTAssertEqual(FakeServer.asked(logout).map(\.token), [token])
        XCTAssertNil(FakeServer.asked(logout).first?.query)
        XCTAssertEqual(FakeServer.asked(delete), [])
    }

    func testUnpairingOfflineKeepsTheSetupWithoutQueuingDeletion() async {
        FakeServer.fail(logout, .notConnectedToInternet)
        settings.unpair()
        await FakeServer.until("offline") { !settings.busy && settings.message != nil }
        XCTAssertEqual(TokenStore.read(), token)
        XCTAssertNotNil(RestoreTicket.read())
        XCTAssertFalse(TokenStore.ended.contains(token))
        await SignOuts.resume()
        XCTAssertEqual(FakeServer.asked(logout).count, 1)
    }

    func testAnotherDeviceCanLeaveWhileUnpairIsOnScreen() async {
        devices(2)
        let way = await asked(deleting: false)
        XCTAssertEqual(way, .unpair)
        devices(1)
        FakeServer.reply(logout, .init(status: 409))
        FakeServer.forget()
        settings.unpair()
        await FakeServer.until("refused") { !settings.busy }
        XCTAssertEqual(FakeServer.asked(logout).count, 1)
        XCTAssertNil(FakeServer.asked(logout).first?.query)
        XCTAssertEqual(FakeServer.asked(FakeServer.devices).count, 1)
        XCTAssertEqual(settings.devices?.count, 1)
        XCTAssertEqual(TokenStore.read(), token)
        XCTAssertNotNil(RestoreTicket.read())
        XCTAssertFalse(app.sharesTimetable)
        XCTAssertNotNil(settings.message)
        XCTAssertFalse(TokenStore.ended.contains(token))
    }

    func testAnOlderCountCannotUndoALastDeviceRefusal() async {
        devices(2)
        FakeServer.hold(FakeServer.me)
        let old = Task { await app.refreshMe() }
        await FakeServer.until("asking") { FakeServer.waiting(FakeServer.me) == 1 }
        devices(1)
        FakeServer.reply(logout, .init(status: 409))
        settings.unpair()
        await FakeServer.until("refused") { !settings.busy }
        devices(2)
        FakeServer.release(FakeServer.me)
        await old.value
        XCTAssertEqual(app.devices, 1)
    }

    func testALateLogoutDoesNotClearANewSetup() async {
        FakeServer.hold(logout)
        settings.unpair()
        await FakeServer.until("waiting") { FakeServer.waiting(logout) == 1 }
        app.signedIn(token: "other-token")
        FakeServer.release(logout)
        await FakeServer.quiet()
        XCTAssertEqual(app.token, "other-token")
    }

    func testDeletingClearsThePhoneOnceItIsDone() async {
        FakeServer.reply(delete, .init(status: 503))
        settings.deleteAccount()
        await FakeServer.until("it says why") { settings.message != nil && !settings.busy }
        XCTAssertTrue(app.paired)
        FakeServer.reply(delete, .init(body: #"{"ok":true}"#))
        settings.deleteAccount()
        await FakeServer.until("deleted") { !app.paired }
        XCTAssertNil(TokenStore.read())
        XCTAssertEqual(FakeServer.asked(logout), [])
    }

    func testAWatchIsShownUnderItsPhoneAndNotCounted() throws {
        let list = try JSONDecoder().decode(
            [Device].self,
            from: Data(
                #"""
                [{"id":"w2","watch":true,"phone":"gone"},{"id":"w1","watch":true,"phone":"p2"},
                 {"id":"p1","watch":false,"phone":null},{"id":"p2","watch":false},{"id":"b1","platform":"web","watch":false},{"id":"new","installing":true}]
                """#.utf8))
        XCTAssertEqual(settingsInOrder(list).map(\.id), ["p1", "p2", "w1", "b1", "new", "w2"])
        XCTAssertEqual(settingsCounted(list), 3)
    }

    func testRemovingAPhoneTakesItsWatchOffTheList() async throws {
        let phone = #"{"id":"p1","platform":"ios","watch":false,"current":true}"#
        let other = #"{"id":"p2","platform":"ios","watch":false},{"id":"w2","platform":"ios","watch":true,"phone":"p2"}"#
        devices(2)
        FakeServer.reply(FakeServer.devices, .init(body: #"{"devices":[\#(phone),\#(other)]}"#))
        await settings.refresh()
        XCTAssertEqual(app.devices, 2)
        FakeServer.reply(FakeServer.devices, .init(body: #"{"devices":[\#(phone)]}"#))
        settings.removeDevice(try XCTUnwrap(settings.devices?[1]))
        await FakeServer.until("gone") { settings.devices?.count == 1 }
        XCTAssertEqual(app.devices, 1, "this phone is the only one again")
        XCTAssertEqual(FakeServer.asked("DELETE /api/me/devices/p2").count, 1)
    }

    func testARemovedPhoneGoesBackToWelcomeAndSaysWhatHappened() async {
        app.select(.code("COM3", label: "COM3"))
        RestoreTicket.keep("ticket", for: token)
        await FakeServer.quiet()
        FakeServer.refuse(token)
        await app.load(restart: true)
        XCTAssertFalse(app.paired)
        XCTAssertFalse(app.inSetup)
        XCTAssertEqual(app.signedOutReason, signedOutHere)
        XCTAssertNil(TokenStore.read())
        XCTAssertNil(Shared.lastAnswer)
        XCTAssertTrue(app.added.isEmpty)
        XCTAssertNil(RestoreTicket.read())
        XCTAssertEqual(AppModel().signedOutReason, signedOutHere, "still said after a relaunch")
        app.signedIn(token: "next-token")
        XCTAssertNil(app.signedOutReason)
        XCTAssertNil(AppModel().signedOutReason)
    }

    func testTheContactLineIsSentOnlyWhenThereIsOne() async throws {
        let line = "POST /api/me/feedback"
        func sent() throws -> [String: Any] {
            let body = try XCTUnwrap(FakeServer.asked(line).last?.body)
            return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any])
        }
        let failure = await settings.sendFeedback("Late", contact: " @kentridge ")
        XCTAssertNil(failure)
        XCTAssertEqual(try sent()["contact"] as? String, "@kentridge")
        _ = await settings.sendFeedback("Late", contact: "  ")
        XCTAssertNil(try sent()["contact"])
        app.report(reason: "times-off", note: "", contact: "@kentridge", answer: nil)
        await FakeServer.until("reported") { FakeServer.asked(line).count == 3 }
        XCTAssertEqual(try sent()["contact"] as? String, "@kentridge")
        XCTAssertEqual(try sent()["reason"] as? String, "times-off")
    }

    func testTheContactLineStaysOneLineOfAHundred() {
        XCTAssertEqual(ContactField.clipped("a\nb"), "a b")
        XCTAssertEqual(ContactField.clipped(String(repeating: "x", count: 120)).count, 100)
        XCTAssertLessThanOrEqual(ContactField.clipped(String(repeating: "🚌", count: 60)).utf16.count, 100)
    }
}
