import Foundation

struct ApiError: LocalizedError {
    let status: Int
    let message: String
    var missingPlaces: [String] = []
    var preview: ImportPreview? = nil
    #if os(macOS)
        var retryAfter: TimeInterval? = nil
    #endif
    var errorDescription: String? { message }
    var updateRequired: Bool { status == 426 }
}

func retryAfterS(_ header: String?, now: Date = Date()) -> TimeInterval? {
    guard let h = header?.trimmingCharacters(in: .whitespaces), !h.isEmpty else { return nil }
    if let s = Double(h) { return s > 0 ? s : nil }
    return ServerClock.parseHTTPDate(h).map { $0.timeIntervalSince(now) }.flatMap { $0 > 0 ? $0 : nil }
}

func sentence(_ text: String) -> String {
    guard let first = text.first else { return text }
    let s = first.uppercased() + text.dropFirst()
    if ".!?。！？".contains(s.last!) { return s }
    return s.unicodeScalars.contains { (0x4E00...0x9FFF).contains($0.value) } ? s + "。" : s + "."
}
