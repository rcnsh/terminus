import Foundation

struct NearHome: Decodable, Equatable, Sendable {
    let label: String
    let text: String
    let why: String

    var spoken: String { text.replacingOccurrences(of: " · ", with: Lang.zh ? "，" : ", ") + (Lang.zh ? "。" : ". ") + why }
}

struct NearbyReply: Decodable, Sendable {
    let stops: [NearbyStop]
    let home: NearHome?
    let isPlaced: Bool

    private struct Kind: Decodable { let kind: String }
    private enum CodingKeys: String, CodingKey { case stops, origin }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        stops = try c.decode([NearbyStop].self, forKey: .stops)
        let kind = (try? c.decode(Kind.self, forKey: .origin))?.kind
        isPlaced = kind != nil
        home = kind == "home" ? try? c.decode(NearHome.self, forKey: .origin) : nil
    }
}
