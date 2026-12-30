import XCTest

@testable import Terminus

@MainActor final class DoubtfulPinTests: XCTestCase {
    private let save = "PUT /api/me/profile"

    override func tearDown() async throws { FakeServer.stop() }

    private func pin(_ reply: FakeServer.Reply, then read: String) async -> Result<[String], any Error> {
        FakeServer.start([FakeServer.profile: .init(body: #"{"pinnedStops":[]}"#, headers: ["etag": "\"1\""]), save: reply])
        FakeServer.hold(save)
        let saving = Task { () -> Result<[String], any Error> in
            do {
                let saved = try await Api(token: "t").changeProfile { $0["pinnedStops"] = ["COM3"] }
                return .success(saved["pinnedStops"] as? [String] ?? [])
            } catch { return .failure(error) }
        }
        await FakeServer.until("sent") { FakeServer.asked(save).count == 1 }
        FakeServer.reply(FakeServer.profile, .init(body: read, headers: ["etag": "\"2\""]))
        FakeServer.release(save)
        return await saving.value
    }

    func testAPinTheServerKeptIsKept() async throws {
        for reply in [FakeServer.Reply(status: 502), .init(status: 503, headers: ["retry-after": "1"]), .init(body: "{\"pinned")] {
            let out = await pin(reply, then: #"{"pinnedStops":["COM3"]}"#)
            XCTAssertEqual(try out.get(), ["COM3"])
            XCTAssertEqual(FakeServer.asked, [FakeServer.profile, save, FakeServer.profile])
        }
    }

    func testAPinTheServerDidNotKeepFailsWithTheSavesReason() async {
        let out = await pin(.init(status: 502, body: #"{"error":"the save broke"}"#), then: #"{"pinnedStops":[]}"#)
        XCTAssertThrowsError(try out.get()) { XCTAssertEqual(($0 as? ApiError)?.message, "The save broke.") }
        XCTAssertEqual(FakeServer.asked, [FakeServer.profile, save, FakeServer.profile])
    }

    func testARefusedPinIsNotLookedInto() async {
        let out = await pin(.init(status: 400, body: #"{"error":"no"}"#), then: #"{"pinnedStops":["COM3"]}"#)
        XCTAssertThrowsError(try out.get())
        XCTAssertEqual(FakeServer.asked, [FakeServer.profile, save])
    }
}
