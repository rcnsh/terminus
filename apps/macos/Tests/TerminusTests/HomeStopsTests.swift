import CoreLocation
import Foundation
import Testing

@testable import Terminus

private struct HomeStopFixture: Decodable {
    struct Query: Decodable {
        let q: String
        let expect: [[String]]
    }
    let names: [String: [String]]
    let queries: [Query]
}

private func shared<T: Decodable>(_ type: T.Type, _ name: String) throws -> T {
    let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../fixtures/\(name)")
    return try JSONDecoder().decode(type, from: Data(contentsOf: url))
}

@Test func theMacFindsHomeStopsAsEveryClientDoes() throws {
    let want = try shared(HomeStopFixture.self, "home-stops.json")
    let groups = try shared(Campus.self, "setup/campus-en.json").homeStops
    let names = groups.joined().map { ($0.code, [$0.name, $0.short].compactMap { $0 }) }
    #expect(Dictionary(uniqueKeysWithValues: names) == want.names)
    for x in want.queries { #expect(HomeStop.find(x.q, in: groups).map { $0.map(\.code) } == x.expect, "\(x.q)") }
}
