import Foundation
import Testing

@testable import Terminus

@MainActor @Test func aSnapshotMakesTheFolderItGoesIn() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("terminus-shots-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: root) }
    let dir = root.appendingPathComponent("build/shots")
    Snapshots.renderShowcase(to: dir.path)
    #expect(try FileManager.default.contentsOfDirectory(atPath: dir.path).sorted() == ["showcase-dark.png", "showcase-light.png"])
}
