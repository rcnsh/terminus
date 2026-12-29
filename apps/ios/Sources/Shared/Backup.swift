import Foundation

enum Backup {
    static var leftOut: [URL] {
        let library = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask)[0]
        return [
            library.appendingPathComponent("Preferences"), library.appendingPathComponent("Application Support"),
            Shared.folder, Shared.folder.appendingPathComponent("Library"),
        ]
    }

    static func leaveOut(_ folders: [URL] = leftOut) {
        for var folder in folders {
            try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try? folder.setResourceValues(values)
        }
    }
}
