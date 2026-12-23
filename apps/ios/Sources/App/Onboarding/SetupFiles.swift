import Foundation

enum SetupFiles {
    private static func data(_ name: String) -> Data? {
        Bundle.main.url(forResource: name, withExtension: nil, subdirectory: "setup").flatMap { try? Data(contentsOf: $0) }
    }

    static var profile: ProfileDoc? { data("profile.json").flatMap(ProfileDoc.init(data:)) }

    @Sendable static func campus(zh: Bool) -> (data: Data, etag: String?)? {
        let name = "campus-\(zh ? "zh" : "en")"
        guard let json = data("\(name).json") else { return nil }
        return (json, data("\(name).etag").map { String(decoding: $0, as: UTF8.self) })
    }
}
