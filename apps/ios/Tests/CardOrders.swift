import Foundation

#if canImport(TerminusWatch)
    @testable import TerminusWatch
#else
    @testable import Terminus
#endif

@MainActor protocol OrderedCards: AnyObject {
    associatedtype Request: Hashable

    func begin() async throws
    func press(_ name: String) async throws
    func waiting(_ name: String) -> [Request]
    func answer(_ name: String, _ request: Request, _ how: String) throws
    var asksAgain: Bool { get }
    var landing: Duration { get }
    var seen: String { get }
}

enum CardOrders {
    private static let fixtures: URL = {
        var dir = URL(fileURLWithPath: #filePath)
        while dir.path != "/", !FileManager.default.fileExists(atPath: dir.appendingPathComponent("fixtures/card-orders.json").path) {
            dir.deleteLastPathComponent()
        }
        return dir.appendingPathComponent("fixtures")
    }()

    static func all() throws -> [[String]] {
        try JSONDecoder().decode([[String]].self, from: Data(contentsOf: fixtures.appendingPathComponent("card-orders.json")))
    }

    static func card(_ name: String, chosen: Bool, trip: String? = nil) throws -> String {
        let data = try Data(contentsOf: fixtures.appendingPathComponent("answers/class-bus.json"))
        var o = try JSONSerialization.jsonObject(with: data) as! [String: Any]
        var card = o["card"] as! [String: Any]
        var compare = card["compare"] as! [String: Any]
        var rows = compare["rows"] as! [[String: Any]]
        if chosen {
            for i in rows.indices { rows[i]["selected"] = i == 0 }
            compare["chosen"] = rows[0]["to"]
        }
        if let trip { compare["trip"] = trip }
        compare["rows"] = rows
        card["compare"] = compare
        card["staleAt"] = ISO8601DateFormatter().string(from: Date(timeIntervalSinceNow: 600))
        o["card"] = card
        o["asOf"] = ISO8601DateFormatter().string(from: Date())
        return String(decoding: try JSONSerialization.data(withJSONObject: o), as: UTF8.self)
            .replacingOccurrences(of: "GEA1000", with: "[\(name)]")
    }

    static func seen(_ a: NextAnswer?, _ choice: BusChoice?, isOpen: Bool) -> String {
        let label = a?.dest?.label ?? ""
        let shown = label.split(separator: "]").first?.split(separator: "[").last.map(String.init) ?? "nothing"
        let said =
            switch choice?.state {
            case nil: "saved"
            case .saving: "saving"
            case .checking: "checking"
            case .unsure: "unsure"
            case .failed(let why): why == nil ? "failed" : "refused"
            }
        return "\(shown), \(said), \(isOpen ? "open" : "shut")"
    }

    @MainActor static func wrong(on client: some OrderedCards, in orders: [[String]]) async throws -> [String] {
        var wrong: [String] = []
        for order in orders {
            if let line = try await run(order, on: client) {
                wrong.append("\(order.map { $0.prefix { $0 != ":" } }.joined(separator: ", ")) | \(line)")
            }
        }
        return wrong
    }

    @MainActor private static func until(_ done: () -> Bool) async -> Bool {
        for _ in 0..<500 {
            if done() { return true }
            try? await Task.sleep(for: .milliseconds(2))
        }
        return done()
    }

    @MainActor private static func run<Client: OrderedCards>(_ order: [String], on client: Client) async throws -> String? {
        try await client.begin()
        guard await until({ client.seen == "first, saved, open" }) else { return "starts as \(client.seen)" }
        var out: [String: Client.Request] = [:]
        var last = ""
        func next(_ name: String) async -> Bool {
            await until {
                out[name] = client.waiting(name).first { !out.values.contains($0) }
                return out[name] != nil
            }
        }
        for line in order {
            let parts = line.components(separatedBy: ": ")
            let event = parts[0].split(separator: " ").map(String.init)
            if event[1] == "asked" {
                do { try await client.press(event[0]) } catch { return "\(event[0]) cannot be pressed on \(client.seen)" }
                guard await next(event[0]) else { return "\(event[0]) was not sent" }
                continue
            }
            if event[0] == "again" {
                guard client.asksAgain else { continue }
                guard await next("again") else { return "did not ask again" }
            }
            guard let request = out.removeValue(forKey: event[0]) else { return "\(event[0]) is not on its way" }
            try client.answer(event[0], request, event[1])
            if event[1] == "lost" { guard await next("check") else { return "was not read back" } }
            try await Task.sleep(for: client.landing)
            let wanted = parts[1].replacingOccurrences(of: ", again", with: "")
            guard await until({ client.seen == wanted }) else { return "\(line) => \(client.seen)" }
            last = wanted
        }
        try await Task.sleep(for: client.landing * 2)
        guard client.seen == last else { return "ends as \(client.seen)" }
        let extra = client.waiting("again").count
        return extra == 0 ? nil : "\(extra) more asked for"
    }
}
