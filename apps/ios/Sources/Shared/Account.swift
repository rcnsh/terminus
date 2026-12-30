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

struct Unplaced: Hashable, Sendable {
    let module: String
    let venue: String
    let day: Int
    let arriveByMin: Int
    let endMin: Int?
    let offCampus: Bool
}

struct ImportResult: @unchecked Sendable {
    let profile: [String: Any]
    let classes: Int
    let unplaced: [Unplaced]
    let missing: [String]
    let term: String
    let needsReimport: Bool

    init(_ o: [String: Any]) {
        profile = o["profile"] as? [String: Any] ?? [:]
        classes = (profile["trips"] as? [Any])?.count ?? 0
        unplaced = (o["unresolved"] as? [[String: Any]] ?? []).map {
            Unplaced(
                module: $0["module"] as? String ?? "", venue: $0["venue"] as? String ?? "", day: $0["day"] as? Int ?? 1,
                arriveByMin: $0["arriveByMin"] as? Int ?? 0, endMin: $0["endMin"] as? Int, offCampus: $0["offCampus"] as? Bool ?? false)
        }
        missing = o["missing"] as? [String] ?? []
        term = o["term"] as? String ?? ""
        needsReimport = o["needsReimport"] as? Bool ?? false
    }

    var summary: String {
        classes == 1 ? L("Imported 1 class for %@.", term) : L("Imported %@ classes for %@.", "\(classes)", term)
    }

    var missingText: String? {
        missing.isEmpty ? nil : L("NUSMods has no classes this semester for %@.", missing.joined(separator: ", "))
    }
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
