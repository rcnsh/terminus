import SwiftUI
import UIKit

enum TileFit {
    static let tickRoom: CGFloat = 22
    static let tileSides: CGFloat = 13
    static let gap: CGFloat = 8
    static let signGap: CGFloat = 10
    private static let signTaken: CGFloat = 32

    static func lines(_ text: String, room: CGFloat, font: UIFont) -> Int? {
        let length = text.utf16.count
        let words = CFStringTokenizerCreate(
            nil, text as CFString, CFRange(location: 0, length: length), kCFStringTokenizerUnitLineBreak, nil)
        let setter = CTTypesetterCreateWithAttributedString(NSAttributedString(string: text, attributes: [.font: font]))
        var at = 0
        var lines = 0
        while at < length {
            at += max(1, CTTypesetterSuggestLineBreak(setter, at, Double(room)))
            lines += 1
            guard at < length else { break }
            CFStringTokenizerGoToTokenAtIndex(words, at)
            guard CFStringTokenizerGetCurrentTokenRange(words).location == at else { return nil }
        }
        return lines
    }

    static func allFit(_ texts: [String], lines most: Int, room: CGFloat, font: UIFont) -> Bool {
        texts.allSatisfy { (lines($0, room: room, font: font) ?? .max) <= most }
    }

    static func unbroken(_ text: String) -> String {
        text.replacingOccurrences(of: " ", with: "\u{a0}")
            .replacingOccurrences(of: #"(?<=[\u4E00-\u9FFF])(?=[\u4E00-\u9FFF])"#, with: "\u{2060}", options: .regularExpression)
    }

    static func walk(to r: Campus.Residence, in campus: Campus, spoken: Bool = false) -> String {
        let walk = L("%@ min walk", "\(r.walkMin)")
        return [r.stops.first.map(campus.stopName), spoken ? walk : unbroken(walk)].compactMap { $0 }.joined(separator: " · ")
    }

    static func residenceColumns(_ campus: Campus, room: CGFloat, size: DynamicTypeSize, bold: Bool = false) -> Int {
        guard room > 0 else { return 2 }
        let half = (room - gap) / 2 - tileSides * 2 - tickRoom
        let names = campus.residences.map(\.name) + [more(campus), L("Off campus, or I'll pick a stop")]
        let fits =
            allFit(names, lines: 3, room: half, font: font(.subheadline, .semibold, size, bold))
            && allFit(campus.residences.map { walk(to: $0, in: campus) }, lines: 2, room: half, font: font(.footnote, .regular, size, bold))
        return fits ? 2 : 1
    }

    static func signColumns(_ names: [String], room: CGFloat, size: DynamicTypeSize, bold: Bool = false) -> Int {
        guard room > 0 else { return 2 }
        let icon = UIFont.preferredFont(forTextStyle: .footnote, compatibleWith: traits(size)).pointSize * 1.3
        let half = (room - signGap) / 2 - signTaken - icon
        return allFit(names, lines: 2, room: half, font: font(.subheadline, .bold, size, bold)) ? 2 : 1
    }

    static func more(_ campus: Campus) -> String { L("All %@ halls and colleges", "\(campus.residences.count)") }

    private static func traits(_ size: DynamicTypeSize) -> UITraitCollection {
        UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(size))
    }

    private static func font(_ style: UIFont.TextStyle, _ weight: UIFont.Weight, _ size: DynamicTypeSize, _ bold: Bool) -> UIFont {
        let points = UIFont.preferredFont(forTextStyle: style, compatibleWith: traits(size)).pointSize
        return UIFont.systemFont(ofSize: points, weight: bold ? .heavy : weight)
    }
}
