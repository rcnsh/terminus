import Foundation

extension ProfileWire {
    static let api = ProfileWire(
        fetch: { try await Api(token: $0).profileData() },
        save: { try await Api(token: $0).saveProfileData($1, ifMatch: $2) })
}

extension SaveTiming {
    static let app = SaveTiming(
        began: {
            Timings.begin(.profileSave)
            Timings.begin(.profileShown)
        },
        shown: { Timings.reached(.profileShown) },
        saved: { Timings.answered(.profileSave) },
        dropped: { Timings.drop(.profileSave, .profileShown) })
}

extension ProfileDoc.Refusals {
    var said: String {
        contains(.classChanged)
            ? L("A class was changed on another device. Check it and try again.")
            : L("That's the most favourites you can have. Remove one to add another.")
    }
}

extension Api {
    func previewImport(_ share: String) async throws -> ImportPreview {
        let asked = try JSONSerialization.data(withJSONObject: ["share": share])
        return try JSONDecoder().decode(
            ImportPreview.self, from: await send("POST", "/api/me/import/preview", query: Self.h12, json: asked))
    }

    func applyImport(_ share: String, review: String) async throws -> AppliedImport {
        let asked = try JSONSerialization.data(withJSONObject: ["share": share, "review": review])
        let (data, tag) = try await tagged("POST", "/api/me/import/apply", query: Self.h12, json: asked)
        return try AppliedImport(data, tag: tag)
    }

    @MainActor
    func changeProfile(_ change: @escaping (inout [String: Any]) -> Void) async throws -> [String: Any] {
        let mine = ProfileWire(fetch: { _ in try await profileData() }, save: { try await saveProfileData($1, ifMatch: $2) })
        return try await mine.change(for: token ?? "") { change(&$0.json) }.json
    }
}
