import XCTest

@testable import Terminus

private let restoring = "POST /api/restore"
private let logout = "POST /api/auth/logout"
private let checking = "POST /api/pair/check"
private let pairing = "POST /api/pair"
private let pairCode = "POST /api/me/pair-code"
private let full = "That timetable is already on 5 devices, the most there can be; remove one in Devices first."
private let (made, other) = ("restored-token", "other-token")

@MainActor final class RestoreTests: XCTestCase {
    private let app = AppModel.shared
    private let settings = SettingsModel.shared
    private let welcome = WelcomeModel.shared

    override func setUp() async throws {
        app.clearLocal()
        try? FileManager.default.removeItem(at: RestoreTicket.file)
        welcome.pairError = nil
        var all = FakeServer.account
        all[restoring] = .init(body: #"{"token":"\#(made)","ticket":"ticket-2"}"#)
        all[FakeServer.me] = .init(body: #"{"devices":2}"#)
        all[FakeServer.ticket] = .init(body: #"{"ticket":"ticket-new"}"#)
        FakeServer.start(all)
    }

    override func tearDown() async throws {
        TokenStore.keychain = .init()
        RestoreTicket.write = RestoreTicket.toDisk
        FakeServer.fail(restoring, nil)
        for line in [restoring, pairing, FakeServer.me, FakeServer.ticket] { FakeServer.release(line) }
        welcome.pairError = nil
        WatchLink.shared.saw(paired: false, installed: false, watch: nil)
        await FakeServer.signOut()
        RestoreTicket.forget()
    }

    private func backedUp(_ ticket: String = "ticket-1") {
        RestoreTicket.keep(ticket, for: "old-phone")
        Owner.ticket.forget()
    }

    func testAPhoneAsksForATicketOnceAndKeepsIt() async {
        app.signedIn(token: other)
        await FakeServer.until("kept") { RestoreTicket.read() == "ticket-new" }
        NotificationCenter.default.post(name: UIApplication.willEnterForegroundNotification, object: nil)
        _ = AppModel()
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(FakeServer.ticket).map(\.token), [other])
    }

    func testOnlyAnExplicitlySpentTicketIsReplaced() async {
        app.signedIn(token: other)
        await FakeServer.quiet()
        FakeServer.forget()
        FakeServer.reply(FakeServer.me, .init(body: #"{"hasRestoreTicket":true}"#))
        await settings.refresh()
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(FakeServer.ticket), [])
        FakeServer.reply(FakeServer.me, .init(body: #"{"hasRestoreTicket":false}"#))
        FakeServer.reply(FakeServer.ticket, .init(body: #"{"ticket":"renewed"}"#))
        await settings.refresh()
        await FakeServer.until("renewed") { RestoreTicket.read() == "renewed" }
        XCTAssertEqual(FakeServer.asked(FakeServer.ticket).map(\.token), [other])
    }

    func testAnOldAccountReplyCannotReplaceTheFreshTicket() async {
        app.signedIn(token: other)
        await FakeServer.quiet()
        FakeServer.forget()
        FakeServer.hold(FakeServer.me)
        FakeServer.reply(FakeServer.me, .init(body: #"{"hasRestoreTicket":false}"#))
        let earlier = Task { await settings.refresh() }
        await FakeServer.until("first") { FakeServer.waiting(FakeServer.me) == 1 }
        let later = Task { await app.refreshMe() }
        await FakeServer.until("both") { FakeServer.waiting(FakeServer.me) == 2 }
        FakeServer.release(FakeServer.me, nth: 1)
        await later.value
        await FakeServer.quiet()
        FakeServer.release(FakeServer.me)
        await earlier.value
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(FakeServer.ticket).count, 1)
    }

    func testNowRechecksTheKeptTicketOnReturnWithoutOpeningSettings() async {
        app.signedIn(token: other)
        await FakeServer.quiet()
        FakeServer.forget()
        FakeServer.reply(FakeServer.me, .init(body: #"{"devices":2,"hasRestoreTicket":false}"#))
        FakeServer.reply(FakeServer.ticket, .init(body: #"{"ticket":"renewed"}"#))
        let launched = AppModel()
        await launched.load()
        await FakeServer.until("renewed") { RestoreTicket.read() == "renewed" }
        FakeServer.reply(FakeServer.me, .init(body: #"{"devices":2,"hasRestoreTicket":true}"#))
        NotificationCenter.default.post(name: UIApplication.willEnterForegroundNotification, object: nil)
        await launched.load(restart: true)
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(FakeServer.me).map(\.token), [other, other])
        XCTAssertEqual(FakeServer.asked(FakeServer.ticket).map(\.token), [other])
    }

    func testNowRetriesAFailedTicketCheckAndNoticesALaterRestore() async {
        app.signedIn(token: other)
        await FakeServer.quiet()
        FakeServer.forget()
        for reply in [
            FakeServer.Reply(status: 503), .init(body: #"{"hasRestoreTicket":true}"#), .init(body: #"{"hasRestoreTicket":false}"#),
        ] {
            FakeServer.reply(FakeServer.me, reply)
            NotificationCenter.default.post(name: UIApplication.willEnterForegroundNotification, object: nil)
            await app.load(restart: true)
            await FakeServer.quiet()
        }
        XCTAssertEqual(FakeServer.asked(FakeServer.me).map(\.token), [other, other, other])
        XCTAssertEqual(FakeServer.asked(FakeServer.ticket).map(\.token), [other])
    }

    func testNowRetriesAFailedReplacementAfterTheTicketWasSpent() async {
        app.signedIn(token: other)
        await FakeServer.quiet()
        FakeServer.forget()
        FakeServer.reply(FakeServer.me, .init(body: #"{"hasRestoreTicket":false}"#))
        FakeServer.reply(FakeServer.ticket, .init(status: 503))
        let launched = AppModel()
        await launched.load()
        await FakeServer.quiet()
        XCTAssertNil(RestoreTicket.read())
        FakeServer.reply(FakeServer.ticket, .init(body: #"{"ticket":"renewed"}"#))
        await launched.load(restart: true)
        await FakeServer.quiet()
        XCTAssertEqual(RestoreTicket.read(), "renewed")
        XCTAssertEqual(FakeServer.asked(FakeServer.ticket).map(\.token), [other, other])
    }

    func testALaunchAsksForATicketOnlyAfterTheFirstAnswer() async {
        FakeServer.reply(FakeServer.ticket, .init(status: 503))
        app.signedIn(token: other)
        await FakeServer.quiet()
        FakeServer.forget()
        FakeServer.reply(FakeServer.ticket, .init(body: #"{"ticket":"ticket-new"}"#))
        let launched = AppModel()
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(FakeServer.ticket), [])
        FakeServer.hold(FakeServer.next)
        let card = Task { await launched.load() }
        await FakeServer.until("the first answer is asked for") { FakeServer.waiting(FakeServer.next) == 1 }
        await FakeServer.whileHeld()
        XCTAssertEqual(FakeServer.asked(FakeServer.ticket), [])
        FakeServer.release(FakeServer.next)
        await card.value
        await FakeServer.until("kept") { RestoreTicket.read() == "ticket-new" }
    }

    func testATicketThatDidNotComeIsAskedForAgain() async {
        FakeServer.reply(FakeServer.ticket, .init(status: 503))
        app.signedIn(token: other)
        await FakeServer.quiet()
        XCTAssertNil(RestoreTicket.read())
        FakeServer.reply(FakeServer.ticket, .init(body: #"{"ticket":"ticket-new"}"#))
        NotificationCenter.default.post(name: UIApplication.willEnterForegroundNotification, object: nil)
        await app.load()
        await FakeServer.until("kept") { RestoreTicket.read() == "ticket-new" }
    }

    func testARestoredPhoneRejoinsBeforeWelcomeAsANewDevice() async throws {
        backedUp()
        Shared.defaults.set("someone", forKey: Owner.account.key)
        Shared.defaults.set(try JSONEncoder().encode([AppModel.Added(code: "COM3", label: "COM3")]), forKey: "added")
        FakeServer.hold(restoring)
        let phone = AppModel()
        XCTAssertEqual(phone.restoring, .asking)
        await FakeServer.until("asked") { FakeServer.waiting(restoring) == 1 }
        XCTAssertNil(FakeServer.asked(restoring).first?.token)
        XCTAssertTrue(FakeServer.asked(restoring).first?.body?.contains("ticket-1") == true)
        XCTAssertEqual(phone.added.count, 1, "nothing is wiped while the ticket is being tried")
        XCTAssertEqual(RestoreTicket.read(), "ticket-1")
        FakeServer.release(restoring)
        await FakeServer.until("back") { phone.paired && phone.restoring == nil }
        XCTAssertEqual(TokenStore.read(), made)
        XCTAssertEqual(RestoreTicket.read(), "ticket-2")
        XCTAssertEqual(phone.devices, 2)
        XCTAssertFalse(phone.inSetup)
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(FakeServer.ticket), [], "the new ticket came with the token")
        XCTAssertEqual(FakeServer.asked(restoring).count, 1)
        XCTAssertTrue(FakeServer.asked(FakeServer.me).allSatisfy { $0.query == nil })
        XCTAssertEqual(FakeServer.asked(logout), [])
    }

    func testASessionLeftBeforeRestoringIsEndedOnceTheNewTokenHasWorked() async {
        backedUp()
        TokenStore.keepEnded(other)
        defer { TokenStore.dropEnded(other) }
        for line in [FakeServer.me, FakeServer.next, FakeServer.day, FakeServer.profile, FakeServer.devices, FakeServer.push] {
            FakeServer.reply(line, .init(status: 503))
        }
        await app.restore()
        await FakeServer.quiet()
        await SignOuts.resume()
        XCTAssertEqual(TokenStore.read(), made)
        XCTAssertEqual(FakeServer.asked("POST /api/auth/logout"), [])
        FakeServer.reply(FakeServer.me, .init(body: #"{"devices":2}"#))
        await app.refreshMe()
        await FakeServer.until("ended") { TokenStore.ended.isEmpty }
        XCTAssertEqual(FakeServer.asked("POST /api/auth/logout").map(\.token), [other])
    }

    private func failToRestore(_ status: Int, _ error: String) async {
        backedUp()
        FakeServer.reply(restoring, .init(status: status, body: #"{"error":"\#(error)"}"#))
        await app.restore()
    }

    private func pairFromALink() async {
        FakeServer.reply(checking, .init(body: #"{"name":"Safari on Mac","platform":"web","paired":false}"#))
        FakeServer.reply(pairing, .init(body: #"{"activate":true,"token":"\#(other)"}"#))
        welcome.check("ABC234")
        await FakeServer.until("the question") { welcome.question != nil }
        welcome.pair(welcome.question!)
        await FakeServer.until("paired") { TokenStore.read() == other && !welcome.pairing }
    }

    func testARefusedTicketIsForgottenAndTheRestIsWiped() async {
        backedUp()
        Shared.defaults.set("someone", forKey: Owner.account.key)
        FakeServer.reply(restoring, .init(status: 400, body: #"{"error":"that restore ticket no longer works"}"#))
        let phone = AppModel()
        await FakeServer.until("given up") { phone.restoring == nil }
        XCTAssertFalse(phone.paired)
        XCTAssertNil(RestoreTicket.read())
        XCTAssertFalse(Owner.account.isNamed)
        XCTAssertNil(welcome.pairError)
    }

    func testAFullTimetableSaysWhyAndCanBeTriedAgain() async {
        await failToRestore(409, "that timetable is already on 5 devices, the most there can be; remove one in Devices first")
        XCTAssertEqual(app.restoring, .failed(full))
        XCTAssertEqual(RestoreTicket.read(), "ticket-1")
        XCTAssertNil(welcome.pairError)
        FakeServer.reply(restoring, .init(body: #"{"token":"\#(made)","ticket":"ticket-2"}"#))
        await app.restore()
        XCTAssertNil(app.restoring)
        XCTAssertEqual(TokenStore.read(), made)
    }

    func testPairingAfterARestoreFailedOpensTheNewTimetable() async {
        await failToRestore(409, "that timetable is already on 5 devices, the most there can be; remove one in Devices first")
        XCTAssertNotNil(app.restoring)
        await pairFromALink()
        XCTAssertTrue(app.paired)
        XCTAssertNil(app.restoring)
        await FakeServer.until("its own ticket") { RestoreTicket.read() == "ticket-new" }
    }

    func testACodeThatFailsAfterARestoreFailedSaysWhy() async {
        await failToRestore(503, "no")
        FakeServer.reply(checking, .init(status: 400, body: #"{"error":"that code is wrong or has expired"}"#))
        welcome.check("ABC234")
        await FakeServer.until("it says why") { welcome.told != nil || welcome.pairError != nil }
        XCTAssertEqual(welcome.told, "That code is wrong or has expired.")
        XCTAssertNil(welcome.pairError)
        welcome.told = nil
    }

    func testPairingWhileARestoreIsAskedForOpensTheNewTimetable() async {
        backedUp()
        FakeServer.hold(restoring)
        let asked = Task { await app.restore() }
        await FakeServer.until("asked") { FakeServer.waiting(restoring) == 1 }
        await pairFromALink()
        XCTAssertNil(app.restoring)
        FakeServer.release(restoring)
        await asked.value
        XCTAssertNil(app.restoring)
        XCTAssertEqual(TokenStore.read(), other)
        await FakeServer.until("the restored one is ended") { FakeServer.asked(logout).map(\.token) == [made] }
    }

    func testPairingWhileARestoredTokenIsTriedOpensTheNewTimetable() async {
        backedUp()
        FakeServer.holdOnly(tokensStarting: made)
        FakeServer.hold(FakeServer.me)
        let asked = Task { await app.restore() }
        await FakeServer.until("tried") { FakeServer.waiting(FakeServer.me) == 1 }
        await pairFromALink()
        FakeServer.release(FakeServer.me)
        await asked.value
        XCTAssertNil(app.restoring)
        XCTAssertEqual(TokenStore.read(), other)
        await FakeServer.until("the restored one is ended") { FakeServer.asked(logout).map(\.token) == [made] }
    }

    func testARestoreOvertakenBySetupLeavesTheScreen() async {
        for status in [200, 503] {
            app.clearLocal()
            backedUp()
            FakeServer.reply(restoring, .init(status: status, body: #"{"token":"\#(made)","ticket":"ticket-2"}"#))
            FakeServer.hold(restoring)
            let asked = Task { await app.restore() }
            await FakeServer.until("asked") { FakeServer.waiting(restoring) == 1 }
            app.startSetup()
            FakeServer.release(restoring)
            await asked.value
            XCTAssertNil(app.restoring, "\(status)")
            XCTAssertFalse(app.paired)
        }
    }

    func testARestoreThatEndsAfterSetupMadeATimetableLeavesItAlone() async {
        backedUp()
        app.startSetup()
        FakeServer.hold(restoring)
        let asked = Task { await app.restore() }
        await FakeServer.until("asked") { FakeServer.waiting(restoring) == 1 }
        app.signedIn(token: other, needsSetup: true, bySetup: true)
        XCTAssertNil(app.restoring)
        FakeServer.release(restoring)
        await asked.value
        XCTAssertEqual(TokenStore.read(), other)
        await FakeServer.until("the restored one is ended") { FakeServer.asked(logout).map(\.token) == [made] }
    }

    func testOneRestoreRunsAtATime() async {
        backedUp()
        FakeServer.hold(restoring)
        let asked = (0..<2).map { _ in Task { await app.restore() } }
        await FakeServer.until("asked") { FakeServer.waiting(restoring) > 0 }
        await FakeServer.whileHeld()
        XCTAssertEqual(FakeServer.asked(restoring).count, 1)
        FakeServer.release(restoring)
        for ask in asked { await ask.value }
        XCTAssertTrue(app.paired)
        XCTAssertEqual(FakeServer.asked(restoring).count, 1)
    }

    func testAPhoneUnlockedTwiceRestoresOnce() async {
        let phone = AppModel()
        await failToRestore(503, "no")
        FakeServer.forget()
        FakeServer.hold(restoring)
        for _ in 0..<2 {
            NotificationCenter.default.post(name: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil)
        }
        await FakeServer.until("asked") { FakeServer.waiting(restoring) > 0 }
        await FakeServer.whileHeld()
        XCTAssertEqual(FakeServer.asked(restoring).count, 1)
        FakeServer.release(restoring)
        await FakeServer.until("restored") { phone.restoring != .asking }
    }

    func testAWatchRemovedWithItsPhoneComesBackWithIt() async {
        FakeServer.reply(pairCode, .init(body: #"{"code":"ABC234"}"#))
        let link = WatchLink.shared
        link.saw(paired: true, installed: true, watch: .init(signedIn: false, out: .server))
        await pairFromALink()
        await FakeServer.until("the watch gets a code") { FakeServer.asked(pairCode).map(\.token) == [other] }
        await FakeServer.until("sent") { !link.sending }
        app.clearLocal()
        FakeServer.forget()
        backedUp()
        await app.restore()
        await FakeServer.until("and after a restore") { FakeServer.asked(pairCode).map(\.token) == [made] }
        await FakeServer.until("sent") { !link.sending }
    }

    func testAWatchThatIsStillPairedIsLeftAloneByARestore() async {
        WatchLink.shared.saw(paired: true, installed: true, watch: .init(signedIn: true))
        backedUp()
        await app.restore()
        await FakeServer.quiet()
        XCTAssertTrue(app.paired)
        XCTAssertEqual(FakeServer.asked(pairCode), [])
    }

    func testATicketOutlivesABadConnectionAndCanBeTriedAgain() async {
        backedUp()
        FakeServer.fail(restoring, .notConnectedToInternet)
        let phone = AppModel()
        await FakeServer.until("it says why") { if case .failed = phone.restoring { true } else { false } }
        XCTAssertEqual(RestoreTicket.read(), "ticket-1")
        FakeServer.fail(restoring, nil)
        await phone.restore()
        XCTAssertTrue(phone.paired)
        XCTAssertNil(phone.restoring)
    }

    func testAKeychainThatRefusesTheTokenKeepsTheOldTicket() async {
        backedUp()
        TokenStore.keychain.update = { _, _ in errSecItemNotFound }
        TokenStore.keychain.add = { _ in errSecNotAvailable }
        let phone = AppModel()
        await FakeServer.until("it says why") { phone.restoring == .failed(AppModel.notKept) }
        XCTAssertEqual(RestoreTicket.read(), "ticket-1")
        XCTAssertFalse(phone.paired)
        await FakeServer.until("the session it could not keep is ended") { FakeServer.asked(logout).map(\.token) == [made] }
    }

    func testStartingWithoutTheTimetableForgetsTheTicket() async {
        backedUp()
        FakeServer.fail(restoring, .notConnectedToInternet)
        let phone = AppModel()
        await FakeServer.until("it says why") { phone.restoring != .asking }
        phone.leaveRestoring()
        XCTAssertNil(phone.restoring)
        XCTAssertNil(RestoreTicket.read())
    }

    func testOnlyARefusedTicketIsForgotten() async {
        for status in [401, 403, 404, 405, 408, 409, 426, 429, 500, 503] {
            await failToRestore(status, "no")
            XCTAssertEqual(RestoreTicket.read(), "ticket-1", "\(status)")
            if case .failed = app.restoring {} else { XCTFail("\(status) offers no other try") }
            Outdated.served()
            Shared.defaults.removeObject(forKey: "quiet.signIn")
        }
    }

    func testATicketThatCouldNotBeWrittenIsAskedForUntilItIsKept() async throws {
        backedUp()
        let folder = RestoreTicket.file.deletingLastPathComponent().path
        func allow(_ mode: Int) throws { try FileManager.default.setAttributes([.posixPermissions: mode], ofItemAtPath: folder) }
        try allow(0o500)
        defer { try? allow(0o700) }
        await app.restore()
        await FakeServer.quiet()
        XCTAssertEqual(TokenStore.read(), made)
        XCTAssertEqual(RestoreTicket.read(), "ticket-1", "the original phone's is stuck in the file")
        XCTAssertFalse(Owner.ticket.isNamed)
        let asked = FakeServer.asked(FakeServer.ticket).map(\.token)
        XCTAssertTrue([[made], [made, made]].contains(asked), "on taking up, and with the first answer if that comes later")
        FakeServer.forget()
        try allow(0o700)
        NotificationCenter.default.post(name: UIApplication.willEnterForegroundNotification, object: nil)
        await app.load()
        await FakeServer.quiet()
        XCTAssertEqual(RestoreTicket.read(), "ticket-new")
        XCTAssertTrue(Owner.ticket.names(made))
        XCTAssertEqual(FakeServer.asked(FakeServer.ticket).map(\.token), [made])
    }

    func testAForgottenTicketIsGoneEvenWhenTheRestCannotBeWritten() throws {
        backedUp()
        let both = [TokenStore.account(for: Api.base): "ticket-1", "another server": "ticket-9"]
        try JSONEncoder().encode(both).write(to: RestoreTicket.file)
        RestoreTicket.write = { _, _ in throw CocoaError(.fileWriteOutOfSpace) }
        RestoreTicket.forget()
        XCTAssertNil(RestoreTicket.read())
    }

    func testUnpairingAndDeletingForgetTheTicket() async {
        for leave in [{ self.settings.unpair() }, { self.settings.deleteAccount() }] {
            app.signedIn(token: other)
            await FakeServer.until("kept") { RestoreTicket.read() == "ticket-new" }
            leave()
            await FakeServer.until("left") { !app.paired }
            XCTAssertNil(RestoreTicket.read())
            XCTAssertFalse(FileManager.default.fileExists(atPath: RestoreTicket.file.path))
            await FakeServer.quiet()
        }
    }

    func testATicketThatComesAfterUnpairingIsNotKept() async {
        FakeServer.hold(FakeServer.ticket)
        app.signedIn(token: other)
        await FakeServer.until("asked") { FakeServer.waiting(FakeServer.ticket) == 1 }
        settings.unpair()
        FakeServer.release(FakeServer.ticket)
        await FakeServer.quiet()
        XCTAssertNil(RestoreTicket.read())
    }

    func testPairingElsewhereReplacesTheTicket() async {
        app.signedIn(token: other)
        await FakeServer.until("kept") { RestoreTicket.read() == "ticket-new" }
        FakeServer.reply(FakeServer.ticket, .init(body: #"{"ticket":"ticket-3"}"#))
        FakeServer.hold(FakeServer.ticket)
        FakeServer.reply(pairing, .init(body: #"{"activate":true,"token":"\#(made)"}"#))
        welcome.pair(.init(code: "ABC234", name: "iPhone", visit: app.visit))
        await FakeServer.until("paired") { app.token == made }
        XCTAssertNil(RestoreTicket.read(), "the old timetable's")
        FakeServer.release(FakeServer.ticket)
        await FakeServer.until("its own") { RestoreTicket.read() == "ticket-3" }
    }

    func testTheBackupCarriesTheTicketAndNothingElse() throws {
        RestoreTicket.keep("ticket", for: other)
        Backup.leaveOut()
        func leftOut(_ url: URL) throws -> Bool {
            var fresh = URL(fileURLWithPath: url.path)
            fresh.removeAllCachedResourceValues()
            return try fresh.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true
        }
        for folder in Backup.leftOut { XCTAssertTrue(try leftOut(folder), folder.lastPathComponent) }
        var up = RestoreTicket.file
        while up.lastPathComponent != "Library" {
            XCTAssertFalse(try leftOut(up), up.lastPathComponent)
            up.deleteLastPathComponent()
        }
        XCTAssertFalse(try leftOut(up))
        XCTAssertFalse(Backup.leftOut.contains { RestoreTicket.file.path.hasPrefix($0.path + "/") })
        XCTAssertFalse(try String(contentsOf: RestoreTicket.file, encoding: .utf8).contains(other))
    }
}
