import Foundation

struct Licence: Decodable, Hashable {
    let name: String
    let licence: String
    let file: String
    let url: String

    #if os(macOS)
        static let folder = Bundle.main.resourceURL?.appendingPathComponent("licences")
    #else
        static let folder = Bundle.main.resourceURL?.appendingPathComponent("shared")
    #endif

    static func all(in folder: URL? = folder) -> [Licence] {
        ["licences-app.json", "licences.json"].flatMap { list -> [Licence] in
            guard let data = folder.flatMap({ try? Data(contentsOf: $0.appendingPathComponent(list)) }) else { return [] }
            return (try? JSONDecoder().decode([Licence].self, from: data)) ?? []
        }
    }

    func paragraphs(in folder: URL? = folder) -> [String] {
        guard let folder, let text = try? String(contentsOf: folder.appendingPathComponent(file), encoding: .utf8) else { return [] }
        return text.components(separatedBy: "\n\n")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
    }
}
