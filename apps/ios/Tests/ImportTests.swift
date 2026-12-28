import XCTest

@testable import Terminus

@MainActor final class ImportTests: XCTestCase {
    override func setUp() async throws { await FakeServer.signIn() }
    override func tearDown() async throws { await FakeServer.signOut() }

    func testTheSaveAfterAnImportIsOfTheProfileItLeft() async {
        let save = "PUT /api/me/profile"
        FakeServer.reply("POST /api/me/import", .init(body: #"{"profile":{"trips":[]}}"#, headers: ["etag": "\"p2\""]))
        FakeServer.reply(save, .init(body: #"{"trips":[],"seen":["onboarding"]}"#, headers: ["etag": "\"p3\""]))
        let setup = OnboardingModel()
        await setup.load()
        setup.link = "https://nusmods.com/timetable/sem-1/share?CS2030S=LEC:1"
        let imported = await setup.importTimetable()
        XCTAssertTrue(imported)
        FakeServer.forget()
        setup.finish()
        await FakeServer.until("saved") { !FakeServer.asked(save).isEmpty }
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(save).map(\.ifMatch), ["\"p2\""])
    }

    func testImportingAnEndedSemesterStillAsksForTheNewOne() async {
        let model = SettingsModel.shared
        let line = "POST /api/me/import"
        let link = "https://nusmods.com/timetable/sem-1/share?CS2030S=LEC:1"
        func me(_ due: Bool, _ term: String) -> FakeServer.Reply {
            .init(body: #"{"email":"you@u.nus.edu","anonymous":false,"needsReimport":\#(due),"term":"\#(term)"}"#)
        }
        func importing(_ extra: String) async {
            FakeServer.reply(line, .init(body: #"{"profile":{"trips":[]},"term":"Semester 1"\#(extra)}"#, headers: ["etag": "\"p2\""]))
            FakeServer.forget()
            model.importTimetable(link)
            await FakeServer.until("imported") { model.imported != nil }
            await FakeServer.quiet()
        }
        FakeServer.reply(FakeServer.me, me(true, "Special term"))
        await model.refresh()
        XCTAssertEqual(model.me?.needsReimport, true)
        await importing(#","needsReimport":true,"reimportReason":"ended""#)
        XCTAssertEqual(model.me?.needsReimport, true)
        XCTAssertEqual(model.me?.term, "Semester 1")
        XCTAssertEqual(FakeServer.asked(FakeServer.me).count, 0)
        await importing(#","needsReimport":false,"reimportReason":null"#)
        XCTAssertEqual(model.me?.needsReimport, false)
        FakeServer.reply(FakeServer.me, me(true, "Semester 1"))
        await importing("")
        XCTAssertEqual(model.me?.needsReimport, true, "an older server is asked")
    }

    func testAnAccountReadFromBeforeAnImportDoesNotBringItsTermBack() async {
        let model = SettingsModel.shared
        let me = { (due: Bool, term: String) in
            FakeServer.Reply(body: #"{"email":"you@u.nus.edu","anonymous":false,"needsReimport":\#(due),"term":"\#(term)"}"#)
        }
        FakeServer.reply(
            "POST /api/me/import",
            .init(
                body: #"{"profile":{"trips":[]},"term":"Semester 2","needsReimport":false,"reimportReason":null}"#,
                headers: ["etag": "\"p2\""]))
        for known in [true, false] {
            model.reset()
            FakeServer.reply(FakeServer.me, me(true, "Semester 1"))
            FakeServer.hold(FakeServer.me)
            defer { FakeServer.release(FakeServer.me) }
            let first = Task { await model.refresh() }
            await FakeServer.until("asked") { FakeServer.waiting(FakeServer.me) == 1 }
            var late = first
            if known {
                FakeServer.release(FakeServer.me, nth: 0)
                await first.value
                late = Task { await model.refresh() }
                await FakeServer.until("asked again") { FakeServer.waiting(FakeServer.me) == 1 }
            }
            model.importTimetable("https://nusmods.com/timetable/sem-1/share?CS2030S=LEC:1")
            await FakeServer.until("imported") { model.imported != nil }
            FakeServer.release(FakeServer.me, nth: 0)
            await late.value
            XCTAssertNotEqual(model.me?.term, "Semester 1", "known: \(known)")
            FakeServer.reply(FakeServer.me, me(false, "Semester 2"))
            FakeServer.release(FakeServer.me)
            await FakeServer.until("the new term") { model.me?.term == "Semester 2" }
            XCTAssertEqual(model.me?.needsReimport, false, "known: \(known)")
        }
    }

    func testSettingsAndSearchNameStopsInTheLanguageChosenLast() async throws {
        let was = Prefs.shared.lang
        defer { Prefs.shared.lang = was }
        let (settings, app) = (SettingsModel.shared, AppModel.shared)
        func places(zh: Bool) throws -> [Destination] {
            let data = try XCTUnwrap(SetupFiles.campus(zh: zh)).data
            return try XCTUnwrap(CampusCopy.parse(data)?.campus).destinations
        }
        XCTAssertNotEqual(try places(zh: true), try places(zh: false))
        FakeServer.fail(FakeServer.campus, .notConnectedToInternet)
        for zh in [true, false, true] {
            Prefs.shared.lang = zh ? "zh" : "en"
            await settings.loadCampus()
            app.loadDestinations()
            XCTAssertEqual(settings.campus?.destinations, try XCTUnwrap(CampusStore.shared.inMemory?.campus).destinations)
            await FakeServer.until("search follows") { app.destinations == CampusStore.shared.inMemory?.campus?.destinations }
        }
    }

    func testSkippingSetupDuringAnImportIsRememberedWhetherOrNotItWorks() async throws {
        let (line, save) = ("POST /api/me/import", "PUT /api/me/profile")
        let was = Lang.pref
        defer { Lang.pref = was }
        Lang.pref = "en"
        FakeServer.reply(FakeServer.profile, .init(body: #"{"lang":"auto"}"#, headers: ["etag": "\"p1\""]))
        for works in [false, true] {
            FakeServer.reply(
                line,
                works
                    ? .init(body: #"{"profile":{"trips":[]}}"#, headers: ["etag": "\"p2\""])
                    : .init(status: 400, body: #"{"error":"that is not a share link"}"#))
            FakeServer.reply(save, .init(body: #"{"trips":[]}"#, headers: ["etag": "\"p3\""]))
            FakeServer.hold(line)
            defer { FakeServer.release(line) }
            FakeServer.forget()
            let setup = OnboardingModel()
            await setup.load()
            setup.link = "https://nusmods.com/timetable/sem-1/share?CS2030S=LEC:1"
            let done = Task { await setup.importTimetable() }
            await FakeServer.until("importing") { FakeServer.waiting(line) == 1 }
            setup.edit { $0.walkPace = "fast" }
            setup.finish(by: .skip)
            await FakeServer.whileHeld()
            FakeServer.release(line)
            let worked = await done.value
            XCTAssertEqual(worked, works)
            await FakeServer.until("saved") { !FakeServer.asked(save).isEmpty }
            await FakeServer.quiet()
            let sent = FakeServer.asked(save).compactMap { $0.body.flatMap { ProfileDoc(data: Data($0.utf8)) } }
            XCTAssertTrue(sent.contains { $0.json["seen"] as? [String] == ["onboarding"] }, "works: \(works), \(sent.map(\.json))")
            XCTAssertTrue(sent.allSatisfy { $0.json["walkPace"] == nil }, "no answers are taken during an import")
        }
    }

    private func stepAfterContinue(_ reply: String) async -> OnboardingModel {
        let link = "https://nusmods.com/timetable/sem-1/share?CS2030S=LEC:1"
        FakeServer.reply(
            "POST /api/me/import",
            .init(body: #"{"profile":{"trips":[],"share":"\#(link)"}\#(reply)}"#, headers: ["etag": "\"p2\""]))
        let setup = OnboardingModel(at: 1)
        await setup.load()
        setup.link = link
        await setup.importAndContinue()
        XCTAssertNotNil(setup.imported)
        XCTAssertFalse(setup.linkPending, "the next Continue moves on")
        return setup
    }

    func testContinueStaysToShowClassesItCouldNotPlace() async {
        let unplaced = await stepAfterContinue(
            #","unresolved":[{"module":"CS2030S","venue":"MYSTERY-1","day":1,"arriveByMin":600}]"#)
        XCTAssertEqual(unplaced.step, 1)
        XCTAssertEqual(unplaced.unplaced.map(\.venue), ["MYSTERY-1"])
        let missing = await stepAfterContinue(#","missing":["CS2040S"]"#)
        XCTAssertEqual(missing.step, 1)
        let clean = await stepAfterContinue("")
        XCTAssertEqual(clean.step, 2)
    }

    func testAFailedImportIsKeptApartFromWhatEveryStepSays() async {
        let line = "POST /api/me/import"
        FakeServer.reply(line, .init(status: 400, body: #"{"error":"that is not a share link"}"#))
        let setup = OnboardingModel()
        await setup.load()
        setup.link = "https://example.com"
        let failed = await setup.importTimetable()
        XCTAssertFalse(failed)
        XCTAssertNotNil(setup.importError)
        XCTAssertNil(setup.message)
        FakeServer.reply(line, .init(body: #"{"profile":{"trips":[]}}"#, headers: ["etag": "\"p2\""]))
        let imported = await setup.importTimetable()
        XCTAssertTrue(imported)
        XCTAssertNil(setup.importError)
    }
}
