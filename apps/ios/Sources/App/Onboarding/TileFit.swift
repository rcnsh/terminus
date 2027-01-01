import SwiftUI
import UIKit

enum TileFit {
    static let tickRoom: CGFloat = 22
    static let tileSides: CGFloat = 13
    static let gap: CGFloat = 8
    static let signGap: CGFloat = 10
    private static let signTaken: CGFloat = 32

    static func lines(_ text: String, room: CGFloat, width: (String) -> CGFloat) -> Int? {
        var lines = 0
        var line = ""
        for word in text.split(separator: " ").map(String.init) {
            guard width(word) <= room else { return nil }
            let longer = line.isEmpty ? word : "\(line) \(word)"
            if lines == 0 || width(longer) > room {
                lines += 1
                line = word
            } else {
                line = longer
            }
        }
        return lines
    }

    static func allFit(_ texts: [String], lines most: Int, room: CGFloat, width: (String) -> CGFloat) -> Bool {
        texts.allSatisfy { (lines($0, room: room, width: width) ?? .max) <= most }
    }

    static func walk(_ minutes: Int) -> String { L("%@ min walk", "\(minutes)").replacingOccurrences(of: " ", with: "\u{a0}") }

    static func walk(to r: Campus.Residence, in campus: Campus) -> String {
        [r.stops.first.map(campus.stopName), walk(r.walkMin)].compactMap { $0 }.joined(separator: " · ")
    }

    static func residenceColumns(_ campus: Campus, room: CGFloat, size: DynamicTypeSize, bold: Bool = false) -> Int {
        guard room > 0 else { return 2 }
        let half = (room - gap) / 2 - tileSides * 2 - tickRoom
        let names = campus.residences.map(\.name) + [more(campus), L("Off campus, or I'll pick a stop")]
        let fits =
            allFit(names, lines: 3, room: half, width: pen(.subheadline, .semibold, size, bold))
            && allFit(campus.residences.map { walk(to: $0, in: campus) }, lines: 2, room: half, width: pen(.footnote, .regular, size, bold))
        return fits ? 2 : 1
    }

    static func signColumns(_ names: [String], room: CGFloat, size: DynamicTypeSize, bold: Bool = false) -> Int {
        guard room > 0 else { return 2 }
        let icon = UIFont.preferredFont(forTextStyle: .footnote, compatibleWith: traits(size)).pointSize * 1.3
        let half = (room - signGap) / 2 - signTaken - icon
        return allFit(names, lines: 2, room: half, width: pen(.subheadline, .bold, size, bold)) ? 2 : 1
    }

    static func more(_ campus: Campus) -> String { L("All %@ halls and colleges", "\(campus.residences.count)") }

    private static func traits(_ size: DynamicTypeSize) -> UITraitCollection {
        UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(size))
    }

    private static func pen(_ style: UIFont.TextStyle, _ weight: UIFont.Weight, _ size: DynamicTypeSize, _ bold: Bool) -> (String) ->
        CGFloat
    {
        let points = UIFont.preferredFont(forTextStyle: style, compatibleWith: traits(size)).pointSize
        let font = UIFont.systemFont(ofSize: points, weight: bold ? .heavy : weight)
        return { ceil(($0 as NSString).size(withAttributes: [.font: font]).width) }
    }
}
