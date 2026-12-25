import Foundation
import Testing

@testable import Terminus

private let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../..").standardized

@MainActor private func serversList() throws -> Campus {
    try JSONDecoder().decode(Campus.self, from: Data(contentsOf: root.appendingPathComponent("fixtures/setup/campus-en.json")))
}

@MainActor private func settings(_ campus: Campus, home stops: [String]? = nil) -> SetupModel {
    var profile: [String: Any] = ["walkPace": "normal", "homeWalkMin": 5]
    if let stops { profile["home"] = ["stops": stops] }
    return SetupModel(
        profile: profile, campus: campus, version: "\"1\"",
        server: { .init(read: { (Data("{}".utf8), "\"1\"") }, save: { body, _ in (body, "\"2\"") }) })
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
