import Foundation
import Security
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

    @Test func theOpenQuestionsTokenIsPrivateAndNeverReadThroughALink() throws {
        defer { cleanUp() }
        #expect(TokenStore.write("a-token") && TokenStore.inQuestion == nil)
        TokenStore.inQuestion = "asked-about"
        let file = dir.appendingPathComponent("question-token")
        #expect(TokenStore.inQuestion == "asked-about" && TokenStore.read() == "a-token")
        let mode = try FileManager.default.attributesOfItem(atPath: file.path)[.posixPermissions] as? NSNumber
        #expect(mode?.intValue == 0o600)
        TokenStore.inQuestion = nil
        #expect(!FileManager.default.fileExists(atPath: file.path))
        try FileManager.default.createSymbolicLink(at: file, withDestinationURL: TokenStore.fileURL)
        #expect(TokenStore.inQuestion == nil)
        TokenStore.inQuestion = nil
        #expect(TokenStore.read() == "a-token")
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

    @Test(.enabled(if: Api.base == Servers.defaultBase, "only the site's own address had a token in the keychain"))
    func aKeychainTokenMovesToTheFileOnce() throws {
        defer { cleanUp() }
        let item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: AppData.keychainService,
            kSecAttrAccount as String: "device-token",
        ]
        var add = item
        add[kSecValueData as String] = Data("kept-in-keychain".utf8)
        #expect(SecItemAdd(add as CFDictionary, nil) == errSecSuccess)

        #expect(TokenStore.read() == "kept-in-keychain")
        let moved = try String(contentsOf: TokenStore.fileURL, encoding: .utf8)
        #expect(moved == "kept-in-keychain")
        #expect(SecItemCopyMatching(item as CFDictionary, nil) == errSecItemNotFound, "the keychain item is gone")
    }
}
