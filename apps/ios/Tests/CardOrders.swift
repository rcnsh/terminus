import Foundation

#if canImport(TerminusWatch)
    @testable import TerminusWatch
#else
    @testable import Terminus
#endif

@MainActor protocol OrderedCards: AnyObject {
    associatedtype Request: Hashable

    func begin() async throws
    func press(_ name: String) async throws -> Task<Void, Never>?
    func waiting(_ name: String) -> [Request]
    func answer(_ name: String, _ request: Request, _ how: String) throws
    var asksAgain: Bool { get }
    var hasLanded: Bool { get async }
    var card: NextAnswer? { get }
    var choice: BusChoice? { get }
    var isOpen: Bool { get }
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

    static func card(_ name: String, _ how: String, trip: String? = nil) throws -> String {
        let data = try Data(contentsOf: fixtures.appendingPathComponent("answers/class-bus.json"))
        var o = try JSONSerialization.jsonObject(with: data) as! [String: Any]
        var card = o["card"] as! [String: Any]
        var compare = card["compare"] as! [String: Any]
        var rows = compare["rows"] as! [[String: Any]]
        if let row = tapped[how] {
            for i in rows.indices { rows[i]["selected"] = i == row }
            compare["chosen"] = rows[row]["to"]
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

    static let tapped = ["chosen": 0, "second": 2]

    struct Read: Equatable {
        let shown: String
        let said: String
        let isOpen: Bool
        let row: Int?

        @MainActor init(_ client: some OrderedCards) {
            let label = client.card?.dest?.label ?? ""
            shown = label.split(separator: "]").first?.split(separator: "[").last.map(String.init) ?? "nothing"
            said =
                switch client.choice?.state {
                case nil: "saved"
                case .saving: "saving"
                case .checking: "checking"
                case .unsure: "unsure"
                case .failed(let why): why == nil ? "failed" : "refused"
                }
            isOpen = client.isOpen
            row = client.card?.card?.compare?.rows.firstIndex(where: \.selected)
        }

        var line: String { "\(shown), \(said), \(isOpen ? "open" : "shut")" }
    }

    struct Rider {
        private var asked = ["first": 0]
        private var tapped: Int?
        private var last: Read
        private(set) var faults: [String] = []

        init(_ first: Read) { last = first }

        mutating func sent(_ name: String) {
            asked[name] = asked.count
            if let row = ["save": 0, "second": 2][name] { tapped = row }
        }

        mutating func reads(_ now: Read, after event: String) {
            func fault(_ what: String) { faults.append("\(what) after \(event)") }
            if ["failed", "refused"].contains(now.said), now.row == tapped { fault("NOT CHANGED OVER ITS OWN BUS") }
            if ["saving", "checking", "unsure"].contains(last.said), now.said == "saved", now.row != tapped {
                fault("CHANGED OVER ANOTHER BUS")
            }
            let isSave = ["save", "second", "button"].contains(now.shown)
            let wasSave = ["save", "second", "button"].contains(last.shown)
            if now.shown != last.shown, !isSave || wasSave, (asked[now.shown] ?? 0) < (asked[last.shown] ?? 0) { fault("OLDER CARD") }
            last = now
        }

        mutating func ends(_ now: Read) {
            if now.shown != "fresh" { faults.append("NO FRESH CARD") }
            if !now.isOpen { faults.append("LOCKED UNDER A FRESH CARD") }
            if !["saved", "failed", "refused"].contains(now.said) { faults.append("UNCONFIRMED UNDER A FRESH CARD") }
        }
    }

    @MainActor static func wrong(on client: some OrderedCards, in orders: [[String]]) async throws -> [String] {
        var wrong: [String] = []
        for order in orders {
            let name = order.map { $0.prefix { $0 != ":" } }.joined(separator: ", ")
            let patience = Duration.seconds(wrong.isEmpty ? 30 : 1)
            wrong += try await run(order, on: client, patience: patience).map { "\(name) | \($0)" }
        }
        return wrong
    }

    @MainActor static func until(within limit: Duration = .seconds(30), _ done: () async -> Bool) async -> Bool {
        let end = ContinuousClock.now + limit
        var turns = 0
        while await !done() {
            guard turns < 100 || ContinuousClock.now < end else { return false }
            turns += 1
            try? await Task.sleep(for: .milliseconds(1))
        }
        return true
    }

    @MainActor private static func run<Client: OrderedCards>(
        _ order: [String], on client: Client, patience: Duration
    ) async throws -> [String] {
        try await client.begin()
        guard await until(within: patience, { Read(client).line == "first, saved, open" }) else {
            return ["starts as \(Read(client).line)"]
        }
        var loads: [String: Task<Void, Never>] = [:]
        var out: [String: Client.Request] = [:]
        var rider = Rider(Read(client))
        var (off, last): (String?, String) = (nil, "")
        func next(_ name: String) async -> Bool {
            let isOnItsWay = await until(within: off == nil ? patience : .zero) {
                out[name] = client.waiting(name).first { !out.values.contains($0) }
                return out[name] != nil
            }
            if isOnItsWay { rider.sent(name) }
            return isOnItsWay
        }
        func lands(_ name: String) async throws {
            _ = await until(within: .seconds(1)) { await client.hasLanded }
            if let load = loads.removeValue(forKey: name) { return await load.value }
            try await Task.sleep(for: .milliseconds(5))
        }
        for line in order {
            let parts = line.components(separatedBy: ": ")
            let event = parts[0].split(separator: " ").map(String.init)
            if event[1] == "asked" {
                do { loads[event[0]] = try await client.press(event[0]) } catch {
                    off = off ?? "\(event[0]) cannot be pressed on \(Read(client).line)"
                }
                if await !next(event[0]) { off = off ?? "\(event[0]) was not sent" }
                continue
            }
            if event[0] == "again" {
                guard client.asksAgain else { continue }
                if await !next("again") { off = off ?? "did not ask again" }
            }
            guard let request = out.removeValue(forKey: event[0]) else {
                off = off ?? "\(event[0]) is not on its way"
                continue
            }
            try client.answer(event[0], request, event[1])
            let was = last
            last = parts[1].replacingOccurrences(of: ", again", with: "")
            if last == was || off != nil { try await lands(event[0]) }
            if off == nil, await !until(within: patience, { Read(client).line == last }) { off = "\(line) => \(Read(client).line)" }
            rider.reads(Read(client), after: parts[0])
            let isCheckSent = last.contains("checking") && (event[1] == "lost" || ["save", "second"].contains(event[0]))
            if isCheckSent, await !next(order.contains("second asked") && event[0] == "second" ? "recheck" : "check") {
                off = off ?? "was not read back"
            }
        }
        try await lands("")
        if off == nil, Read(client).line != last, client.asksAgain { off = "ends as \(Read(client).line)" }
        let left = client.waiting("again")
        if !left.isEmpty { off = off ?? "\(left.count) more asked for" }
        for request in left { try client.answer("again", request, "fails") }
        if !left.isEmpty { try await lands("") }
        _ = try await client.press("fresh")
        let now = order.lastIndex { $0.contains(" chosen:") || $0.contains(" second:") }.map {
            order[$0].contains(" chosen:") ? "chosen" : "second"
        }
        if await next("fresh"), let request = out["fresh"] {
            try client.answer("fresh", request, now ?? "old")
            _ = await until(within: patience) { Read(client).shown == "fresh" && Read(client).isOpen }
            rider.reads(Read(client), after: "fresh")
        }
        rider.ends(Read(client))
        return (off.map { [$0] } ?? []) + rider.faults
    }
}
