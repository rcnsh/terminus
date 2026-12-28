import Foundation

@testable import Terminus

extension DayPlan {
    var note: String? {
        ((raw ?? Kept.rawBody(.day)).flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any])?["note"] as? String
    }
}
