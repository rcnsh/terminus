import Foundation

struct HomeStop: Hashable {
    let code: String
    let name: String
    let short: String?
    let aliases: [String]
    let spellings: [String]

    fileprivate static let far = "Opposite "

    fileprivate static func inFull(_ name: String) -> String { name.hasPrefix("Opp ") ? far + name.dropFirst(4) : name }

    fileprivate var isFar: Bool { name.hasPrefix(Self.far) }
    fileprivate var order: String { (isFar ? String(name.dropFirst(Self.far.count)) : name).lowercased() }

    var spoken: String { [name, short].compactMap { $0 }.joined(separator: ", ") }

    static func find(_ query: String, in groups: [[HomeStop]]) -> [[HomeStop]] {
        let q = SearchRank.plain(query).split(separator: " ").joined(separator: " ")
        guard !q.isEmpty else { return groups }
        let found = SearchRank.rank(groups.flatMap { $0 }, q, max: .max) {
            SearchRank.Key(kind: "stop", code: $0.code, label: $0.name, aliases: $0.aliases, codes: $0.spellings)
        }
        var shown: Set<String> = []
        return found.compactMap { stop in
            guard !shown.contains(stop.code), let group = groups.first(where: { $0.contains(stop) }) else { return nil }
            shown.formUnion(group.map(\.code))
            return [stop] + group.filter { $0 != stop }
        }
    }
}

extension Campus {
    var homeStops: [[HomeStop]] {
        let named = Dictionary(stops.map { ($0.code, $0) }, uniquingKeysWith: { a, _ in a })
        let aliases = Dictionary(
            destinations.filter { $0.kind == "stop" }.map { d -> (String, [String]?) in (d.code, d.aliases) },
            uniquingKeysWith: { a, _ in a })
        let rows = stops.map { s in
            let name = HomeStop.inFull(s.fullName)
            let spellings = [name, s.fullName, s.name, HomeStop.inFull(s.name)]
            return HomeStop(
                code: s.code, name: name, short: s.name == name ? nil : s.name, aliases: spellings + ((aliases[s.code] ?? nil) ?? []),
                spellings: spellings)
        }
        .sorted { a, b in a.isFar != b.isFar ? b.isFar : a.order < b.order }
        var taken: Set<String> = []
        let groups = rows.compactMap { row -> [HomeStop]? in
            guard taken.insert(row.code).inserted else { return nil }
            let across = named[row.code]?.opposite.flatMap { named[$0]?.opposite == row.code ? $0 : nil }
            guard let other = rows.first(where: { $0.code == across }), taken.insert(other.code).inserted else { return [row] }
            return [row, other]
        }
        return groups.sorted { $0[0].order < $1[0].order }
    }

    func homeStop(_ code: String?) -> HomeStop? { code.flatMap { c in homeStops.joined().first { $0.code == c } } }
}
