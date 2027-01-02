import Foundation

enum SearchRank {
    struct Key {
        let kind: String
        let code: String
        let label: String
        let aliases: [String]
        var codes: [String] = []
    }
    static let kinds = ["timetable", "place", "class", "service", "stop", "landmark", "building", "room"]

    private static let places: Set = ["landmark", "building", "room"]
    private static let shortList = 3

    static func headed<T>(_ ranked: [T], kind: (T) -> String) -> [(heading: String, rows: [T])] {
        let found = ranked.map(kind).filter(places.contains)
        let shared = found.count <= shortList && Set(found).count > 1
        var out: [(heading: String, rows: [T])] = []
        for item in ranked {
            let heading = shared && places.contains(kind(item)) ? "places" : kind(item)
            if let i = out.firstIndex(where: { $0.heading == heading }) { out[i].rows.append(item) } else { out.append((heading, [item])) }
        }
        return out
    }

    private static let marks = [
        (#"[\u2018-\u201B\u02BC\u2032\u00B4`]"#, "'"), (#"[\u201C-\u201F\u2033]"#, "\""), (#"[\u2010-\u2015\u2212]+"#, "-"),
        (#"[\u3002\uFF61]"#, "."), (#"[\s\u000B\uFEFF]"#, " "), (#"(?<=[^ ])\.(?= |$)"#, ""),
    ]

    static func plain(_ s: String) -> String {
        if s.utf8.allSatisfy({ (0x20...0x7E).contains($0) && $0 != 0x2E && $0 != 0x60 }) { return s }
        let narrow = String(
            String.UnicodeScalarView(
                s.unicodeScalars.map { (0xFF01...0xFF5E).contains($0.value) ? Unicode.Scalar($0.value - 0xFEE0) ?? $0 : $0 }))
        return marks.reduce(narrow) { $0.replacingOccurrences(of: $1.0, with: $1.1, options: .regularExpression) }
    }

    static func rank<T>(_ all: [T], _ query: String, max: Int = 8, key: (T) -> Key) -> [T] {
        let trimmed = plain(query).trimmingCharacters(in: .whitespaces)
        let q = trimmed.lowercased()
        guard !q.isEmpty else { return [] }
        let fold = { (s: String) in plain(s).lowercased() }
        let norm = { (s: String) in fold(s).replacingOccurrences(of: #"[\s\-_]+"#, with: "", options: .regularExpression) }
        let nq = norm(q)
        func kindRank(_ k: String) -> Int { kinds.firstIndex(of: k) ?? kinds.count }
        func words(_ s: String) -> [Substring] { s.split(whereSeparator: { $0.isWhitespace || "()·,/&-".contains($0) }) }
        func same(_ a: String, _ b: String) -> Bool { a.utf16.elementsEqual(b.utf16) }
        func starts(_ a: some StringProtocol, _ p: String) -> Bool { a.utf16.starts(with: p.utf16) }
        func contains(_ a: String, _ p: String) -> Bool { a.range(of: p, options: .literal) != nil }
        func bareWords(_ s: String) -> [String] {
            words(fold(s)).map { $0.filter { !"'\"._".contains($0) } }.filter { !$0.isEmpty }
        }
        func score(_ k: Key) -> Int {
            let names = ([k.code, k.label] + k.aliases).map(fold)
            let codes = nq.isEmpty ? [] : ([k.code] + k.codes).map(norm)
            if names.contains(where: { same($0, q) }) || codes.contains(where: { same($0, nq) }) { return 0 }
            if names.contains(where: { starts($0, q) }) || codes.contains(where: { starts($0, nq) }) { return 1 }
            if names.contains(where: { words($0).contains { starts($0, q) } }) { return 2 }
            if names.contains(where: { contains($0, q) }) { return 3 }
            return -1
        }
        let bare = bareWords(q).joined(separator: " ")
        func scoreBare(_ k: Key) -> Int {
            guard !bare.isEmpty else { return -1 }
            let found = ([k.code, k.label] + k.aliases + k.codes).compactMap { name -> Int? in
                let words = bareWords(name)
                return words.indices.first { starts(words[$0...].joined(separator: " "), bare) }
            }
            return found.contains(0) ? 4 : found.isEmpty ? -1 : 5
        }
        let shown = all.enumerated()
            .map { (i: $0.offset, t: $0.element, k: key($0.element)) }
            .filter { $0.k.kind != "room" || trimmed.utf16.count >= 2 }
        func scored(_ by: (Key) -> Int) -> [(i: Int, t: T, k: Key, s: Int)] {
            shown.map { (i: $0.i, t: $0.t, k: $0.k, s: by($0.k)) }.filter { $0.s >= 0 }
        }
        let found = scored(score)
        return (found.isEmpty ? scored(scoreBare) : found)
            .sorted { a, b in
                if a.s != b.s { return a.s < b.s }
                let ka = kindRank(a.k.kind)
                let kb = kindRank(b.k.kind)
                if ka != kb { return ka < kb }
                let la = a.k.label.utf16.count
                let lb = b.k.label.utf16.count
                if la != lb { return la < lb }
                return a.i < b.i
            }
            .prefix(max)
            .map(\.t)
    }
}

extension [Destination] {
    func otherCodes(of code: String) -> [String] { first { $0.code == code && !$0.codes.isEmpty }?.codes ?? [] }
}

extension [Place] {
    func named(_ label: String) -> Place? { first { $0.label.caseInsensitiveCompare(label) == .orderedSame } }
}
