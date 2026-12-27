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
