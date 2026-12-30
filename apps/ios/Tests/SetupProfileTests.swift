import XCTest

@testable import Terminus

private let save = "PUT /api/me/profile"
private let importing = "POST /api/me/import"

@MainActor final class SetupProfileTests: XCTestCase {
    override func setUp() async throws { await FakeServer.signIn() }
    override func tearDown() async throws { await FakeServer.signOut() }

    private func setup(on profile: String) async -> OnboardingModel {
        FakeServer.reply(FakeServer.profile, .init(body: profile, headers: ["etag": "\"p1\""]))
        FakeServer.reply(save, .init(body: profile, headers: ["etag": "\"p2\""]))
        let setup = OnboardingModel()
        await setup.load()
        return setup
    }

    private func sent() async throws -> [String: Any] {
        await FakeServer.until("it is saved") { !FakeServer.asked(save).isEmpty }
        let body = try XCTUnwrap(FakeServer.asked(save).last?.body)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any])
    }

    func testBeforeTheProfileComesSetupShowsNoHomeAndNoClasses() {
        let setup = OnboardingModel()
        XCTAssertNil(setup.profile)
        XCTAssertEqual(setup.homeStops, [])
        XCTAssertEqual(setup.homeWalkMin, 5)
        XCTAssertEqual(setup.walkRange, 0...30)
        XCTAssertNil(setup.share)
        XCTAssertNil(setup.residence)
        XCTAssertTrue(setup.classes.isEmpty)
        XCTAssertEqual(setup.importedClasses, 0)
        setup.setHomeWalk(9)
        XCTAssertEqual(setup.homeWalkMin, 5)
    }

    func testTheLastStepOffersNoSkipOnceItsProfileHasLoaded() async {
        let unloaded = OnboardingModel(at: 2)
        XCTAssertTrue(unloaded.offersSkip)
        let setup = await setup(on: "{}")
        XCTAssertTrue(setup.offersSkip)
        setup.next()
        XCTAssertTrue(setup.offersSkip)
        setup.next()
        XCTAssertFalse(setup.offersSkip)
        setup.back()
        XCTAssertTrue(setup.offersSkip)
    }

    func testTheWeekListsImportedAndAddedClassesFromMondayByTime() async {
        let trips = #"""
            [{"day":0,"arriveByMin":600,"to":"COM3","label":"Sun"},{"day":3,"arriveByMin":540,"to":"COM3","label":"Wed"},
            {"day":1,"arriveByMin":840,"to":"COM3","label":"Mon late"}]
            """#
        let manual =
            #"[{"day":1,"arriveByMin":480,"to":"UTOWN","label":"Mon early"},{"day":6,"arriveByMin":600,"to":"UTOWN","label":"Sat"}]"#
        let setup = await setup(on: #"{"trips":\#(trips),"manual":\#(manual)}"#)
        XCTAssertEqual(setup.classes.map(\.trip.label), ["Mon early", "Mon late", "Wed", "Sat", "Sun"])
        XCTAssertEqual(setup.classes.map(\.trip.to), ["UTOWN", "COM3", "COM3", "UTOWN", "COM3"])
        XCTAssertEqual(Set(setup.classes.map(\.id)).count, 5)
        XCTAssertEqual(setup.importedClasses, 3)
    }

    func testAWalkIsKeptWithinTheRangeTheServerGives() async throws {
        let setup = await setup(on: #"{"homeWalkMin":5,"limits":{"homeWalkMin":{"min":2,"max":12}}}"#)
        XCTAssertEqual(setup.walkRange, 2...12)
        XCTAssertEqual(setup.homeWalkMin, 5)
        setup.setHomeWalk(40)
        XCTAssertEqual(setup.homeWalkMin, 12)
        setup.setHomeWalk(0)
        XCTAssertEqual(setup.homeWalkMin, 2)
        setup.setHomeWalk(7)
        XCTAssertEqual(setup.homeWalkMin, 7)
        setup.next()
        let walk = try await sent()["homeWalkMin"] as? Int
        XCTAssertEqual(walk, 7)
    }

    func testAProfileWithoutARangeTakesAWalkOfUpToHalfAnHour() async {
        let setup = await setup(on: #"{"home":{"stops":["UTOWN","COM3"]}}"#)
        XCTAssertEqual(setup.walkRange, 0...30)
        XCTAssertEqual(setup.homeWalkMin, 5)
        XCTAssertEqual(setup.homeStops, ["UTOWN", "COM3"])
        setup.setHomeWalk(31)
        XCTAssertEqual(setup.homeWalkMin, 30)
        setup.setHomeWalk(-1)
        XCTAssertEqual(setup.homeWalkMin, 0)
    }

    func testTheLinkIsTheProfilesUntilAnotherIsTyped() async {
        let kept = "https://nusmods.com/timetable/sem-1/share?CS2030S=LEC:1"
        let setup = await setup(on: #"{"share":"\#(kept)"}"#)
        XCTAssertEqual(setup.link, kept)
        XCTAssertFalse(setup.linkPending)
        setup.link = " \(kept)\n"
        XCTAssertFalse(setup.linkPending)
        setup.link = "https://nusmods.com/timetable/sem-1/share?CS2040S=LEC:1"
        XCTAssertTrue(setup.linkPending)
        setup.link = ""
        XCTAssertFalse(setup.linkPending)
    }

    func testAProfileWithNoLinkLeavesTheFieldEmpty() async {
        for profile in [#"{"share":null}"#, #"{"share":""}"#, "{}"] {
            let setup = await setup(on: profile)
            XCTAssertEqual(setup.link, "", profile)
            XCTAssertFalse(setup.linkPending, profile)
            setup.link = "https://nusmods.com/timetable/sem-1/share?CS2040S=LEC:1"
            XCTAssertTrue(setup.linkPending, profile)
        }
    }

    func testDeferredClassesSurviveReloadAndAStaleStopChoiceCannotAddAnotherClass() throws {
        let row: [String: Any] = ["module": "CS2030", "venue": "OTHER-1", "day": 3, "arriveByMin": 540, "offCampus": true]
        let saved = ProfileDoc(["unresolved": [row]])
        var reopened = try XCTUnwrap(ProfileDoc(data: saved.data))
        let u = try XCTUnwrap(reopened.unplaced.first)
        XCTAssertTrue(u.offCampus)
        reopened.resolve(u, to: nil)
        var skipped = try XCTUnwrap(ProfileDoc(data: reopened.data))
        XCTAssertTrue(skipped.unplaced.isEmpty)
        skipped.resolve(u, to: "COM3")
        XCTAssertTrue(skipped.refused.contains(.classChanged))
        XCTAssertTrue(skipped.manual.isEmpty)
        skipped.restore(u)
        XCTAssertEqual(skipped.unplaced, [u])
        XCTAssertTrue(skipped.skippedClasses.isEmpty)
        var placed = skipped
        placed.resolve(u, to: "COM3")
        placed.resolve(u, to: "UTOWN")
        XCTAssertEqual(placed.trips.map(\.to), ["COM3"])
        XCTAssertTrue(placed.unplaced.isEmpty)
    }

    func testAClassGivenAStopKeepsItsTeachingWeeksAndTerm() async throws {
        let gym = #"{"day":2,"arriveByMin":1080,"to":"UTOWN","label":"Gym","venue":"","weeks":[1,2]}"#
        let lecture = #"{"day":1,"arriveByMin":600,"to":"COM3","label":"CS2030S Lecture","venue":"LT19"}"#
        let profile = #"{"trips":[\#(lecture)],"manual":[\#(gym)]}"#
        let setup = await setup(on: "{}")
        FakeServer.reply(
            importing,
            .init(
                body: #"""
                    {"profile":\#(profile),"unresolved":[
                    {"module":"CS2040S","venue":"COM1-0212","day":3,"arriveByMin":840,"endMin":960,"weeks":[3,4,5]},
                    {"module":"GEA1000","venue":"E-Hybrid_B","day":4,"arriveByMin":540,"weeks":{"start":"2026-09-01","end":"2026-09-30","weekInterval":2}}]}
                    """#, headers: ["etag": "\"p2\""]))
        setup.link = "https://nusmods.com/timetable/sem-1/share?CS2030S=LEC:1"
        let imported = await setup.importTimetable()
        XCTAssertTrue(imported)
        XCTAssertEqual(setup.importedClasses, 1)
        XCTAssertEqual(setup.unplaced.map(\.module), ["CS2040S", "GEA1000"])
        FakeServer.forget()
        setup.edit { [u = setup.unplaced[0]] in $0.resolve(u, to: "COM3") }
        XCTAssertEqual(setup.unplaced.map(\.module), ["GEA1000"])
        setup.edit { [u = setup.unplaced[0]] in $0.resolve(u, to: "UTOWN") }
        XCTAssertTrue(setup.unplaced.isEmpty)
        XCTAssertEqual(setup.importedClasses, 3)
        setup.next()
        let doc = try await sent()
        XCTAssertEqual(
            doc["manual"] as? NSArray, [["day": 2, "arriveByMin": 1080, "to": "UTOWN", "label": "Gym", "venue": "", "weeks": [1, 2]]])
        XCTAssertEqual(
            doc["trips"] as? NSArray,
            [
                ["day": 1, "arriveByMin": 600, "to": "COM3", "label": "CS2030S Lecture", "venue": "LT19"],
                [
                    "day": 3, "arriveByMin": 840, "endMin": 960, "to": "COM3", "label": "CS2040S @ COM1", "venue": "COM1-0212",
                    "weeks": [3, 4, 5],
                ],
                [
                    "day": 4, "arriveByMin": 540, "to": "UTOWN", "label": "GEA1000 @ E-Hybrid_B", "venue": "E-Hybrid_B",
                    "weeks": ["start": "2026-09-01", "end": "2026-09-30", "weekInterval": 2],
                ],
            ])
    }
}
