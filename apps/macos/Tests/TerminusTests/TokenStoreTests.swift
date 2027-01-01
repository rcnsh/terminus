import Foundation
import Testing

@testable import Terminus

@Suite(.serialized) struct TokenStoreTests {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("terminus-test-\(UUID().uuidString)")

    init() {
        TokenStore.folder = dir
        FakeServer.newToken()
    }

    private func cleanUp() {
        _ = TokenStore.write(nil)
        TokenStore.folder = nil
        try? FileManager.default.removeItem(at: dir)
    }

    @Test func theFileIsPrivateAndReplacedWhole() throws {
        defer { cleanUp() }
        #expect(TokenStore.read() == nil)
        #expect(!TokenStore.exists)

        #expect(TokenStore.write("first-token"))
        #expect(TokenStore.read() == "first-token")
        let file = try FileManager.default.attributesOfItem(atPath: TokenStore.fileURL.path)
        #expect((file[.posixPermissions] as? NSNumber)?.intValue == 0o600, "only this user can read it")
        let folder = try FileManager.default.attributesOfItem(atPath: dir.path)
        #expect((folder[.posixPermissions] as? NSNumber)?.intValue == 0o700)

        #expect(TokenStore.write("second-token"))
        #expect(TokenStore.read() == "second-token")
        let left = try FileManager.default.contentsOfDirectory(atPath: dir.path)
        #expect(left == ["device-token"], "no temporary files left behind")

        #expect(TokenStore.write(nil))
        #expect(TokenStore.read() == nil)
    }

    @Test func anUnreadableFileIsNotSignedOut() throws {
        defer {
            try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: TokenStore.fileURL.path)
            cleanUp()
        }
        #expect(TokenStore.write("kept-token"))
        try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: TokenStore.fileURL.path)
        #expect(TokenStore.read() == nil)
        #expect(TokenStore.exists)
        let missing = dir.appendingPathComponent("nothing-here")
        #expect(throws: (any Error).self) { try String(contentsOf: missing, encoding: .utf8) }
        do { _ = try String(contentsOf: missing, encoding: .utf8) } catch { #expect(TokenStore.isMissing(error)) }
    }

    @Test func theFolderCanChangeWhileAnotherThreadReadsIt() {
        defer { cleanUp() }
        let dir = dir
        DispatchQueue.concurrentPerform(iterations: 2) { reads in
            for i in 0..<200_000 {
                if reads == 1 {
                    _ = TokenStore.fileURL
                } else {
                    TokenStore.folder = i.isMultiple(of: 2) ? dir.appendingPathComponent("\(i)") : dir
                }
            }
        }
        #expect(TokenStore.fileURL.deletingLastPathComponent().path.hasPrefix(dir.path))
    }

    private func lock(_ file: URL, _ locked: Bool) throws {
        try FileManager.default.setAttributes([.immutable: locked], ofItemAtPath: file.path)
    }

    @Test(arguments: ["unreadable", "link", "dangling link", "folder"]) func whatIsInTheWayIsReplacedAndNothingElse(_ what: String) throws {
        defer { cleanUp() }
        let (fm, file) = (FileManager.default, TokenStore.fileURL)
        let other = dir.appendingPathComponent("somebody-elses")
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        try Data("precious".utf8).write(to: other)
        switch what {
        case "unreadable":
            try Data("old".utf8).write(to: file)
            try fm.setAttributes([.posixPermissions: 0o000], ofItemAtPath: file.path)
        case "folder": try fm.createDirectory(at: file, withIntermediateDirectories: true)
        default: try fm.createSymbolicLink(at: file, withDestinationURL: what == "link" ? other : dir.appendingPathComponent("nowhere"))
        }
        #expect(TokenStore.write("new-token") && TokenStore.read() == "new-token")
        let now = try fm.attributesOfItem(atPath: file.path)
        #expect(now[.type] as? FileAttributeType == .typeRegular && (now[.posixPermissions] as? NSNumber)?.intValue == 0o600)
        #expect(try String(contentsOf: other, encoding: .utf8) == "precious" && !TokenStore.inTheWay)
        #expect(try fm.contentsOfDirectory(atPath: dir.path).sorted() == ["device-token", "somebody-elses"])
    }

    @Test func theEndedTokensArePrivateAndNeverReadThroughALink() throws {
        defer { cleanUp() }
        #expect(TokenStore.write("a-token") && TokenStore.ended == [])
        for token in ["one", "two", "one"] { TokenStore.keepEnded(token) }
        let file = dir.appendingPathComponent("ended-tokens")
        #expect(TokenStore.ended == ["one", "two"] && TokenStore.read() == "a-token")
        let mode = try FileManager.default.attributesOfItem(atPath: file.path)[.posixPermissions] as? NSNumber
        #expect(mode?.intValue == 0o600)
        TokenStore.dropEnded("one")
        #expect(TokenStore.ended == ["two"])
        TokenStore.dropEnded("two")
        #expect(!FileManager.default.fileExists(atPath: file.path))
        try FileManager.default.createSymbolicLink(at: file, withDestinationURL: TokenStore.fileURL)
        #expect(TokenStore.ended == [])
        TokenStore.dropEnded("a-token")
        #expect(TokenStore.read() == "a-token")
    }

    @Test func aTokenBeingLeftIsNotReadUntilAnotherReplacesIt() throws {
        defer { cleanUp() }
        #expect(TokenStore.write("a-token") && TokenStore.keepEnded("a-token") && TokenStore.read() == "a-token")
        #expect(TokenStore.keepEnded("a-token", reason: .leaving) && TokenStore.read() == nil && TokenStore.exists)
        #expect(TokenStore.keepEnded("a-token") && TokenStore.kept == [.init(token: "a-token", reason: .leaving)])
        #expect(TokenStore.write("b-token") && TokenStore.read() == "b-token")
        TokenStore.dropEnded("a-token")
        #expect(TokenStore.kept == [] && TokenStore.read() == "b-token")
    }

    @Test func anEndedTokenThatCannotBeSavedIsNotSaidToBeKept() throws {
        defer {
            try? lock(dir, false)
            cleanUp()
        }
        #expect(TokenStore.keepEnded("one"))
        try lock(dir, true)
        #expect(!TokenStore.keepEnded("two", reason: .leaving) && TokenStore.ended == ["one"])
        #expect(TokenStore.keepEnded("one"), "kept already")
    }

    @Test func aLockedFileIsLeftAloneAndSaidToBeInTheWay() throws {
        let file = TokenStore.fileURL
        defer {
            try? lock(file, false)
            cleanUp()
        }
        #expect(TokenStore.write("locked-token") && !TokenStore.inTheWay)
        try lock(file, true)
        #expect(!TokenStore.write("new-token") && TokenStore.inTheWay && TokenStore.read() == "locked-token")
        try lock(file, false)
        #expect(TokenStore.write("new-token") && TokenStore.read() == "new-token")
    }

    @Test func theTokenA312MacSavedIsStillSignedIn() throws {
        defer { cleanUp() }
        #expect(!TokenStore.exists, "signed out or never opened: nothing to read")
        let fm = FileManager.default
        try fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let saved = dir.appendingPathComponent("device-token").path
        #expect(fm.createFile(atPath: saved, contents: Data("saved-by-3.12".utf8), attributes: [.posixPermissions: 0o600]))
        #expect(TokenStore.exists && TokenStore.read() == "saved-by-3.12")
        #expect(TokenStore.write(nil) && !TokenStore.exists && !fm.fileExists(atPath: saved))
    }
}
