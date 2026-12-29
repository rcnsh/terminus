import XCTest

@testable import Terminus

@MainActor final class NoteTests: XCTestCase {
    func testANoteSaidAgainStaysItsWholeTime() async {
        let app = AppModel.shared
        app.say("Couldn't save. Try again.", for: 0.2)
        app.say("Couldn't save. Try again.", for: 1.5)
        try? await Task.sleep(for: .milliseconds(500))
        XCTAssertEqual(app.note, "Couldn't save. Try again.", "only the first's time is up")
        await FakeServer.until("it goes") { app.note == nil }
    }

    func testANoteStaysTheTimeItIsGiven() async {
        let app = AppModel.shared
        let (clock, real) = (HeldClock(), app.noteClock)
        app.noteClock = clock
        defer { app.noteClock = real }
        app.say("Couldn't save. Try again.", for: 10)
        await FakeServer.until("its time begins") { clock.waiting == 1 }
        clock.pass(.seconds(5))
        await FakeServer.quiet()
        XCTAssertEqual(app.note, "Couldn't save. Try again.", "still there after a note's usual four seconds")
        clock.pass(.seconds(5))
        await FakeServer.until("it goes") { app.note == nil }
    }

    func testALaterNoteOutlastsAnEarlierOne() async {
        let app = AppModel.shared
        app.say("Couldn't save. Try again.", for: 0.2)
        app.say("Couldn't send. Try again.", for: 0.6)
        try? await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(app.note, "Couldn't send. Try again.")
        await FakeServer.until("it goes") { app.note == nil }
    }
}
