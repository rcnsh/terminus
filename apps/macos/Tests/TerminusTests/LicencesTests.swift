import Foundation
import Testing

@testable import Terminus

private let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../..").standardized

@Test func theBuildScriptShipsEveryLicenceWithItsText() throws {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("licences-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    for dir in ["shared", "mac"] {
        let from = root.appendingPathComponent("licences/\(dir)")
        for name in try FileManager.default.contentsOfDirectory(atPath: from.path) {
            try FileManager.default.copyItem(at: from.appendingPathComponent(name), to: folder.appendingPathComponent(name))
        }
    }
    let licences = Licence.all(in: folder)
    #expect(Set(["Sparkle", "MapLibre Native"]).isSubset(of: Set(licences.map(\.name))))
    for entry in licences { #expect(!entry.paragraphs(in: folder).isEmpty, "\(entry.name)") }
    let build = try String(contentsOf: root.appendingPathComponent("apps/macos/build.sh"), encoding: .utf8)
    #expect(build.contains("cp ../../licences/shared/* ../../licences/mac/* \"$APP/Contents/Resources/licences/\""))
}
