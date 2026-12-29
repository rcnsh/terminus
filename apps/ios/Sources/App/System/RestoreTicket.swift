import Foundation

@MainActor enum RestoreTicket {
    static let file = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("Restore").appendingPathComponent("ticket.json")

    static let toDisk: (Data, URL) throws -> Void = {
        try $0.write(to: $1, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
    static var write = toDisk

    private static var asking: String?
    private static var revision = 0
    private(set) static var replacingFor: String?

    private static var kept: [String: String] {
        get { (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode([String: String].self, from: $0) } ?? [:] }
        set {
            guard !newValue.isEmpty, let data = try? JSONEncoder().encode(newValue) else {
                try? FileManager.default.removeItem(at: file)
                return
            }
            try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            do { try write(data, file) } catch { try? FileManager.default.removeItem(at: file) }
        }
    }

    static func read() -> String? { kept[TokenStore.account(for: Api.base)] }

    static func keep(_ ticket: String, for token: String) {
        revision += 1
        kept[TokenStore.account(for: Api.base)] = ticket
        guard read() == ticket else { return Owner.ticket.forget() }
        Owner.ticket.set(token)
        replacingFor = nil
    }

    #if DEBUG
        static func leave(_ ticket: String) { kept[TokenStore.account(for: Api.base)] = ticket }
    #endif

    static func forget() {
        revision += 1
        replacingFor = nil
        kept[TokenStore.account(for: Api.base)] = nil
        Owner.ticket.forget()
    }

    static var isMine: Bool { read() != nil && Owner.ticket.isNamed && Owner.ticket.isHere }

    static func checkAccount(_ token: String) async throws -> Me {
        let before = revision
        let me = try await Api(token: token).me()
        if me.hasRestoreTicket == false, before == revision, asking != token, TokenStore.read() == token {
            forget()
            replacingFor = token
            ask(for: token)
        }
        return me
    }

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
