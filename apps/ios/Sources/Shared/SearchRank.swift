import Foundation

enum SearchRank {
    struct Key {
        let kind: String
        let code: String
        let label: String
        let aliases: [String]
    }
    static let kinds = ["timetable", "place", "class", "service", "stop", "landmark", "building", "room"]

    static func rank<T>(_ all: [T], _ query: String, max: Int = 8, key: (T) -> Key) -> [T] {
        let trimmed = query.trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "\u{FEFF}")))
        let q = trimmed.lowercased()
        guard !q.isEmpty else { return [] }
        let norm = { (s: String) in s.lowercased().replacingOccurrences(of: #"[\s\-_]+"#, with: "", options: .regularExpression) }
        let nq = norm(q)
        func kindRank(_ k: String) -> Int { kinds.firstIndex(of: k) ?? kinds.count }
        func words(_ s: String) -> [Substring] { s.split(whereSeparator: { $0.isWhitespace || "()·,/&-".contains($0) }) }
        func same(_ a: String, _ b: String) -> Bool { a.utf16.elementsEqual(b.utf16) }
        func starts(_ a: some StringProtocol, _ p: String) -> Bool { a.utf16.starts(with: p.utf16) }
        func contains(_ a: String, _ p: String) -> Bool { a.range(of: p, options: .literal) != nil }
        func score(_ k: Key) -> Int {
            let names = [k.code.lowercased(), k.label.lowercased()] + k.aliases.map { $0.lowercased() }
            let code: String? = nq.isEmpty ? nil : norm(k.code)
            if names.contains(where: { same($0, q) }) || code.map({ same($0, nq) }) == true { return 0 }
            if names.contains(where: { starts($0, q) }) || code.map({ starts($0, nq) }) == true { return 1 }
            if names.contains(where: { words($0).contains { starts($0, q) } }) { return 2 }
            if names.contains(where: { contains($0, q) }) { return 3 }
            return -1
        }
        return all.enumerated()
            .map { (i: $0.offset, t: $0.element, k: key($0.element)) }
            .filter { $0.k.kind != "room" || trimmed.utf16.count >= 2 }
            .map { (i: $0.i, t: $0.t, k: $0.k, s: score($0.k)) }
            .filter { $0.s >= 0 }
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
