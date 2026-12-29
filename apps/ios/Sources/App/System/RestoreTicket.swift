import Foundation

@MainActor enum RestoreTicket {
    static let file = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("Restore").appendingPathComponent("ticket.json")

    private static var asking: String?

    private static var kept: [String: String] {
        get { (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode([String: String].self, from: $0) } ?? [:] }
        set {
            guard !newValue.isEmpty, let data = try? JSONEncoder().encode(newValue) else {
                try? FileManager.default.removeItem(at: file)
                return
            }
            try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }
    }

    static func read() -> String? { kept[TokenStore.account(for: Api.base)] }

    static func keep(_ ticket: String, for token: String) {
        kept[TokenStore.account(for: Api.base)] = ticket
        Owner.ticket.set(token)
    }

    #if DEBUG
        static func leave(_ ticket: String) { kept[TokenStore.account(for: Api.base)] = ticket }
    #endif

    static func forget() {
        kept[TokenStore.account(for: Api.base)] = nil
        Owner.ticket.forget()
    }

    private static var isMine: Bool { read() != nil && Owner.ticket.isNamed && Owner.ticket.isHere }

    static func ask(for token: String) {
        guard !isMine, asking != token else { return }
        asking = token
        Task {
            defer { if asking == token { asking = nil } }
            guard let ticket = try? await Api(token: token).restoreTicket(), TokenStore.read() == token else { return }
            keep(ticket, for: token)
        }
    }

    static func takenUp(by token: String) {
        guard !isMine else { return }
        forget()
        ask(for: token)
    }
}
