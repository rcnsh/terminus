import Foundation
import Testing

@testable import Terminus

private let tram = "\u{1f68b}"
private func x(_ n: Int) -> String { String(repeating: "x", count: n) }

struct KeptNamesTests {
    private func lesson(_ venue: String, label: String = "Lab", in list: String = "manual") -> ProfileDoc {
        ProfileDoc([list: [["day": 1, "arriveByMin": 600, "to": "COM3", "label": label, "venue": venue]]])
    }

    private func place(_ label: String) -> ProfileDoc { ProfileDoc(["places": [["key": "a", "label": label, "to": "COM3"]]]) }

    private static let cuts: [(String, String)] = [
        (x(36) + tram + "Y", x(36) + tram + "Y"),
        (x(37) + tram + "Y", x(37) + tram + "Y"),
        (x(38) + tram + "Y", x(38) + tram),
        (x(39) + tram + "Y", x(39)),
        (x(40) + tram + "Y", x(40)),
        (x(41) + tram + "Y", x(40)),
        (x(36) + "\u{1f468}\u{200d}\u{1f469}", x(36) + "\u{1f468}\u{200d}"),
        (x(38) + "\u{1f1f8}\u{1f1ec}", x(38) + "\u{1f1f8}"),
        (x(39) + "  Y", x(39)),
        ("  " + x(41), x(38)),
        (x(39) + "\u{fffd}Y", x(39) + "\u{fffd}"),
    ]

    @Test(arguments: cuts)
    func aVenueIsCutAt40WithoutHalfACharacter(_ sent: String, _ kept: String) {
        for list in ["manual", "trips"] { #expect(lesson(kept, in: list).holds(lesson(sent, in: list))) }
        #expect(!lesson(String(kept.dropLast())).holds(lesson(sent)))
        #expect(!lesson("Z" + kept).holds(lesson(sent)))
    }

    @Test func onlyAVenueIsCut() {
        #expect(!lesson("LT1", label: x(40)).holds(lesson("LT1", label: x(41))))
        #expect(!place(x(40)).holds(place(x(41))))
        #expect(place(x(39) + tram).holds(place(x(39) + tram)))
    }

    private static let halves: [([UInt16], String)] = [
        ([0x41, 0xD83D, 0x42], "AB"),
        ([0xDE8B, 0x41], "A"),
        ([0x41, 0xD83D], "A"),
        ([0x41, 0x20, 0xD83D, 0x20, 0x42], "A B"),
        ([0x41, 0xDE8B, 0xD83D, 0x42], "AB"),
        ([0x41, 0xD83D, 0xD83D, 0xDE8B], "A" + tram),
        ([0xD83D], ""),
    ]

    @Test(arguments: halves)
    func aLoneHalfIsDropped(_ units: [UInt16], _ kept: String) {
        #expect(ProfileDoc.asKept(units) == kept)
    }

    private static let gaps: [ClosedRange<UInt32>] = [
        0...0x20, 0x7F...0x7F, 0xA0...0xA0, 0x1680...0x1680, 0x2000...0x200A, 0x2028...0x2029, 0x202F...0x202F, 0x205F...0x205F,
        0x3000...0x3000, 0xFEFF...0xFEFF,
    ]

    @Test func everyKindOfGapIsOneSpaceAndNothingElseIs() {
        let wrong = (UInt32(0)...0xFFFF).compactMap(Unicode.Scalar.init).filter { c in
            let isGap = Self.gaps.contains { $0.contains(c.value) }
            return ProfileDoc.asKept("\(c)A\(c)\(c)B\(c)".utf16) != (isGap ? "A B" : "\(c)A\(c)\(c)B\(c)")
        }
        #expect(wrong.map { String($0.value, radix: 16) } == [])
    }

    private static let lines: [(String, String)] = [
        ("A\r\nB", "A B"), (" A\t\u{3000}B ", "A B"), ("A\u{feff}B", "A B"), ("A\u{7}B", "A B"), ("A \u{301}B", "A \u{301}B"),
        ("A\u{85}B", "A\u{85}B"),
    ]

    @Test(arguments: lines)
    func aNameIsComparedOnOneLine(_ sent: String, _ kept: String) {
        #expect(place(kept).holds(place(sent)))
        #expect(lesson(kept, label: kept).holds(lesson(sent, label: sent)))
    }

    @Test func differentNamesStayDifferent() {
        #expect(!place("A B").holds(place("A\u{85}B")))
        #expect(!place("A B").holds(place("A \u{301}B")))
        #expect(!place("AB").holds(place("A B")))
        #expect(!place("Cafe\u{301}").holds(place("Caf\u{e9}")))
    }
}
