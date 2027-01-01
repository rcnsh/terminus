import SwiftUI
import XCTest

@testable import Terminus

final class HomeStopsTests: XCTestCase {
    private struct Fixture: Decodable {
        struct Query: Decodable {
            let q: String
            let expect: [[String]]
            let why: String
        }
        let names: [String: [String]]
        let queries: [Query]
    }

    private func fixture() throws -> Fixture {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../fixtures/home-stops.json")
        return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
    }

    private func campus() throws -> Campus { try JSONDecoder().decode(Campus.self, from: XCTUnwrap(SetupFiles.campus(zh: false)).data) }

    func testEachStopsNamesAndWhatEachSearchFinds() throws {
        let want = try fixture()
        let groups = try campus().homeStops
        let names = groups.joined().map { ($0.code, [$0.name, $0.short].compactMap { $0 }) }
        XCTAssertEqual(Dictionary(uniqueKeysWithValues: names), want.names)
        for x in want.queries { XCTAssertEqual(HomeStop.find(x.q, in: groups).map { $0.map(\.code) }, x.expect, "\(x.q): \(x.why)") }
    }

    func testEveryStopIsFoundFirstByItsOwnNamesAndCodeWithTheStopAcrossItsRoad() throws {
        let campus = try campus()
        let groups = campus.homeStops
        XCTAssertEqual(groups.joined().map(\.code).sorted(), campus.stops.map(\.code).sorted())
        for s in campus.stops {
            let shown = try XCTUnwrap(campus.homeStop(s.code))
            let spaced = " \(s.fullName.replacingOccurrences(of: " ", with: "  ")) "
            for q in [s.name, s.fullName, s.code, shown.name, s.name.uppercased(), spaced] {
                XCTAssertEqual(HomeStop.find(q, in: groups).first?.map(\.code), [s.code] + [s.opposite].compactMap { $0 }, q)
            }
            XCTAssertEqual(s.name.hasPrefix("Opp "), shown.name.hasPrefix("Opposite "), s.code)
        }
    }

    func testANameFitsWhileNoWordBreaksAndItTakesNoMoreLinesThanItMay() {
        let width = { (s: String) in CGFloat(s.count) }
        let lines = { (room: CGFloat) in TileFit.lines("Prince George's Park (PGP)", room: room, width: width) }
        XCTAssertEqual([lines(26), lines(15), lines(10), lines(7)], [1, 2, 3, nil])
        XCTAssertTrue(TileFit.allFit(["Eusoff Hall", "Kent Ridge Hall"], lines: 2, room: 10, width: width))
        XCTAssertFalse(TileFit.allFit(["Eusoff Hall", "College of Alice & Peter Tan"], lines: 2, room: 10, width: width))
    }

    func testResidencesShareARowOnlyWhereEveryNameAndWalkFits() throws {
        let campus = try campus()
        XCTAssertEqual(TileFit.residenceColumns(campus, room: 370, size: .large), 2)
        XCTAssertEqual(TileFit.residenceColumns(campus, room: 370, size: .accessibility5), 1)
        XCTAssertEqual(TileFit.residenceColumns(campus, room: 1200, size: .accessibility5), 2, "the width decides, not the text size")
        XCTAssertEqual(TileFit.signColumns(["PGP", "Raffles Hall"], room: 370, size: .large), 2)
        XCTAssertEqual(TileFit.signColumns(["PGP", "Raffles Hall"], room: 335, size: .accessibility5), 1)
    }
}
