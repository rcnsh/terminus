import Foundation

struct ImportClass: Decodable, Hashable, Sendable {
    let name: String
    let when: String?
    let `where`: String?
    let note: String?

    var placed: String { [when, `where`].compactMap { $0 }.joined(separator: " · ") }
}

struct ImportGroup: Decodable, Hashable, Sendable {
    let kind: String
    let count: Int
    let title: String
    let text: String?
    let classes: [ImportClass]

    var isLeftOut: Bool { ["missing", "notFound", "dropped", "online", "outsideNetwork"].contains(kind) }

    var said: String { [title, text].compactMap { $0 }.map(sentence).joined(separator: Lang.zh ? "" : " ") }
}

struct ImportPreview: Decodable, Hashable, Sendable {
    let review: String
    let needsConfirmation: Bool
    let title: String
    let action: String
    let groups: [ImportGroup]

    var adds: Int { groups.first { $0.kind == "added" }?.count ?? 0 }

    static func held(in reply: [String: Any]?) -> ImportPreview? {
        guard let preview = reply?["preview"] as? [String: Any], let data = try? JSONSerialization.data(withJSONObject: preview) else {
            return nil
        }
        return try? JSONDecoder().decode(ImportPreview.self, from: data)
    }
}

struct AppliedImport: @unchecked Sendable {
    let profile: [String: Any]
    let term: String?
    let needsReimport: Bool
    let tag: String?

    init(_ data: Data, tag: String?) throws {
        let reply = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        guard let reply, let profile = reply["profile"] as? [String: Any] else {
            throw DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: "no profile"))
        }
        self.profile = profile
        term = reply["term"] as? String
        needsReimport = reply["needsReimport"] as? Bool ?? false
        self.tag = tag
    }
}
