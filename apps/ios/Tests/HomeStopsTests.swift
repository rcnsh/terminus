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

    func testThePickerMarksTheChosenStopAndCanRemoveIt() throws {
        let picker = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../Sources/App/Settings/HomeStopPicker.swift")
        let source = try String(contentsOf: picker, encoding: .utf8)
        for line in [
            "if chosen != nil, query.isEmpty {", #"Button(L("Remove home stop"), role: .destructive) { pick("") }"#,
            #"if stop.code == chosen { Image(systemName: "checkmark")"#,
            ".accessibilityAddTraits(stop.code == chosen ? .isSelected : [])",
        ] { XCTAssertTrue(source.contains(line), line) }
    }

    private let mono = UIFont.monospacedSystemFont(ofSize: 10, weight: .regular)

    private func lines(_ text: String, letters: Int) -> Int? {
        TileFit.lines(text, room: ("0" as NSString).size(withAttributes: [.font: mono]).width * CGFloat(letters) + 0.5, font: mono)
    }

    func testANameFitsWhileNoWordBreaksAndItTakesNoMoreLinesThanItMay() {
        let name = "Prince George's Park (PGP)"
        XCTAssertEqual([26, 15, 10, 7].map { lines(name, letters: $0) }, [1, 2, 3, nil])
        XCTAssertTrue(TileFit.allFit(["Eusoff Hall", "Kent Ridge Hall"], lines: 2, room: 65, font: mono))
        XCTAssertFalse(TileFit.allFit(["Eusoff Hall", "College of Alice & Peter Tan"], lines: 2, room: 65, font: mono))
    }

    func testChineseWrapsBetweenItsCharactersButNotInsideAWordOrANumber() throws {
        for lang in ["zh", "en"] {
            let was = Lang.pref
            defer { Lang.pref = was }
            Lang.pref = lang
            XCTAssertEqual(lines("校外，或我自己选车站", letters: 40), 1)
            XCTAssertEqual(lines("校外，或我自己选车站", letters: 12), 2)
            XCTAssertEqual(lines("全部 15 个宿舍和学院", letters: 12), 2)
            XCTAssertEqual(lines("住在 Eusoff 宿舍", letters: 7), 3)
            XCTAssertNil(lines("住在 Eusoff 宿舍", letters: 5))
            XCTAssertNil(lines("宿舍 1234567", letters: 5))
            XCTAssertEqual(lines("PGP Foyer · " + TileFit.unbroken("步行 3 分钟"), letters: 15), 2)
            XCTAssertNil(lines(TileFit.unbroken("步行 3 分钟"), letters: 8), "the walk is never split")
        }
    }

    func testResidencesShareARowInChineseWhereTheyDoInEnglish() throws {
        let was = Lang.pref
        defer { Lang.pref = was }
        for lang in ["en", "zh"] {
            Lang.pref = lang
            let campus = try JSONDecoder().decode(Campus.self, from: XCTUnwrap(SetupFiles.campus(zh: lang == "zh")).data)
            for room in [335, 353, 362, 370, 400] {
                XCTAssertEqual(TileFit.residenceColumns(campus, room: CGFloat(room), size: .large), 2, "\(lang) \(room)")
            }
            XCTAssertEqual(TileFit.residenceColumns(campus, room: 370, size: .accessibility5), 1, lang)
        }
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
