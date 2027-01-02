import CoreLocation
import XCTest

@testable import Terminus

private let save = "PUT /api/me/profile"

@MainActor private func kept(home: [String: Any], walk: Int = 5) -> FakeServer.Reply {
    var p = SetupFiles.profile!.json
    p["home"] = home
    p["homeWalkMin"] = walk
    p["lang"] = Prefs.shared.lang
    p["clock"] = Prefs.shared.clock
    return .init(body: String(decoding: ProfileDoc(p).data, as: UTF8.self), headers: ["etag": "\"r1\""])
}

private func sentHome(for token: String? = nil) throws -> [String: Any] {
    let body = try XCTUnwrap(FakeServer.asked(save).last { token == nil || $0.token == token }?.body)
    let sent = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any])
    return try XCTUnwrap(sent["home"] as? [String: Any])
}

@MainActor private func whileLooking(_ gps: FakeManager, _ find: @escaping @MainActor () async -> Void, _ meanwhile: () -> Void) async {
    let asked = gps.asked
    let looking = Task { await find() }
    await FakeServer.until("the location is asked for") { gps.asked == asked + 1 }
    meanwhile()
    gps.arrive(fix())
    await looking.value
    gps.held = nil
}

final class ResidenceInProfileTests: XCTestCase {
    private func campus() throws -> Campus {
        try JSONDecoder().decode(Campus.self, from: XCTUnwrap(SetupFiles.campus(zh: false)).data)
    }

    private func home(_ stops: [String], _ residence: Any) -> ProfileDoc {
        ProfileDoc(["home": ["stops": stops, "residence": residence] as [String: Any]])
    }

    func testTheResidenceShownIsTheOneTheProfileNames() throws {
        let campus = try campus()
        for (code, name) in [
            ("TEMBUSU", "Tembusu College"), ("UTR", "UTown Residence"), ("SHEARES", "Sheares Hall"), ("KRH", "Kent Ridge Hall"),
        ] {
            let stops = try XCTUnwrap(campus.residences.first { $0.code == code }).stops
            XCTAssertEqual(home(stops, code).residence(in: campus)?.name, name)
        }
    }

    func testStopsTheServerCallsNoResidencesShowNone() throws {
        let campus = try campus()
        XCTAssertNil(home(["UTOWN"], NSNull()).residence(in: campus))
        XCTAssertNil(home(["UTOWN"], "GONE").residence(in: campus))
        XCTAssertNil(ProfileDoc(["home": NSNull()]).residence(in: campus))
    }

    func testAPickWritesItsCodeAndStopsByHandWriteNone() throws {
        let campus = try campus()
        let tembusu = try XCTUnwrap(campus.residences.first { $0.code == "TEMBUSU" })
        var p = ProfileDoc(["home": NSNull(), "homeWalkMin": 9])
        p.setResidence(tembusu)
        XCTAssertEqual(p.json["home"] as? NSDictionary, ["stops": ["UTOWN"], "residence": "TEMBUSU"])
        XCTAssertEqual(p.homeWalkMin, 4)
        XCTAssertEqual(p.residence(in: campus), tembusu)
        p.setHomeStops(["UTOWN"])
        XCTAssertEqual(p.json["home"] as? NSDictionary, ["stops": ["UTOWN"], "residence": NSNull()])
        XCTAssertTrue(String(decoding: p.data, as: UTF8.self).contains(#""residence":null"#))
        XCTAssertNil(p.residence(in: campus))
        XCTAssertEqual(p.homeWalkMin, 4)
        p.setHomeStops([])
        XCTAssertTrue(p.json["home"] is NSNull)
    }

    func testANewFirstStopReplacesAResidencesStopsButKeepsAHandSetSecond() throws {
        let campus = try campus()
        func picked(_ code: String, _ p: ProfileDoc) -> [String] {
            var p = p
            p.setFirstHomeStop(code)
            XCTAssertNil(p.residence(in: campus))
            return p.homeStops
        }
        XCTAssertEqual(picked("KR-MRT", home(["HSSML-OPP", "BIZ2"], "SHEARES")), ["KR-MRT"])
        XCTAssertEqual(picked("KR-MRT", home(["PGP", "BIZ2"], NSNull())), ["KR-MRT", "BIZ2"])
        XCTAssertEqual(picked("BIZ2", home(["PGP", "BIZ2"], NSNull())), ["BIZ2"])
        XCTAssertEqual(picked("KR-MRT", ProfileDoc(["home": NSNull()])), ["KR-MRT"])
    }

    func testASaveLandedWhenOnlyTheServersChoiceOfResidenceDiffers() {
        let now = Date()
        XCTAssertTrue(home(["UTOWN"], "UTR").holds(home(["UTOWN"], NSNull()), now: now), "the server names the first that fits")
        XCTAssertFalse(home(["UTOWN"], NSNull()).holds(home(["UTOWN"], "TEMBUSU"), now: now), "no residence is kept")
        XCTAssertTrue(home(["UTOWN"], "TEMBUSU").holds(home(["UTOWN"], "TEMBUSU"), now: now))
        XCTAssertFalse(home(["UTOWN"], "UTR").holds(home(["UTOWN"], "TEMBUSU"), now: now), "another residence is kept")
        XCTAssertFalse(home(["COM3"], NSNull()).holds(home(["UTOWN"], NSNull()), now: now), "other stops")
        XCTAssertFalse(ProfileDoc(["home": NSNull()]).holds(home(["UTOWN"], "TEMBUSU"), now: now), "no home")
    }
}

@MainActor final class ResidenceInSetupTests: XCTestCase {
    private let app = AppModel.shared
    private let real = Locator.shared
    private let gps = FakeManager()
    private let token = UUID().uuidString

    override func setUp() async throws {
        Locator.shared = Locator(manager: gps)
        app.clearLocal()
        await CampusStore.shared.readKept()
        FakeServer.start(FakeServer.account.merging(FakeServer.newAccount(token)) { $1 })
    }

    override func tearDown() async throws {
        app.clearLocal()
        Locator.shared = real
        await FakeServer.signOut()
    }

    func testAPickMadeWhileTheNearestStopIsLookedForStays() async throws {
        let setup = start()
        let tembusu = try XCTUnwrap(setup.campus?.residences.first { $0.code == "TEMBUSU" })
        await whileLooking(gps, setup.pickNearest) {}
        let near = try XCTUnwrap(setup.homeStops.first)
        XCTAssertNotNil(setup.locating)
        XCTAssertNotEqual(near, "KR-MRT")
        await whileLooking(gps, setup.pickNearest) { setup.setFirstHomeStop("KR-MRT") }
        XCTAssertEqual(setup.homeStops, ["KR-MRT"])
        XCTAssertNil(setup.locating)
        await whileLooking(gps, setup.pickNearest) { setup.setResidence(tembusu) }
        XCTAssertEqual(setup.residence, tembusu)
        XCTAssertNil(setup.locating)
        await whileLooking(gps, setup.pickNearest) {}
        XCTAssertEqual(setup.homeStops, [near])
        _ = await setup.haveAccount()
        await FakeServer.quiet()
    }

    func testAFixTooRoughToTellStopsApartSavesNoHomeAndOffersTheSearch() async throws {
        gps.accuracy = .reducedAccuracy
        Locator.shared = Locator(manager: gps)
        let setup = start()
        setup.setFirstHomeStop("KR-MRT")
        for acc in [201.0, 5_000] {
            let asked = gps.asked
            let looking = Task { await setup.pickNearest() }
            await FakeServer.until("the location is asked for") { gps.asked == asked + 1 }
            gps.arrive(fix(acc: acc))
            await looking.value
            gps.held = nil
            XCTAssertEqual(setup.homeStops, ["KR-MRT"], "\(acc) m")
            XCTAssertEqual(setup.locating, "Your location is too rough to tell which stop is nearest.")
            XCTAssertTrue(setup.isStuck)
        }
        setup.setFirstHomeStop("UTOWN")
        XCTAssertFalse(setup.isStuck)
        _ = await setup.haveAccount()
        await FakeServer.quiet()
    }

    func testAPreciseFixIsAskedForWhenTheLastOneIsRough() async throws {
        let setup = start()
        gps.held = fix(acc: 900)
        let asked = gps.asked
        let looking = Task { await setup.pickNearest() }
        await FakeServer.until("the location is asked for") { gps.asked == asked + 1 }
        gps.arrive(fix())
        await looking.value
        XCTAssertFalse(setup.homeStops.isEmpty)
        XCTAssertFalse(setup.isStuck)
        _ = await setup.haveAccount()
        await FakeServer.quiet()
    }

    func testANearestStopFoundDuringAnImportIsNotSaidToBePicked() async {
        let line = FakeServer.applyImport
        let setup = start()
        _ = await setup.haveAccount()
        let before = setup.homeStops
        FakeServer.hold(line)
        setup.link = "https://nusmods.com/timetable/sem-1/share?CS2030S=LEC:1"
        let asked = gps.asked
        let looking = Task { await setup.pickNearest() }
        await FakeServer.until("the location is asked for") { gps.asked == asked + 1 }
        let importing = Task { await setup.importTimetable() }
        await FakeServer.until("importing") { FakeServer.waiting(line) == 1 }
        gps.arrive(fix())
        await looking.value
        XCTAssertEqual(setup.homeStops, before)
        XCTAssertNil(setup.locating)
        FakeServer.release(line)
        _ = await importing.value
    }

    private func start() -> OnboardingModel {
        WelcomeModel.shared.start()
        return app.starting!
    }

    private func staysPicked(_ code: String, not other: String) async throws {
        let setup = start()
        let picked = try XCTUnwrap(setup.campus?.residences.first { $0.code == code })
        XCTAssertEqual(setup.campus?.residences.first { $0.stops == picked.stops }?.code, other)
        for line in [save, FakeServer.profile] {
            FakeServer.reply(line, kept(home: ["stops": picked.stops, "residence": code], walk: picked.walkMin))
        }
        setup.setResidence(picked)
        XCTAssertEqual(setup.residence, picked, "before the server answers")
        await FakeServer.until("it is saved") { FakeServer.asked(with: token).contains(save) }
        XCTAssertEqual(try sentHome(for: token) as NSDictionary, ["stops": picked.stops, "residence": code])
        await FakeServer.quiet()
        XCTAssertEqual(setup.residence, picked, "once the server answered")
        let reads = FakeServer.asked(FakeServer.profile).count
        await setup.load()
        XCTAssertEqual(FakeServer.asked(FakeServer.profile).count, reads + 1)
        XCTAssertEqual(setup.residence, picked, "once the profile is read again")
    }

    func testTembusuCollegeDoesNotBecomeUTownResidence() async throws { try await staysPicked("TEMBUSU", not: "UTR") }

    func testShearesHallDoesNotBecomeKentRidgeHall() async throws { try await staysPicked("SHEARES", not: "KRH") }

    func testStopsChosenByHandSendNoResidenceAndTheServerNamesOne() async throws {
        let setup = start()
        let tembusu = try XCTUnwrap(setup.campus?.residences.first { $0.code == "TEMBUSU" })
        FakeServer.reply(save, kept(home: ["stops": ["UTOWN"], "residence": "UTR"]))
        setup.setResidence(tembusu)
        setup.setFirstHomeStop("UTOWN")
        XCTAssertNil(setup.residence, "before the server answers")
        await FakeServer.until("it is saved") { FakeServer.asked(with: token).contains(save) }
        let home = try sentHome(for: token)
        XCTAssertEqual(home["stops"] as? [String], ["UTOWN"])
        XCTAssertTrue(home["residence"] is NSNull, "\(home)")
        await FakeServer.until("the server's residence shows") { setup.residence?.code == "UTR" }
    }
}

@MainActor final class ResidenceInSettingsTests: XCTestCase {
    private let model = SettingsModel.shared
    private let real = Locator.shared

    @discardableResult private func signIn(home: [String: Any]) async throws -> Campus {
        var replies = FakeServer.account
        for line in [save, FakeServer.profile] { replies[line] = kept(home: home) }
        await FakeServer.signIn(replies)
        await model.refresh()
        model.dismissMessage()
        return try XCTUnwrap(model.campus)
    }

    override func tearDown() async throws {
        Locator.shared = real
        await FakeServer.signOut()
    }

    func testTheNearestStopReplacesTheHomeUnlessOneIsPickedMeanwhile() async throws {
        let campus = try await signIn(home: ["stops": ["KR-MRT", "BIZ2"], "residence": NSNull()])
        let gps = FakeManager()
        Locator.shared = Locator(manager: gps)
        FakeServer.hold(save)
        await whileLooking(gps, model.pickNearest) { model.setFirstHomeStop("COM3") }
        XCTAssertEqual(model.profile?.homeStops, ["COM3", "BIZ2"])
        XCTAssertNil(model.nearestStop.text)
        let tembusu = try XCTUnwrap(campus.residences.first { $0.code == "TEMBUSU" })
        await whileLooking(gps, model.pickNearest) { model.setResidence(tembusu) }
        XCTAssertEqual(model.residence, tembusu)
        await whileLooking(gps, model.pickNearest) {}
        let near = try XCTUnwrap(OnboardingModel.nearest(campus.stops, to: fix().coordinate))
        XCTAssertEqual(model.profile?.homeStops, [near.code])
        XCTAssertNotNil(model.nearestStop.text)
        FakeServer.release(save)
    }

    func testTheResidenceShownIsTheProfilesAndAPickStays() async throws {
        let campus = try await signIn(home: ["stops": ["HSSML-OPP", "BIZ2"], "residence": "SHEARES"])
        XCTAssertEqual(model.residence?.name, "Sheares Hall")
        let tembusu = try XCTUnwrap(campus.residences.first { $0.code == "TEMBUSU" })
        for line in [save, FakeServer.profile] {
            FakeServer.reply(line, kept(home: ["stops": ["UTOWN"], "residence": "TEMBUSU"], walk: 4))
        }
        model.setResidence(tembusu)
        XCTAssertEqual(model.residence, tembusu, "before the server answers")
        await FakeServer.until("it is saved") { FakeServer.asked(save).count == 1 }
        XCTAssertEqual(try sentHome() as NSDictionary, ["stops": ["UTOWN"], "residence": "TEMBUSU"])
        await FakeServer.quiet()
        XCTAssertEqual(model.residence, tembusu, "once the server answered")
        let reads = FakeServer.asked(FakeServer.profile).count
        await model.refresh()
        XCTAssertEqual(FakeServer.asked(FakeServer.profile).count, reads + 1)
        XCTAssertEqual(model.residence, tembusu, "once the profile is read again")
        XCTAssertEqual(model.profile?.homeWalkMin, 4)
    }

    func testAStopChosenByHandSendsNoResidence() async throws {
        try await signIn(home: ["stops": ["UTOWN"], "residence": "TEMBUSU"])
        XCTAssertEqual(model.residence?.name, "Tembusu College")
        FakeServer.hold(save)
        model.edit { $0.setHomeStops(["UTOWN"]) }
        XCTAssertNil(model.residence, "before the server answers")
        await FakeServer.until("it is sent") { FakeServer.asked(save).count == 1 }
        let home = try sentHome()
        XCTAssertEqual(home["stops"] as? [String], ["UTOWN"])
        XCTAssertTrue(home["residence"] is NSNull, "\(home)")
        FakeServer.release(save)
    }
}
