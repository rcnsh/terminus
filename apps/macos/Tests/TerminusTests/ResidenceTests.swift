import Foundation
import Testing

@testable import Terminus

private let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../..").standardized

@MainActor private func serversList() throws -> Campus {
    try JSONDecoder().decode(Campus.self, from: Data(contentsOf: root.appendingPathComponent("fixtures/setup/campus-en.json")))
}

private actor Account {
    private var profile: [String: Any] = ["walkPace": "normal", "homeWalkMin": 5]
    private var version = 1

    init(home stops: [String]? = nil) {
        if let stops { profile["home"] = ["stops": stops] }
    }

    func read() throws -> (Data, String?) { (try JSONSerialization.data(withJSONObject: profile), "\"\(version)\"") }

    func save(_ body: Data, _ tag: String?) throws -> (Data, String?) {
        guard tag == "\"\(version)\"" else { throw ApiError(status: 412, message: "changed") }
        profile = try JSONSerialization.jsonObject(with: body) as? [String: Any] ?? [:]
        version += 1
        return (body, "\"\(version)\"")
    }

    func anotherDevicePicks(_ stops: [String]) {
        profile["home"] = ["stops": stops]
        version += 1
    }
}

@MainActor private func settings(_ campus: Campus, home stops: [String]? = nil, on account: Account? = nil) -> SetupModel {
    var profile: [String: Any] = ["walkPace": "normal", "homeWalkMin": 5]
    if let stops { profile["home"] = ["stops": stops] }
    let account = account ?? Account(home: stops)
    return SetupModel(
        profile: profile, campus: campus, version: "\"1\"",
        server: { .init(read: { try await account.read() }, save: { try await account.save($0, $1) }) })
}

@MainActor @Test func theResidencePickedIsTheOneShownThoughAnotherSharesItsStops() async throws {
    let campus = try serversList()
    #expect(Set(campus.residences.map(\.stops)).count < campus.residences.count, "some residences share their stops")
    let setup = settings(campus)
    for r in campus.residences {
        setup.setResidence(r)
        #expect(setup.residence?.name == r.name)
        await setup.flush()
        #expect(setup.residence?.name == r.name)
        #expect(setup.homeStops == r.stops && setup.homeWalkMin == r.walkMin)
    }
}

@MainActor @Test func savedStopsAloneShowTheFirstResidenceWithThem() throws {
    let campus = try serversList()
    let tembusu = try #require(campus.residences.first { $0.code == "TEMBUSU" })
    #expect(settings(campus, home: tembusu.stops).residence?.code == "UTR")
    #expect(settings(campus, home: ["KR-MRT"]).residence == nil)
    #expect(settings(campus).residence == nil)
}

@MainActor @Test func aResidencePickedOnAnotherDeviceIsShownNotTheOnePickedHereBefore() async throws {
    let campus = try serversList()
    let tembusu = try #require(campus.residences.first { $0.code == "TEMBUSU" })
    let pgp = try #require(campus.residences.first { $0.code == "PGP" })
    let utownResidence = try #require(campus.residences.first { $0.code == "UTR" })
    #expect(tembusu.stops == utownResidence.stops)
    let account = Account()
    let setup = settings(campus, on: account)
    setup.setResidence(tembusu)
    await setup.flush()
    #expect(setup.residence?.code == "TEMBUSU")

    await account.anotherDevicePicks(pgp.stops)
    setup.setPace("fast")
    await setup.flush()
    #expect(setup.residence?.code == "PGP")

    await account.anotherDevicePicks(utownResidence.stops)
    setup.setPace("slow")
    await setup.flush()
    #expect(setup.homeStops == utownResidence.stops)
    #expect(setup.residence?.code == "UTR", "Tembusu was picked here before the stops changed, so the saved stops alone decide")
}

@MainActor @Test func aStopChosenByHandForgetsTheResidencePickedBefore() async throws {
    let campus = try serversList()
    let tembusu = try #require(campus.residences.first { $0.code == "TEMBUSU" })
    let setup = settings(campus)
    setup.setResidence(tembusu)
    await setup.flush()
    setup.setFirstHomeStop("KR-MRT")
    await setup.flush()
    #expect(setup.residence == nil)
    setup.setFirstHomeStop("UTOWN")
    await setup.flush()
    #expect(setup.homeStops == tembusu.stops)
    #expect(setup.residence?.code == "UTR")
}

@MainActor @Test func theSameStopChosenByHandForgetsTheResidencePicked() async throws {
    let campus = try serversList()
    let tembusu = try #require(campus.residences.first { $0.code == "TEMBUSU" })
    let setup = settings(campus)
    setup.setResidence(tembusu)
    await setup.flush()
    #expect(setup.residence?.code == "TEMBUSU")
    setup.setFirstHomeStop("UTOWN")
    #expect(setup.homeStops == tembusu.stops)
    #expect(setup.residence?.code == "UTR")
    await setup.flush()
    #expect(setup.residence?.code == "UTR")
}
