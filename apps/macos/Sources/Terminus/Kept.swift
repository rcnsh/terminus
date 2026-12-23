import Foundation

enum Kept {
    enum Kind: String, CaseIterable {
        case next, day

        var file: URL { Kept.dir.appendingPathComponent("\(rawValue).json") }
    }

    struct Entry<Body: Decodable>: Decodable {
        let skew: TimeInterval
        let at: Date
        let lang: String
        let body: Body
    }

    private static var dir: URL { TokenStore.fileURL.deletingLastPathComponent() }

    static func save(_ kind: Kind, _ body: Data?, for token: String, skew: TimeInterval = ServerClock.skew, now: Date = ServerClock.now) {
        guard let body, TokenStore.read() == token else { return }
        var entry = Data(
            #"{"skew":\#(skew),"at":\#(now.timeIntervalSinceReferenceDate),"lang":"\#(Lang.header)","body":"#.utf8)
        entry.append(body)
        entry.append(Data("}".utf8))
        guard TokenStore.writePrivately(entry, to: kind.file) else { return }
        var file = kind.file
        var here = URLResourceValues()
        here.isExcludedFromBackup = true
        try? file.setResourceValues(here)
    }

    static func read<Body: Decodable>(_ kind: Kind, as _: Body.Type) -> Entry<Body>? {
        guard let data = try? Data(contentsOf: kind.file), let entry = try? JSONDecoder().decode(Entry<Body>.self, from: data),
            entry.lang == Lang.header
        else { return nil }
        return entry
    }

    static func rawBody(_ kind: Kind) -> Data? {
        guard let data = try? Data(contentsOf: kind.file),
            let entry = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let body = entry["body"]
        else { return nil }
        return try? JSONSerialization.data(withJSONObject: body)
    }

    static func clear() {
        let names = Kind.allCases.map { $0.file.lastPathComponent }
        for name in (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
        where names.contains(where: { name == $0 || name.hasPrefix(".\($0)-") }) {
            try? FileManager.default.removeItem(at: dir.appendingPathComponent(name))
        }
    }
}
