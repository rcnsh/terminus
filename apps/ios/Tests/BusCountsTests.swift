import XCTest

@testable import Terminus

@MainActor final class BusCountsTests: XCTestCase {
    private let model = BusesModel.shared

    override func setUp() async throws {
        await FakeServer.signIn()
        model.sync()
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
