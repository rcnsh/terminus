import CryptoKit
import Foundation

struct Owner {
    static let files = Owner(key: "kept.for")
    static let account = Owner(key: "account.for")
    static let ticket = Owner(key: "ticket.for")
    static let untried = Owner(key: "untried.for")

    let key: String

    private var marked: String? { Shared.defaults.string(forKey: key) }

    var isNamed: Bool { marked != nil }

    var isHere: Bool {
        guard let marked else { return true }
        return TokenStore.read().map(Self.name) == marked
    }

    func names(_ token: String) -> Bool { marked == Self.name(token) }

    func set(_ token: String) { Shared.defaults.set(Self.name(token), forKey: key) }

    func forget() { Shared.defaults.removeObject(forKey: key) }

    private static func name(_ token: String) -> String {
        SHA256.hash(data: Data(token.utf8)).map { String(format: "%02x", $0) }.joined()
    }
}

enum Kept {
    static var isMine: Bool { Owner.files.isHere }

    static func claim() {
        guard let token = TokenStore.read() else { return }
        if !isMine { forget() }
        Owner.files.set(token)
    }

    static func forget() {
        Shared.lastAnswer = nil
        Shared.lastDay = nil
        WidgetStore.forget()
    }
}
