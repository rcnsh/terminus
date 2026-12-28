import XCTest

@testable import Terminus

@MainActor final class WidgetSlotTests: XCTestCase {
    private let slot = "places.medium"
    private let home = WidgetMode.to(id: "place:home", label: "Home")
    private let lab = WidgetMode.to(id: "place:lab", label: "Lab")

    override func setUp() async throws {
        AppModel.shared.clearLocal()
        await FakeServer.signIn()
    }

    override func tearDown() async throws {
        FakeServer.fail(FakeServer.next, nil)
        await FakeServer.signOut()
    }

    func testAPlaceThatFailsSaysSoOnItsOwnCard() async {
        FakeServer.fail(FakeServer.next, .notConnectedToInternet)
        await WidgetStore.choose(home, slot: slot)
        XCTAssertEqual(WidgetStore.slot(slot).mode, "place:home")
        XCTAssertEqual(WidgetStore.slot(slot).error, L("Offline"))
    }

    func testAPlaceWhoseReplyCannotBeReadIsNotOffline() async {
        FakeServer.reply(FakeServer.next, .init(body: "<html>Sign in to Wi-Fi</html>"))
        await WidgetStore.choose(home, slot: slot)
        XCTAssertEqual(WidgetStore.slot(slot).error, L("Unexpected response from terminus"))
    }

    func testAPlaceThatFailsLateLeavesTheNextPlacesCardAlone() async {
        FakeServer.hold(FakeServer.next)
        let first = Task { await WidgetStore.choose(home, slot: slot) }
        await FakeServer.until("the first place is asked for") { FakeServer.waiting(FakeServer.next) == 1 }
        let second = Task { await WidgetStore.choose(lab, slot: slot) }
        await FakeServer.until("the second place is asked for") { FakeServer.waiting(FakeServer.next) == 2 }
        FakeServer.release(FakeServer.next, nth: 1)
        await second.value
        XCTAssertNil(WidgetStore.slot(slot).error)
        FakeServer.fail(FakeServer.next, .notConnectedToInternet)
        FakeServer.release(FakeServer.next, nth: 0)
        await first.value
        let shown = WidgetStore.slot(slot)
        XCTAssertEqual(shown.mode, "place:lab")
        XCTAssertNotNil(shown.answer)
        XCTAssertNil(shown.error)
    }

    func testAnOlderRequestThatFailsLateLeavesTheNewerAnswerAlone() async {
        FakeServer.hold(FakeServer.next)
        let older = Task { await WidgetStore.choose(home, slot: slot) }
        await FakeServer.until("the place is asked for") { FakeServer.waiting(FakeServer.next) == 1 }
        let newer = Task { await WidgetStore.fetch(slot: slot) }
        await FakeServer.until("the place is asked for again") { FakeServer.waiting(FakeServer.next) == 2 }
        FakeServer.release(FakeServer.next, nth: 1)
        await newer.value
        XCTAssertNil(WidgetStore.slot(slot).error)
        FakeServer.fail(FakeServer.next, .notConnectedToInternet)
        FakeServer.release(FakeServer.next, nth: 0)
        await older.value
        XCTAssertNotNil(WidgetStore.slot(slot).answer)
        XCTAssertNil(WidgetStore.slot(slot).error)
    }

    func testAPlaceThatFailsAfterSigningOutWritesNothing() async {
        FakeServer.hold(FakeServer.next)
        let asked = Task { await WidgetStore.choose(home, slot: slot) }
        await FakeServer.until("the place is asked for") { FakeServer.waiting(FakeServer.next) == 1 }
        AppModel.shared.clearLocal()
        FakeServer.fail(FakeServer.next, .notConnectedToInternet)
        FakeServer.release(FakeServer.next)
        await asked.value
        let file = Shared.folder.appendingPathComponent("widget-\(slot).json")
        XCTAssertFalse(FileManager.default.fileExists(atPath: file.path))
    }
}
