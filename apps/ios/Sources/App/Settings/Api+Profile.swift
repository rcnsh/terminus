import Foundation

extension Api {
    static func mayHaveSaved(_ failure: any Error) -> Bool {
        if let e = failure as? ApiError { return e.status >= 500 }
        guard let e = failure as? URLError else { return false }
        return [.networkConnectionLost, .timedOut, .cannotParseResponse].contains(e.code)
    }

    func changeProfile(_ change: @Sendable (inout [String: Any]) -> Void) async throws -> [String: Any] {
        var reads = 0
        while true {
            let (data, tag) = try await profileData()
            reads += 1
            guard var wanted = ProfileDoc(data: data) else { throw URLError(.cannotParseResponse) }
            change(&wanted.json)
            do {
                guard let saved = ProfileDoc(data: try await saveProfileData(wanted.data, ifMatch: tag).0) else {
                    throw URLError(.cannotParseResponse)
                }
                return saved.json
            } catch let e as ApiError where e.status == 412 && reads < 3 {
                continue
            } catch let e where Self.mayHaveSaved(e) {
                guard let now = try? await profileData(), let kept = ProfileDoc(data: now.0), kept.holds(wanted) else { throw e }
                return kept.json
            }
        }
    }
}
