import Foundation
import Security
import Testing

@testable import Terminus

@Suite(.serialized) struct TokenStoreTests {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("terminus-test-\(UUID().uuidString)")

    init() {
        TokenStore.folder = dir
        TokenStore.service = "sh.rcn.terminus.test-\(UUID().uuidString)"
        FakeServer.newToken()
    }

    private func cleanUp() {
        _ = TokenStore.write(nil)
        TokenStore.folder = nil
        TokenStore.service = "sh.rcn.terminus"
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

    @Test func aKeychainTokenMovesToTheFileOnce() throws {
        defer { cleanUp() }
        let item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: TokenStore.service,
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
