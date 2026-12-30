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

struct ImportResult: @unchecked Sendable {
    let profile: [String: Any]
    let classes: Int
    let dropped: Int
    let outsideNetwork: Int
    let missing: [String]
    let term: String
    let needsReimport: Bool

    init(_ o: [String: Any]) {
        var doc = o["profile"] as? [String: Any] ?? [:]
        if doc["unresolved"] == nil { doc["unresolved"] = o["unresolved"] }
        profile = doc
        classes = (doc["trips"] as? [Any])?.count ?? 0
        outsideNetwork = o["outsideNetwork"] as? Int ?? 0
        dropped = o["dropped"] as? Int ?? 0
        missing = o["missing"] as? [String] ?? []
        term = o["term"] as? String ?? ""
        needsReimport = o["needsReimport"] as? Bool ?? false
    }

    var summary: String {
        if classes == 0 { return L("Timetable saved") }
        return classes == 1 ? L("Imported 1 class for %@.", term) : L("Imported %@ classes for %@.", "\(classes)", term)
    }

    var notices: [String] {
        var lines: [String] = []
        if !missing.isEmpty { lines.append(L("NUSMods has no classes this semester for %@.", missing.joined(separator: ", "))) }
        if dropped > 0 { lines.append(L("Some classes did not fit in your timetable.")) }
        if outsideNetwork > 0 { lines.append(L("Outside the shuttle network: %@.", "\(outsideNetwork)")) }
        return lines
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
