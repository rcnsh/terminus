import AppKit
import SwiftUI
import Testing

@testable import Terminus

private var tokenA: String { FakeServer.token }
private var tokenB: String { FakeServer.token + "-b" }
private let row =
    #"{"kind":"class","key":"a-row","label":"CLASS OF A","title":"CLASS OF A","status":"next","startsAt":"2026-08-27T02:00:00Z","removable":true}"#

extension TokenStoreTests {
    @MainActor func signedInWithoutAnEmail() async -> AppModel {
        let today = OfflineDay.sgtDate(ServerClock.now)
        FakeServer.start()
        for (token, name, rows) in [(tokenA, "A", row), (tokenB, "B", "")] {
            FakeServer.answer("/api/me/next", to: token, with: #"{"label":"CARD OF \#(name)","mode":"trip","places":[]}"#)
            FakeServer.answer("/api/me/day", to: token, with: #"{"date":"\#(today)","items":[\#(rows)],"note":"\#(name)"}"#)
            FakeServer.answer("/api/me/profile", to: token, with: #"{"lang":"auto","home":{"stops":["\#(name)"]}}"#)
        }
        let app = AppModel(snapshot: true)
        app.startWithoutEmail()
        await until { app.plan?.label == "CARD OF A" && app.day?.note == "A" && !app.loading }
        app.popoverOpen = true
        app.selectNearby()
        await until { app.nearby != nil && !app.loading }
        app.select(.plan)
        await until { !app.loading }
        return app
    }

    @MainActor private func signInAsB(_ app: AppModel) async {
        FakeServer.hold("/api/me/next", "/api/me/day")
        let before = app.session
        app.chooseSetup = (tokenB, "b@example.com")
        app.keepSetup(mac: false)
        await until { app.session > before }
    }

    @MainActor @Test func aTokenThatVanishesTakesItsAccountsCardWithIt() async {
        let app = await signedInWithoutAnEmail()
        defer { quit(app) }
        app.addPlace(code: "COM3", label: "PLACE OF A")
        app.popoverOpen = false
        #expect(TokenStore.write(nil))
        await app.refresh(waiting: false)
        #expect(!app.paired && !app.anonymous && !app.needsSetup)
        #expect(app.plan == nil && app.day == nil && app.nearby == nil && app.updated == nil && app.added.isEmpty)
        FakeServer.hold("/api/auth/anon")
        app.startWithoutEmail()
        #expect(app.signedInOrStarting && app.plan == nil && app.day == nil)
        FakeServer.release("/api/auth/anon")
        await until { !app.startingAnon }
    }

    @MainActor @Test func aTokenReplacedOnDiskIsAnotherAccount() async {
        let app = await signedInWithoutAnEmail()
        defer { quit(app) }
        app.addPlace(code: "COM3", label: "PLACE OF A")
        FakeServer.hold("/api/me/next", "/api/me/day")
        #expect(TokenStore.write(tokenB))
        let refresh = Task { await app.refresh(waiting: false) }
        await until { FakeServer.senders("/api/me/next").last == tokenB }
        #expect(app.plan == nil && app.day == nil && app.nearby == nil && app.added.isEmpty)
        #expect(app.paired && !app.anonymous && !app.needsSetup && app.takeNewAccount() == nil)
        FakeServer.release("/api/me/next")
        FakeServer.release("/api/me/day")
        _ = await refresh.value
        await until { app.day != nil }
        #expect(app.plan?.label == "CARD OF B" && app.day?.note == "B")
    }

    @MainActor @Test(arguments: [true, false]) func aButtonOnTheLastAccountsCardIsNotSentWithTheNewToken(_ onTheList: Bool) async throws {
        let app = await signedInWithoutAnEmail()
        defer { quit(app) }
        let rowOfA = try #require(app.day?.items.first)
        #expect(TokenStore.write(tokenB))
        if onTheList { app.removeFromToday(rowOfA) } else { app.signal(CardAction(id: "boarded", label: "", trip: "a-trip")) }
        #expect(app.plan == nil && app.day == nil)
        await until { app.plan?.label == "CARD OF B" && app.day?.note == "B" }
        #expect(!FakeServer.asked.contains("/api/me/signal"))
    }

    func replaceOnDisk(with token: String) throws { try Data(token.utf8).write(to: TokenStore.fileURL, options: .atomic) }

    @MainActor private func reopened() -> AppModel {
        let app = AppModel(snapshot: true)
        app.paired = true
        app.showKept()
        return app
    }

    private func kept() -> [String] {
        Kept.Kind.allCases.filter { (try? String(contentsOf: $0.file, encoding: .utf8))?.contains("OF A") == true }.map(\.rawValue)
    }

    @MainActor @Test(arguments: [true, false]) func whatIsKeptGoesWhenAnotherAccountsTokenIsNoticed(_ cardFailsToo: Bool) async throws {
        let app = await signedInWithoutAnEmail()
        defer { quit(app) }
        #expect(kept() == ["next", "day"])
        try replaceOnDisk(with: tokenB)
        if cardFailsToo { FakeServer.answer("/api/me/next", status: 503) }
        FakeServer.answer("/api/me/day", status: 503)
        await app.refresh(waiting: false)
        #expect(kept() == [])
        let again = reopened()
        #expect(again.plan?.label == (cardFailsToo ? nil : "CARD OF B") && again.day == nil)
    }

    @MainActor @Test func aLaunchWithAnotherAccountsTokenStartsOver() async throws {
        let app = await signedInWithoutAnEmail()
        app.stop()
        app.addPlace(code: "COM3", label: "PLACE OF A")
        AppData.settings.set("trip-of-A", forKey: "soonTrip")
        try replaceOnDisk(with: tokenB)
        let again = reopened()
        defer { quit(again) }
        #expect(again.plan == nil && again.day == nil && again.places.isEmpty && again.updated == nil)
        #expect(!again.anonymous && !again.needsSetup && again.added.isEmpty)
        #expect(AppData.settings.string(forKey: "soonTrip") == nil)
        #expect(kept() == [])
    }

    @MainActor @Test func aTokenReplacedBeforeTheFirstRefreshIsNoticed() async throws {
        let app = await signedInWithoutAnEmail()
        app.stop()
        let again = reopened()
        defer { quit(again) }
        #expect(again.plan?.label == "CARD OF A")
        try replaceOnDisk(with: tokenB)
        FakeServer.answer("/api/me/next", status: 503)
        again.signal(CardAction(id: "boarded", label: "", trip: "a-trip"))
        #expect(again.plan == nil && again.day == nil)
        await until { !again.loading && FakeServer.senders("/api/me/next").contains(tokenB) }
        #expect(!FakeServer.asked.contains("/api/me/signal"))
    }

    @MainActor @Test func whatAnOlderVersionKeptIsNotShownButNothingElseGoes() async throws {
        let app = await signedInWithoutAnEmail()
        app.stop()
        app.addPlace(code: "COM3", label: "PLACE OF A")
        for kind in Kept.Kind.allCases {
            var entry = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: kind.file)) as? [String: Any])
            entry["owner"] = nil
            try JSONSerialization.data(withJSONObject: entry).write(to: kind.file)
        }
        let again = reopened()
        defer {
            again.added = []
            quit(again)
        }
        #expect(again.plan == nil && again.day == nil)
        #expect(again.anonymous && again.added.count == 1)
    }

    @MainActor @Test func whatIsKeptSaysWhoseItIsWithoutTheToken() async throws {
        let app = await signedInWithoutAnEmail()
        defer { quit(app) }
        for kind in Kept.Kind.allCases {
            let text = try String(contentsOf: kind.file, encoding: .utf8)
            let entry = try #require(try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
            #expect((entry["owner"] as? String)?.wholeMatch(of: /[0-9a-f]{64}/) != nil)
            #expect(!text.contains(tokenA))
        }
    }

    @MainActor @Test func aPickedPlaceIsNotAskedForWithTheNewToken() async throws {
        let app = await signedInWithoutAnEmail()
        defer { quit(app) }
        app.goSomewhere(code: "COM3", label: "PLACE OF A")
        await until { !app.loading && app.answers[app.target] != nil }
        try replaceOnDisk(with: tokenB)
        await app.refresh(waiting: false)
        #expect(app.target == .plan && app.plan?.label == "CARD OF B")
    }

    @MainActor @Test func aButtonAfterTheTokenVanishedTakesTheCardAway() async throws {
        let app = await signedInWithoutAnEmail()
        defer { quit(app) }
        try await Task.sleep(for: .milliseconds(200))
        try FileManager.default.removeItem(at: TokenStore.fileURL)
        let before = FakeServer.asked.count
        app.signal(CardAction(id: "boarded", label: "", trip: "a-trip"))
        await until(within: 3) { !app.paired }
        #expect(!app.paired && app.plan == nil && app.day == nil)
        #expect(FakeServer.asked.count == before)
    }

    @MainActor @Test(arguments: [true, false]) func deletingOneAccountLeavesTheOneThatCameMeanwhile(_ noticed: Bool) async throws {
        let app = await signedInWithoutAnEmail()
        defer { quit(app) }
        FakeServer.hold("/api/me")
        app.deleteAnonymousAccount()
        await until { FakeServer.asked.contains("/api/me") }
        try replaceOnDisk(with: tokenB)
        if noticed { await app.refresh(waiting: false) }
        FakeServer.release("/api/me")
        await until { app.plan?.label == "CARD OF B" }
        try await Task.sleep(for: .milliseconds(200))
        #expect(TokenStore.read() == tokenB && app.paired && app.plan?.label == "CARD OF B")
    }

    @MainActor @Test(arguments: ["pair", "sign in", "start"]) func theNextAccountGetsNoneOfTheLastOnesMarks(_ how: String) async throws {
        let app = await signedInWithoutAnEmail()
        app.addPlace(code: "COM3", label: "PLACE OF A")
        AppData.settings.set("trip-of-A", forKey: "soonTrip")
        app.stop()
        try FileManager.default.removeItem(at: TokenStore.fileURL)
        let next = AppModel(snapshot: true)
        defer { quit(next) }
        #expect(!next.paired && next.anonymous && next.needsSetup && next.added.count == 1)
        switch how {
        case "pair":
            FakeServer.answer("/api/pair", to: "", with: #"{"token":"\#(tokenB)"}"#)
            next.pair("TEST67")
        case "sign in":
            next.chooseSetup = (tokenB, "b@example.com")
            next.keepSetup(mac: false)
        default: next.startWithoutEmail()
        }
        await until { next.paired && next.plan != nil && !next.loading }
        #expect(next.added.isEmpty && AppData.settings.string(forKey: "soonTrip") == nil)
        #expect(next.anonymous == (how == "start") && next.needsSetup == (how == "start"))
    }

    @MainActor @Test func aLaunchWithNoTokenLeavesNoMarksForTheNextOne() async throws {
        let app = await signedInWithoutAnEmail()
        app.addPlace(code: "COM3", label: "PLACE OF A")
        AppData.settings.set("trip-of-A", forKey: "soonTrip")
        Clock.pref = "24"
        defer { Clock.pref = "auto" }
        app.stop()
        try FileManager.default.removeItem(at: TokenStore.fileURL)
        AppModel(snapshot: true).showKept()
        #expect(names(dir) == [])
        try replaceOnDisk(with: tokenB)
        let next = AppModel(snapshot: true)
        next.paired = true
        defer { quit(next) }
        next.showKept()
        #expect(next.added.isEmpty && !next.anonymous && !next.needsSetup)
        #expect(AppData.settings.string(forKey: "soonTrip") == nil && Clock.pref == "auto")
    }

    @MainActor @Test(arguments: [true, false]) func signingInKeepsThePlacesOnlyOfTheAccountItCarries(_ gone: Bool) async throws {
        let app = await signedInWithoutAnEmail()
        defer {
            app.added = []
            quit(app)
        }
        app.addPlace(code: "COM3", label: "PLACE OF A")
        AppData.settings.set("trip-of-A", forKey: "soonTrip")
        defer { AppData.settings.removeObject(forKey: "soonTrip") }
        for sender in ["", tokenA] {
            FakeServer.answer("/api/auth/app/start", to: sender, with: #"{"request":"r","poll":"p","match":7}"#)
        }
        FakeServer.answer("/api/auth/app/code", to: "", with: #"{"status":"approved","token":"\#(tokenB)","outcome":"signed-in"}"#)
        app.stop()
        if gone { try FileManager.default.removeItem(at: TokenStore.fileURL) }
        app.signIn(email: "b@example.com")
        await until { app.signInWaiting != nil }
        #expect(app.paired == !gone)
        app.enterCode("123456")
        await until { app.plan?.label == "CARD OF B" }
        #expect(app.added.isEmpty == gone && (AppData.settings.string(forKey: "soonTrip") == nil) == gone)
    }

    @MainActor @Test func aPlacePickedWhileTheAccountIsMadeStays() async {
        FakeServer.start(holding: ["/api/auth/anon"])
        let app = AppModel(snapshot: true)
        defer {
            app.added = []
            quit(app)
        }
        app.startWithoutEmail()
        app.goSomewhere(code: "COM3", label: "COM 3")
        FakeServer.release("/api/auth/anon")
        await until { app.paired && !app.loading }
        #expect(app.added.map(\.code) == ["COM3"] && app.target == .code("COM3", label: "COM 3"))
    }

    @MainActor @Test func signingInAsksForTheNewAccountsCardAtOnce() async throws {
        let app = await signedInWithoutAnEmail()
        defer { quit(app) }
        try await Task.sleep(for: .milliseconds(200))
        try replaceOnDisk(with: tokenB)
        app.signIn(email: "x@example.com")
        await until(within: 3) { app.plan?.label == "CARD OF B" }
        app.cancelSignIn()
        #expect(app.plan?.label == "CARD OF B")
        #expect(FakeServer.senders("/api/me/next").filter { $0 == tokenB }.count == 1)
    }

    @MainActor @Test func signingInToAnotherAccountLeavesNothingOfTheFirst() async throws {
        let app = await signedInWithoutAnEmail()
        defer { quit(app) }
        let rowOfA = try #require(app.day?.items.first)
        app.removed = rowOfA
        await signInAsB(app)
        #expect(app.plan == nil && app.day == nil && app.nearby == nil && app.removed == nil && app.updated == nil)
        #expect(app.takeNewAccount() == nil)
        #expect(names(dir) == ["device-token"])
        app.removeFromToday(rowOfA)
        app.undoRemove()
        FakeServer.release("/api/me/next")
        FakeServer.release("/api/me/day")
        await until { app.plan?.label == "CARD OF B" && app.day?.note == "B" }
        #expect(FakeServer.asked.filter { $0 == "/api/me/signal" } == [])
        await until { FakeServer.senders("/api/me/profile").contains(tokenB) }
    }
}

private func names(_ dir: URL) -> [String] { ((try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []).sorted() }

extension TokenStoreTests {
    @MainActor @Test func setupOpensOnWhatWasSavedInSettingsFirst() async throws {
        let app = await signedInWithoutAnEmail()
        defer { quit(app) }
        FakeServer.answer("/api/campus", to: tokenA, with: try campusReply())
        let settings = SetupModel(app: app)
        let window = NSWindow(
            contentRect: .init(x: 0, y: 0, width: 700, height: 540), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: SettingsWindow(app: app, setup: settings))
        window.orderFront(nil)
        defer { window.close() }
        await until { settings.profile != nil }
        settings.setHomeStops(["PGP"])
        let saved = #"{"lang":"auto","home":{"stops":["PGP"]}}"#
        FakeServer.answer("/api/me/profile", to: tokenA, with: saved)
        await settings.flush()
        #expect(settings.homeStops == ["PGP"])
        let setup = SetupModel(app: app)
        await setup.load(new: app.takeNewAccount())
        #expect(setup.homeStops == ["PGP"])
    }

    @MainActor private func settingsOfA() async throws -> (AppModel, SetupModel) {
        let app = await signedInWithoutAnEmail()
        app.popoverOpen = false
        for token in [tokenA, tokenB] { FakeServer.answer("/api/campus", to: token, with: try campusReply()) }
        let settings = SetupModel(app: app, announces: true)
        await settings.load()
        #expect(settings.homeStops == ["A"])
        try await Task.sleep(for: .milliseconds(200))
        try replaceOnDisk(with: tokenB)
        return (app, settings)
    }

    @MainActor @Test(arguments: [true, false]) func aProfileAskedForBeforeASaveEndedIsNotShownAfterIt(_ askedFirst: Bool) async throws {
        let path = "/api/me/profile"
        let app = await signedInWithoutAnEmail()
        defer { quit(app) }
        app.popoverOpen = false
        FakeServer.answer("/api/campus", to: tokenA, with: try campusReply())
        FakeServer.answer("/api/me/choices", to: tokenA, with: #"{"choices":[],"history":0}"#)
        let settings = SetupModel(app: app)
        await settings.load()
        FakeServer.hold(path)
        let old = #"{"lang":"auto","home":{"stops":["A"]},"walkPace":"normal"}"#
        let load = { Task { await settings.load() } }
        var asked: Task<Void, Never>?
        if askedFirst {
            asked = load()
            await until(within: 5) { FakeServer.waiting(path) == 1 }
        }
        settings.setPace("fast")
        let ours = askedFirst ? 1 : 0
        await until(within: 5) { FakeServer.waiting(path) == ours + 1 }
        FakeServer.releaseNth(ours, path, saying: old)
        await until(within: 5) { FakeServer.senders("PUT \(path)").count == 1 && FakeServer.waiting(path) == ours + 1 }
        if !askedFirst {
            asked = load()
            await until(within: 5) { FakeServer.waiting(path) == 2 }
        }
        FakeServer.releaseNth(ours, path, saying: old.replacingOccurrences(of: "normal", with: "fast"))
        await settings.flush()
        #expect(settings.walkPace == "fast" && !settings.saving)
        FakeServer.releaseNth(0, path, saying: old)
        await asked?.value
        #expect(settings.walkPace == "fast")
    }

    @MainActor @Test func aProfileAskedForBeforeAnImportDoesNotTakeItsClassesAway() async throws {
        let path = "/api/me/profile"
        let app = await signedInWithoutAnEmail()
        defer { quit(app) }
        app.popoverOpen = false
        FakeServer.answer("/api/campus", to: tokenA, with: try campusReply())
        FakeServer.answer(
            "/api/me/import", to: tokenA,
            with: #"{"profile":{"lang":"auto","trips":[{"day":1,"arriveByMin":600,"to":"COM3","label":"CS2030"}]},"term":"Sem 1"}"#)
        let settings = SetupModel(app: app)
        await settings.load()
        FakeServer.hold(path)
        let load = Task { await settings.load() }
        await until(within: 5) { FakeServer.waiting(path) == 1 }
        await settings.importTimetable("https://nusmods.com/timetable/sem-1/share?CS2030=LEC:1")
        #expect(settings.importedClasses == 1)
        FakeServer.release(path)
        await load.value
        #expect(settings.importedClasses == 1)
    }

    @MainActor @Test func anAccountReadFromBeforeAnImportDoesNotBringItsTermBack() async throws {
        let path = "/api/me"
        let app = await signedInWithoutAnEmail()
        defer { quit(app) }
        app.popoverOpen = false
        FakeServer.answer("/api/campus", to: tokenA, with: try campusReply())
        FakeServer.answer("/api/me/import", to: tokenA, with: #"{"profile":{"lang":"auto","trips":[]},"term":"Sem 2"}"#)
        let settings = SetupModel(app: app)
        await settings.load()
        FakeServer.hold(path)
        let load = Task { await settings.load() }
        await until(within: 5) { FakeServer.waiting(path) == 1 }
        let importing = Task { await settings.importTimetable("https://nusmods.com/timetable/sem-1/share?CS2030=LEC:1") }
        await until(within: 5) { FakeServer.waiting(path) == 2 }
        FakeServer.releaseNth(1, path, saying: #"{"anonymous":true,"needsReimport":false,"term":"Sem 2"}"#)
        await importing.value
        #expect(settings.me?.needsReimport == false)
        FakeServer.releaseNth(0, path, saying: #"{"anonymous":true,"needsReimport":true,"term":"Sem 1"}"#)
        await load.value
        #expect(settings.me?.needsReimport == false)
    }

    @MainActor @Test(arguments: ["undo", "clear"]) func olderTripChoicesDoNotBringBackWhatWasUndone(_ button: String) async throws {
        let path = "/api/me/choices"
        let app = await signedInWithoutAnEmail()
        defer { quit(app) }
        app.popoverOpen = false
        FakeServer.answer("/api/campus", to: tokenA, with: try campusReply())
        let old = #"{"choices":[{"trip":"a-trip","pref":"p","label":"D2"}],"history":7}"#
        FakeServer.answer(path, to: tokenA, with: old)
        let settings = SetupModel(app: app)
        await settings.load()
        let choice = try #require(settings.choices?.choices.first)
        FakeServer.hold(path)
        let loads = [Task { await settings.load() }, Task { await settings.loadChoices() }]
        await until(within: 5) { FakeServer.waiting(path) == 2 }
        let press = Task { if button == "undo" { await settings.undoChoice(choice) } else { await settings.clearHistory() } }
        await until(within: 5) { FakeServer.waiting(path) == 3 }
        FakeServer.releaseNth(2, path, saying: #"{"choices":[],"history":0}"#)
        await press.value
        #expect(settings.choices?.choices == [] && settings.choices?.history == 0)
        for _ in loads { FakeServer.releaseNth(0, path, saying: old) }
        for load in loads { await load.value }
        #expect(settings.choices?.choices == [] && settings.choices?.history == 0)
    }

    @MainActor @Test func aClassTypedUnderOneAccountIsNeverSavedToAnother() async throws {
        let (app, settings) = try await settingsOfA()
        defer { quit(app) }
        settings.addManual(day: 1, at: 600, end: nil, to: "COM3", label: "TYPED UNDER A")
        await settings.flush()
        #expect(app.plan == nil && app.day == nil && settings.stale && settings.saveState == nil)
        await until { app.plan?.label == "CARD OF B" }
        #expect(FakeServer.changes(from: tokenB) == [])
    }

    @MainActor @Test func settingsNeverShowsOneAccountOverTheOthersCard() async throws {
        let (app, settings) = try await settingsOfA()
        defer { quit(app) }
        FakeServer.hold("/api/me/next", "/api/me/day")
        await settings.load()
        #expect(settings.homeStops == ["B"] && !settings.stale)
        #expect(app.plan == nil && app.day == nil && app.session == 2)
        FakeServer.release("/api/me/next")
        await until { app.plan?.label == "CARD OF B" }
    }

    @MainActor @Test func aResidencePickedUnderOneAccountIsNotShownForAnotherWithTheSameStops() async throws {
        let app = await signedInWithoutAnEmail()
        defer { quit(app) }
        app.popoverOpen = false
        let home = { (residence: String) in #"{"lang":"auto","home":{"stops":["UTOWN"],"residence":"\#(residence)"}}"# }
        for token in [tokenA, tokenB] {
            FakeServer.answer("/api/campus", to: token, with: try campusReply())
            FakeServer.answer("/api/me/profile", to: token, with: home("UTR"))
        }
        let settings = SetupModel(app: app)
        await settings.load()
        #expect(settings.residence?.code == "UTR")
        let tembusu = try #require(settings.campus?.residences.first { $0.code == "TEMBUSU" })
        settings.setResidence(tembusu)
        FakeServer.answer("/api/me/profile", to: tokenA, with: home("TEMBUSU"))
        await settings.flush()
        #expect(settings.residence?.code == "TEMBUSU")
        try await Task.sleep(for: .milliseconds(200))
        try replaceOnDisk(with: tokenB)
        FakeServer.hold("/api/me/next", "/api/me/day")
        await settings.load()
        #expect(!settings.stale && settings.homeStops == ["UTOWN"] && app.session == 2)
        #expect(settings.residence?.code == "UTR", "the other account never picked Tembusu")
        FakeServer.release("/api/me/next")
        FakeServer.release("/api/me/day")
        await until { app.plan?.label == "CARD OF B" }
    }

    @MainActor @Test(arguments: ["undo", "clear", "feedback", "import", "code", "device"])
    func aButtonInSettingsIsNotSentWithTheNewToken(_ button: String) async throws {
        let (app, settings) = try await settingsOfA()
        defer { quit(app) }
        switch button {
        case "undo": await settings.undoChoice(TripChoice(trip: "a-trip", pref: "p", label: nil))
        case "clear": await settings.clearHistory()
        case "feedback": #expect(await settings.sendFeedback("NOTE OF A") != nil)
        case "import": await settings.importTimetable("https://nusmods.com/timetable/sem-1/share?CS2030=LEC:1")
        case "code": await settings.newPairCode()
        default: await settings.remove(Device(id: "a-device", name: nil, platform: nil, lastSeen: nil, current: nil))
        }
        #expect(app.plan == nil && settings.stale)
        #expect(FakeServer.changes(from: tokenB) == [])
    }

    @MainActor @Test(arguments: [true, false]) func aLanguageIsSavedOnlyToTheAccountItWasChosenUnder(_ replaced: Bool) async throws {
        let app = await signedInWithoutAnEmail()
        let applied = AppData.settings.string(forKey: "langApplied")
        defer {
            AppData.settings.set(applied, forKey: "langApplied")
            quit(app)
        }
        if replaced { try replaceOnDisk(with: tokenB) }
        var restarts = 0
        app.setLang("auto") { restarts += 1 }
        await until { restarts == 1 }
        #expect(FakeServer.changes(from: tokenA) == (replaced ? [] : ["PUT /api/me/profile"]))
        #expect(FakeServer.changes(from: tokenB) == [])
    }

    @MainActor @Test(arguments: [200, 500]) func aReportSentUnderOneAccountSaysNothingUnderTheNext(_ status: Int) async throws {
        let app = await signedInWithoutAnEmail()
        defer { quit(app) }
        app.startReport()
        app.reportNote = "NOTE OF A"
        FakeServer.answer("/api/me/feedback", status: status)
        FakeServer.hold("/api/me/feedback")
        app.sendReport()
        await until(within: 5) { FakeServer.asked.contains("/api/me/feedback") }
        try replaceOnDisk(with: tokenB)
        await app.refresh(waiting: false)
        app.startReport()
        FakeServer.release("/api/me/feedback")
        await until(within: 5) { !app.reportSending }
        #expect(app.reporting && !app.reportSent && app.reportResult == nil)
        app.cancelReport()
    }

    @MainActor @Test func pressingReturnAgainSendsOneReport() async throws {
        let app = await signedInWithoutAnEmail()
        defer { quit(app) }
        app.startReport()
        app.reportNote = "NOTE"
        FakeServer.hold("/api/me/feedback")
        app.sendReport()
        await until(within: 5) { FakeServer.waiting("/api/me/feedback") == 1 }
        app.sendReport()
        try await Task.sleep(for: .milliseconds(200))
        FakeServer.release("/api/me/feedback")
        await until(within: 5) { !app.reportSending }
        #expect(FakeServer.senders("POST /api/me/feedback").count == 1 && app.reportSent)
    }

    @MainActor @Test func pressingReturnAgainAsksForOneSignInEmail() async throws {
        let start = "/api/auth/app/start"
        let app = await signedInWithoutAnEmail()
        defer { quit(app) }
        FakeServer.hold(start)
        app.askForCode(email: "a@example")
        #expect(!app.signingIn)
        app.askForCode(email: "a@example.com ")
        await until(within: 5) { FakeServer.waiting(start) == 1 }
        app.askForCode(email: "a@example.com")
        try await Task.sleep(for: .milliseconds(200))
        #expect(FakeServer.senders(start).count == 1 && app.signingIn)
        app.cancelSignIn()
        FakeServer.release(start)
    }

    @MainActor @Test func signingOutOfTheLastAccountLeavesTheNewOneSignedIn() async throws {
        let (app, _) = try await settingsOfA()
        defer { quit(app) }
        app.unpair()
        #expect(app.paired && app.plan == nil && TokenStore.read() == tokenB)
        try await Task.sleep(for: .milliseconds(200))
        #expect(FakeServer.changes(from: tokenB) == [])
    }

    @MainActor @Test func theMapNoticesAnotherAccountsTokenToo() async throws {
        let (app, _) = try await settingsOfA()
        defer { quit(app) }
        let map = MapModel()
        map.open(stop: "COM3")
        FakeServer.hold("/api/me/next", "/api/me/day")
        await map.refreshBoard(app: app)
        #expect(app.plan == nil && app.day == nil && app.session == 2)
    }

    @MainActor @Test func aPressIsOnlyForTheAccountItWasAskedAbout() async throws {
        let (app, _) = try await settingsOfA()
        defer { quit(app) }
        let asked = app.session
        _ = app.currentToken()
        #expect(app.session != asked)
        app.unpair(askedIn: asked)
        app.deleteAnonymousAccount(askedIn: asked)
        try await Task.sleep(for: .milliseconds(200))
        #expect(app.paired && TokenStore.read() == tokenB && FakeServer.changes(from: tokenB) == [])
    }

    @MainActor @Test(.enabled(if: AXIsProcessTrusted()))
    func aQuestionAboutOneAccountClosesWhenAnotherTakesOver() async throws {
        let (app, settings, window) = try await asked("Sign out of this Mac")
        defer { quit(app) }
        defer { window.close() }
        try replaceOnDisk(with: tokenB)
        await app.refresh(waiting: false)
        settings.reset()
        await settings.load()
        #expect(settings.me?.email == "b@example.com")
        await until(within: 5) { window.attachedSheet == nil }
        #expect(window.attachedSheet == nil)
    }

    @MainActor @Test(.enabled(if: AXIsProcessTrusted()), arguments: [("Sign out of this Mac", "Sign out"), ("Delete account", "Delete")])
    func aPressBeforeTheQuestionHasClosedDoesNothingToTheNextAccount(_ question: String, _ yes: String) async throws {
        let (app, _, window) = try await asked(question)
        defer { quit(app) }
        defer { window.close() }
        let sheet = try #require(window.attachedSheet)
        await readOut()
        try replaceOnDisk(with: tokenB)
        _ = app.currentToken()
        press(yes, in: sheet)
        try await Task.sleep(for: .milliseconds(700))
        #expect(window.attachedSheet == nil)
        #expect(app.paired && TokenStore.read() == tokenB && FakeServer.changes(from: tokenB) == [])
    }

    @MainActor private func asked(_ question: String) async throws -> (AppModel, SetupModel, NSWindow) {
        let app = await signedInWithoutAnEmail()
        app.anonymous = question == "Delete account"
        _ = app.takeNewAccount()
        for (token, name) in [(tokenA, "a"), (tokenB, "b")] {
            FakeServer.answer("/api/campus", to: token, with: try campusReply())
            FakeServer.answer("/api/me", to: token, with: #"{"email":"\#(name)@example.com","anonymous":\#(app.anonymous)}"#)
        }
        let settings = SetupModel(app: app)
        NSApplication.shared.setActivationPolicy(.accessory)
        NSApplication.shared.finishLaunching()
        let window = NSWindow(
            contentRect: .init(x: 0, y: 0, width: 700, height: 900), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        await settings.load()
        window.contentView = NSHostingView(rootView: SettingsPaneView(pane: .account, app: app, setup: settings))
        window.orderFrontRegardless()
        #expect(settings.me?.email == "a@example.com")
        await readOut()
        #expect(press(question, in: window))
        await until(within: 5) { window.attachedSheet != nil }
        return (app, settings, window)
    }

    private func readOut() async {
        let pid = getpid()
        await withCheckedContinuation { read in
            Thread.detachNewThread {
                func children(_ e: AXUIElement, _ name: String) -> [AXUIElement] {
                    var v: AnyObject?
                    return AXUIElementCopyAttributeValue(e, name as CFString, &v) == .success ? v as? [AXUIElement] ?? [] : []
                }
                func walk(_ e: AXUIElement) { children(e, kAXChildrenAttribute).forEach(walk) }
                children(AXUIElementCreateApplication(pid), kAXWindowsAttribute).forEach(walk)
                read.resume()
            }
        }
    }

    @discardableResult
    @MainActor private func press(_ button: String, in window: NSWindow) -> Bool {
        func get(_ o: NSObject, _ name: String) -> Any? {
            let ask = NSSelectorFromString(name)
            return o.responds(to: ask) ? o.perform(ask)?.takeUnretainedValue() : nil
        }
        func find(_ e: Any) -> NSObject? {
            guard let e = e as? NSObject else { return nil }
            let names = ["accessibilityLabel", "accessibilityTitle"].map { get(e, $0) as? String }
            if get(e, "accessibilityRole") as? String == "AXButton", names.contains(button) { return e }
            for child in get(e, "accessibilityChildren") as? [Any] ?? [] { if let hit = find(child) { return hit } }
            return nil
        }
        let press = NSSelectorFromString("accessibilityPerformPress")
        guard let hit = find(window), hit.responds(to: press) else {
            Issue.record("no button \(button)")
            return false
        }
        typealias Press = @convention(c) (NSObject, Selector) -> Bool
        return unsafeBitCast(hit.method(for: press), to: Press.self)(hit, press)
    }

    private func campusReply() throws -> String {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../fixtures/setup")
            .standardized
        return try String(contentsOf: root.appendingPathComponent("campus-en.json"), encoding: .utf8)
    }
}
