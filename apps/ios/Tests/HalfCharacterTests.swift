import XCTest

@testable import Terminus

@MainActor final class HalfCharacterTests: XCTestCase {
    private let save = "PUT /api/me/profile"
    private let cut = String(repeating: "x", count: 39)
    private var half: String { cut + #"\ud83d"# }
    private var whole: String { cut + #"\ud83d\ude00"# }

    private func profile(_ venue: String, walk: Int = 5) -> String {
        #"{"homeWalkMin":\#(walk),"manual":[{"day":1,"arriveByMin":600,"to":"COM3","label":"CS2030","venue":"\#(venue)"}]}"#
    }

    private func day(label: String = "CS2030", venue: String = "COM4") throws -> DayPlan {
        let item = #"{"kind":"class","key":"a","label":"\#(label)","startsAt":"2026-10-07T02:00:00Z","venue":"\#(venue)"}"#
        return try JSONDecoder().decode(DayPlan.self, from: Data(#"{"date":"2026-10-07","items":[\#(item)]}"#.utf8))
    }

    private func card(_ title: String) throws -> NextAnswer {
        let json = #"{"label":"D2","mode":"trip","places":[],"card":{"kind":"trip","title":"\#(title)"}}"#
        return try NextAnswer.decode(Data(json.utf8))
    }

    override func tearDown() async throws { await FakeServer.signOut() }

    func testOneVenueCutInHalfMakesTheWholeProfileUnreadable() {
        XCTAssertEqual(ProfileDoc(data: Data(profile(whole).utf8))?.manual.first?.venue, cut + "😀")
        XCTAssertNil(ProfileDoc(data: Data(profile(half).utf8)))
    }

    func testADayIsStillReadWithOnlyThatNameBlank() throws {
        XCTAssertEqual(try day(venue: half).items.first?.label, "CS2030", "the app has no use for the venue")
        XCTAssertEqual(try day(label: whole).items.first?.label, cut + "😀")
        XCTAssertEqual(try day(label: half).items.first?.label, "")
    }

    func testACardIsStillReadWithItsLabelForATitle() throws {
        XCTAssertEqual(try card(whole).title, cut + "😀")
        XCTAssertEqual(try card(half).title, "D2")
    }

    func testSettingsHasNoProfileAndSaysNothing() async {
        await FakeServer.signIn()
        SettingsModel.shared.reset()
        FakeServer.reply(FakeServer.profile, .init(body: profile(half), headers: ["etag": "\"p1\""]))
        await SettingsModel.shared.refresh()
        XCTAssertEqual(FakeServer.asked(FakeServer.profile).count, 1)
        XCTAssertNil(SettingsModel.shared.profile)
        XCTAssertNil(SettingsModel.shared.message)
    }

    func testASaveTheServerMadeIsSaidToHaveFailed() async {
        FakeServer.start([
            save: .init(body: profile(half, walk: 6), headers: ["etag": "\"p2\""]),
            FakeServer.profile: .init(body: profile(half, walk: 6), headers: ["etag": "\"p2\""]),
        ])
        var said: [ProfileSaver.Progress] = []
        let saver = ProfileSaver(wait: .milliseconds(20))
        saver.token = { "test-token" }
        saver.progress = { said.append($0) }
        saver.loaded(ProfileDoc(data: Data(profile(cut).utf8))!, tag: "\"p1\"")
        saver.edit { $0.homeWalkMin = 6 }
        await saver.flush()
        XCTAssertEqual([FakeServer.asked(save).count, FakeServer.asked(FakeServer.profile).count], [1, 1])
        XCTAssertEqual(saver.doc?.homeWalkMin, 5)
        guard case .failed = said.last else { return XCTFail("\(said)") }
    }
}
