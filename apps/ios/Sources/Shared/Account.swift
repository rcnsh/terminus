import Foundation

struct Me: Decodable, Sendable {
    let devices: Int?
    let hasRestoreTicket: Bool?
    let onboarding: String?
    var needsReimport: Bool?
    var term: String?
}

struct PairMaker: Decodable, Sendable {
    let name: String
    let paired: Bool
}

struct Device: Decodable, Identifiable, Hashable, Sendable {
    let id: String
    let name: String?
    let platform: String?
    let watch: Bool?
    var phone: String? = nil
    var installing: Bool? = nil
    let lastSeen: Double?
    let current: Bool?
}

enum Target: Hashable, Sendable {
    case plan
    case place(key: String)
    case code(String, label: String)
}

struct SearchOptions: Equatable, Sendable {
    var origin: Target?
    var arriveBy: Date?
}
