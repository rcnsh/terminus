import XCTest

@testable import Terminus

@MainActor final class BusCountsTests: XCTestCase {
    private let model = BusesModel.shared

    override func setUp() async throws {
        await FakeServer.signIn()
        model.sync()
        model.section = .services
    }

    override func tearDown() async throws { await FakeServer.signOut() }

    func testLeavingStopsWhileTheCountsLoadStillBringsThem() async {
        FakeServer.hold(FakeServer.lines)
        let visit = Task { await model.refreshLines() }
        await FakeServer.until("asked") { FakeServer.asked(FakeServer.lines).count == 1 }
        visit.cancel()
        try? await Task.sleep(for: .milliseconds(50))
        FakeServer.release(FakeServer.lines)
        await FakeServer.until("counts") { self.model.lineCounts["D2"]?.out == 3 }
        XCTAssertEqual(FakeServer.asked(FakeServer.lines).count, 1, "the visit that was left is the only one to ask")
    }

    func testAReturnWithNoCountsOnTheWayIsNotTimed() async {
        FakeServer.hold(FakeServer.lines)
        let visit = Task { await model.refreshLines() }
        await FakeServer.until("asked") { FakeServer.asked(FakeServer.lines).count == 1 }
        Timings.begin(.tab(.buses))
        model.noLinesToWaitFor()
        XCTAssertTrue(Timings.waiting(.tab(.buses)), "the first visit's counts are still coming")
        FakeServer.reply(FakeServer.lines, .init(status: 503))
        FakeServer.release(FakeServer.lines)
        await visit.value
        Timings.begin(.tab(.buses))
        model.noLinesToWaitFor()
        XCTAssertFalse(Timings.waiting(.tab(.buses)), "none come until the minute is up")
    }
}

@MainActor final class PinnedStopsTests: XCTestCase {
    override func setUp() async throws {
        var account = FakeServer.account
        account[FakeServer.profile] = .init(
            body: #"{"lang":"\#(Prefs.shared.lang)","clock":"\#(Prefs.shared.clock)","pinnedStops":["COM3"]}"#, headers: ["etag": "\"p1\""])
        await FakeServer.signIn(account)
    }

    override func tearDown() async throws { await FakeServer.signOut() }

    func testFailedServicesStopsTimingEvenWithPins() async {
        let model = BusesModel.shared
        model.section = .services
        XCTAssertEqual(model.pinFocus, "COM3")
        FakeServer.reply(FakeServer.lines, .init(status: 503))
        Timings.begin(.tab(.buses))
        await model.refreshLines()
        XCTAssertFalse(Timings.waiting(.tab(.buses)))
    }

    func testThePinsAreInPlaceBeforeStopsFirstOpens() async {
        XCTAssertEqual(BusesModel.shared.pinsState, .ready)
        XCTAssertEqual(BusesModel.shared.shownPins, ["COM3"])
    }

    func testStopsHasItsPinsFromTheProfileTheAppAlreadyRead() async {
        let model = BusesModel.shared
        FakeServer.hold(FakeServer.profile)
        let visit = Task { await model.loadProfile() }
        await FakeServer.until("asked") { !FakeServer.asked(FakeServer.profile).isEmpty }
        XCTAssertEqual(model.pinsState, .ready)
        XCTAssertEqual(model.shownPins, ["COM3"])
        FakeServer.reply(FakeServer.profile, .init(body: #"{"pinnedStops":["COM3","PGP"]}"#))
        FakeServer.release(FakeServer.profile)
        await visit.value
        XCTAssertEqual(model.shownPins, ["COM3", "PGP"], "changed on another device")
    }

    func testAPinThatFailsLeavesTheOneSavedMeanwhile() async {
        let model = BusesModel.shared
        let save = "PUT /api/me/profile"
        FakeServer.hold(save)
        model.togglePin("PGP")
        await FakeServer.until("the first pin is being saved") { FakeServer.waiting(save) == 1 }
        model.togglePin("UTOWN")
        await FakeServer.until("the second pin is being saved") { FakeServer.waiting(save) == 2 }
        XCTAssertEqual(model.shownPins, ["COM3", "PGP", "UTOWN"])
        FakeServer.reply(save, .init(body: #"{"pinnedStops":["COM3","UTOWN"]}"#, headers: ["etag": "\"p2\""]))
        FakeServer.release(save, nth: 1)
        await FakeServer.until("the second pin is saved") { model.shownPins == ["COM3", "UTOWN"] }
        FakeServer.reply(save, .init(status: 400, body: #"{"error":"no"}"#))
        FakeServer.release(save, nth: 0)
        await FakeServer.until("the first pin is refused") { model.note == L("Couldn't save. Try again.") }
        XCTAssertEqual(model.shownPins, ["COM3", "UTOWN"], "the server has the second pin")
    }
}
