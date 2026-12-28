import CryptoKit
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
        let owner: String
        let refreshFailed: Bool?
        let body: Body
    }

    private static var dir: URL { TokenStore.fileURL.deletingLastPathComponent() }

    static func save(_ kind: Kind, _ body: Data?, for token: String, skew: TimeInterval = ServerClock.skew, now: Date = ServerClock.now) {
        guard let body, TokenStore.read() == token else { return }
        var entry = Data(
            #"{"skew":\#(skew),"at":\#(now.timeIntervalSinceReferenceDate),"lang":"\#(Lang.header)","owner":"\#(owner(token))","body":"#
                .utf8)
        entry.append(body)
        entry.append(Data("}".utf8))
        write(entry, to: kind)
    }

    static func couldNotCheck(_ plan: NextAnswer, for token: String) {
        guard TokenStore.read() == token, let kept = read(.next, as: NextAnswer.self, for: token), kept.refreshFailed != true,
            kept.body.saidAt == plan.saidAt, let data = try? Data(contentsOf: Kind.next.file), data.first == UInt8(ascii: "{")
        else { return }
        write(Data(#"{"refreshFailed":true,"#.utf8) + data.dropFirst(), to: .next)
    }

    private static func write(_ entry: Data, to kind: Kind) {
        guard TokenStore.writePrivately(entry, to: kind.file) else { return }
        var file = kind.file
        var here = URLResourceValues()
        here.isExcludedFromBackup = true
        try? file.setResourceValues(here)
    }

    static func read<Body: Decodable>(_ kind: Kind, as _: Body.Type, for token: String) -> Entry<Body>? {
        guard let data = try? Data(contentsOf: kind.file), let entry = try? JSONDecoder().decode(Entry<Body>.self, from: data),
            entry.lang == Lang.header, entry.owner == owner(token)
        else { return nil }
        return entry
    }

    static func isAnotherAccounts(than token: String) -> Bool {
        struct Owner: Decodable { let owner: String? }
        return Kind.allCases.contains { kind in
            (try? Data(contentsOf: kind.file)).flatMap { try? JSONDecoder().decode(Owner.self, from: $0).owner }.map { $0 != owner(token) }
                ?? false
        }
    }

    private static func owner(_ token: String) -> String {
        SHA256.hash(data: Data(token.utf8)).map { String(format: "%02x", $0) }.joined()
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
