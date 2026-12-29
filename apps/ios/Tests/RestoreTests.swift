import XCTest

@testable import Terminus

private let restoring = "POST /api/restore"
private let logout = "POST /api/auth/logout"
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
        FakeServer.fail(restoring, nil)
        for line in [restoring, FakeServer.ticket] { FakeServer.release(line) }
        welcome.pairError = nil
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

    func testARefusedTicketIsForgottenAndTheRestIsWiped() async {
        for (status, body) in [(400, "that restore ticket no longer works"), (409, "that timetable is already on 5 devices")] {
            backedUp()
            Shared.defaults.set("someone", forKey: Owner.account.key)
            FakeServer.reply(restoring, .init(status: status, body: #"{"error":"\#(body)"}"#))
            let phone = AppModel()
            await FakeServer.until("given up") { phone.restoring == nil }
            XCTAssertFalse(phone.paired)
            XCTAssertNil(RestoreTicket.read())
            XCTAssertFalse(Owner.account.isNamed)
            XCTAssertEqual(welcome.pairError, status == 409 ? "That timetable is already on 5 devices." : nil)
        }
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

    func testOnlyAnAnswerAboutTheTicketRefusesIt() {
        XCTAssertEqual([400, 404, 409].map(AppModel.refusesTicket), [true, true, true])
        XCTAssertEqual([408, 426, 429, 500, 503].map(AppModel.refusesTicket), [false, false, false, false, false])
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
        XCTAssertTrue(app.pairedWith(made))
        XCTAssertNil(RestoreTicket.read(), "the old timetable's")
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
