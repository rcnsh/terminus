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
