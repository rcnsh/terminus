import Foundation

#if canImport(TerminusWatch)
    @testable import TerminusWatch
#else
    @testable import Terminus
#endif

@MainActor protocol OrderedCards: AnyObject {
    associatedtype Request: Hashable

    var pair: TimeInterval? { get set }
    func begin(leaving: Bool) async throws
    func press(_ name: String) async throws -> Task<Void, Never>?
    func waiting(_ name: String) -> [Request]
    func answer(_ name: String, _ request: Request, _ how: String) throws
    var asksAgain: Bool { get }
    var hasLanded: Bool { get async }
    var card: NextAnswer? { get }
    var choice: BusChoice? { get }
    var isOpen: Bool { get }
    var failure: String? { get }
    func told() -> String?
}

enum CardOrders {
    private static let fixtures: URL = {
        var dir = URL(fileURLWithPath: #filePath)
        while dir.path != "/", !FileManager.default.fileExists(atPath: dir.appendingPathComponent("fixtures/card-orders.json").path) {
            dir.deleteLastPathComponent()
        }
        return dir.appendingPathComponent("fixtures")
    }()

    static let here = "4:600:UTOWN"

    private static func table() throws -> [[String]] {
        try JSONDecoder().decode([[String]].self, from: Data(contentsOf: fixtures.appendingPathComponent("card-orders.json")))
    }

    static func all() throws -> [[String]] {
        try table().filter { !$0.contains("today list asked") && !$0.contains { $0.contains(" kept:") } }
    }

    static func lists() throws -> [[String]] {
        try table().filter { $0.contains("today list asked") && !$0.contains { $0.hasPrefix("card search") } }
    }

    static func trips() throws -> [[String]] {
        try all().filter { order in
            (leaves(order) || beforeTheEnd.keys.contains { how in order.contains { $0.contains(" \(how):") } })
                && !order.contains { $0.contains(" idle:") }
        }
    }

    static func timed() throws -> [[String]] { try trips().filter { !leaves($0) } }

    private static func leaves(_ order: [String]) -> Bool { order.contains { $0.hasPrefix("there asked") } }

    private static let shift: TimeInterval = {
        let asOf = ISO8601DateFormatter().date(from: "2026-08-27T01:00:00Z")!
        return (Date().timeIntervalSince(asOf) / 60).rounded() * 60 + 1_800
    }()

    static func toNow(_ any: Any) -> Any {
        switch any {
        case let list as [Any]: return list.map(toNow)
        case let fields as [String: Any]: return fields.mapValues(toNow)
        case let text as String:
            guard text.hasPrefix("2026-08-"), let at = parseISODate(text) else { return text }
            return ISO8601DateFormatter().string(from: at.addingTimeInterval(shift))
        default: return any
        }
    }

    private static let answer: Data = {
        let data = try! Data(contentsOf: fixtures.appendingPathComponent("answers/class-bus.json"))
        return try! JSONSerialization.data(withJSONObject: toNow(try! JSONSerialization.jsonObject(with: data)))
    }()

    private static func fixture(_ name: String) throws -> [String: Any] {
        try JSONSerialization.jsonObject(with: Data(contentsOf: fixtures.appendingPathComponent("answers/\(name).json"))) as! [String: Any]
    }

    private static let beforeTheEnd: [String: TimeInterval] = ["left": 0, "past": 0, "near": 60, "nearly": 60]
    private static let pairs: [String: TimeInterval] = ["pair before": -120, "pair after": 120]
    private static let withoutList: Set = ["bare", "taken", "met", "walk", "idle", "left", "near"]

    enum Ends { case boarding, leaving }

    private static func catches(_ to: Any?, _ o: inout [String: Any]) {
        var leave = o["leave"] as! [String: Any]
        let to = to as! [String: Any]
        (leave["svc"], leave["stopCode"], leave["board"]) = (to["svc"], to["stop"], to["board"])
        o["leave"] = leave
    }

    private static func lacks(_ how: String, _ o: inout [String: Any], _ card: inout [String: Any], tapped: [String: Any]) throws {
        card["compare"] = nil
        switch how {
        case "taken", "met": catches(tapped["to"], &o)
        case "walk":
            let walk = try fixture("class-walk")
            let onFoot = walk["card"] as! [String: Any]
            (o["leave"], o["bus"]) = (walk["leave"], nil)
            (card["journey"], card["onFoot"]) = (onFoot["journey"], onFoot["onFoot"])
        case "idle":
            let idle = try fixture("skipped-undo")
            (o["leave"], o["bus"], o["mode"]) = (nil, nil, idle["mode"])
            card = idle["card"] as! [String: Any]
        default: break
        }
    }

    private static func later(_ at: Any?, by s: TimeInterval) -> Date { parseISODate(at as! String)!.addingTimeInterval(s) }

    private static func bus(_ row: [String: Any], _ s: TimeInterval, at stop: Any?) -> [String: Any] {
        var (moved, journey) = (row, row["journey"] as! [String: Any])
        let board = later(journey["boardAt"], by: s)
        var bus = journey["bus"] as! [String: Any]
        bus["board"] = board.formatted(.dateTime.hour(.twoDigits(amPM: .omitted)).minute().locale(Locale(identifier: "en_GB")))
        (journey["bus"], journey["boardAt"]) = (bus, ISO8601DateFormatter().string(from: board))
        moved["to"] = ["svc": bus["svc"], "stop": stop, "board": journey["boardAt"]]
        (moved["journey"], moved["leaveAt"]) = (journey, ISO8601DateFormatter().string(from: later(row["leaveAt"], by: s)))
        (moved["selected"], moved["recommended"]) = (false, false)
        return moved
    }

    static func card(
        _ name: String, _ how: String, trip: String? = nil, ends: Ends = .boarding, pair: TimeInterval? = nil
    ) throws -> String {
        var o = try JSONSerialization.jsonObject(with: answer) as! [String: Any]
        var card = o["card"] as! [String: Any]
        var compare = card["compare"] as! [String: Any]
        var rows = compare["rows"] as! [[String: Any]]
        if let pair, let selected = rows.firstIndex(where: { $0["selected"] as? Bool == true }) {
            let left = rows[selected]
            let isDrifted = how == "drift" || how == "met"
            rows[0] = bus(left, isDrifted ? pair - (pair < 0 ? -45 : 45) : pair, at: (o["leave"] as? [String: Any])?["stopCode"])
            if how == "closer" {
                var (journey, leave) = (left["journey"] as! [String: Any], o["leave"] as! [String: Any])
                journey["boardAt"] = ISO8601DateFormatter().string(from: later(journey["boardAt"], by: pair < 0 ? -75 : 75))
                leave["board"] = journey["boardAt"]
                (rows[selected]["journey"], o["leave"]) = (journey, leave)
            }
        }
        for i in rows.indices {
            guard let to = rows[i]["to"] as? [String: Any] else { continue }
            rows[i]["keptUntil"] = ends == .leaving ? rows[i]["leaveAt"] : to["board"]
        }
        let first = rows[0]
        if let row = tapped[how] ?? (how == "best" ? 0 : nil) {
            for i in rows.indices { rows[i]["selected"] = i == row }
            catches(rows[row]["to"], &o)
            if how == "best" { (rows[row]["to"], rows[row]["recommended"]) = (nil, true) } else { compare["chosen"] = rows[row]["to"] }
        }
        if let trip { compare["trip"] = how == "moved" ? "another" : trip }
        compare["rows"] = rows
        card["compare"] = compare
        let isByPlace = trip?.hasPrefix("place:") == true
        card["tripId"] = isByPlace ? nil : "2026-08-27/\(trip ?? here)"
        let asOf = beforeTheEnd[how].map { parseISODate(first["keptUntil"] as! String)!.addingTimeInterval(-$0) } ?? Date()
        if withoutList.contains(how) { try lacks(how, &o, &card, tapped: first) }
        card["staleAt"] = ISO8601DateFormatter().string(from: Date(timeIntervalSinceNow: 600))
        o["card"] = card
        o["asOf"] = ISO8601DateFormatter().string(from: asOf)
        if how == "idle" { o["dest"] = (o["dest"] as? [String: Any] ?? [:]).merging(["label": "GEA1000"]) { $1 } }
        return String(decoding: try JSONSerialization.data(withJSONObject: o), as: UTF8.self)
            .replacingOccurrences(of: "GEA1000", with: "[\(name)]")
    }

    static let tapped = ["chosen": 0, "second": 2]

    struct Read {
        let shown: String
        let said: String
        let isOpen: Bool
        let row: Int?
        let noted: Int?
        let choice: BusChoice?
        let answer: NextAnswer?

        @MainActor init(_ client: some OrderedCards) {
            let label = client.card?.dest?.label ?? ""
            let name = label.split(separator: "]").first?.split(separator: "[").last.map(String.init)
            let blank = client.failure == nil ? "checking" : "nothing"
            shown = name.flatMap { $0 == "before" ? nil : $0 } ?? blank
            said =
                switch client.choice?.state {
                case nil: "saved"
                case .saving: "saving"
                case .checking: "checking"
                case .unsure: "unsure"
                case .failed(let why): why == nil ? "failed" : "refused"
                }
            (choice, answer) = (client.choice, client.card)
            let compare = answer?.card?.compare
            isOpen = client.isOpen && shown != blank && client.failure == nil && compare != nil
            let tried = compare.flatMap { client.choice?.row(in: $0) }
            noted = tried.flatMap { compare?.rows.firstIndex(of: $0) }
            row = compare?.trip == "another" ? nil : compare?.rows.firstIndex(where: \.selected)
        }

        var line: String { "\(shown), \(said), \(isOpen ? "open" : "shut")" }
    }

    struct Rider {
        private var asked = ["first": 0]
        private var tapped: Int?
        private var last: Read
        private var isAway = false
        private var held: HeldBuses?
        private(set) var faults: [String] = []

        init(_ first: Read) {
            last = first
            holds(first)
        }

        private mutating func holds(_ now: Read) {
            if let open = now.answer?.card?.compare?.open(at: Date()) { held = HeldBuses(compare: open, at: Date()) }
        }

        mutating func sent(_ name: String) {
            asked[name] = asked.count
            if let row = ["save": 0, "second": 2][name] { tapped = row }
        }

        mutating func goes(to now: Read, elsewhere: Bool) { (last, isAway) = (now, elsewhere) }

        mutating func reads(_ now: Read, after event: String, told: String?, says: String? = nil, isOver: Bool = false) {
            func fault(_ what: String) { faults.append("\(what) after \(event)") }
            let wanted = ["failed": L("Couldn't change buses."), "refused": "No."][says ?? ""]
            let isInList = told.map { $0.hasSuffix(" is selected.") || $0.hasPrefix("Not confirmed yet") } ?? false
            if (isInList ? nil : told) != wanted { fault("TOLD \(told ?? "nothing")") }
            holds(now)
            if let choice = now.choice, case .failed = choice.state {
                let named = held?.list(under: now.answer, choice)?.rows.first(where: \.selected)
                if named == nil || named != now.answer?.card?.compare?.rows.first(where: \.selected) { fault("NAMES ANOTHER BUS") }
            }
            if now.noted != nil, now.noted != tapped { fault("NOTE UNDER ANOTHER BUS") }
            guard !isAway else {
                last = now
                return
            }
            if ["failed", "refused"].contains(now.said), now.row == tapped { fault("NOT CHANGED OVER ITS OWN BUS") }
            if ["saving", "checking", "unsure"].contains(last.said), now.said == "saved", now.row != tapped, now.row != nil, !isOver {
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
        for script in orders {
            let order = script.filter { pairs[$0] == nil }
            client.pair = pairs[script[0]]
            let name = script.map { $0.prefix { $0 != ":" } }.joined(separator: ", ")
            let patience = Duration.seconds(wrong.isEmpty ? 30 : 1)
            try await client.begin(leaving: leaves(order))
            guard await until(within: patience, { Read(client).line == "first, saved, open" }) else {
                wrong.append("\(name) | starts as \(Read(client).line), so no more were tried")
                break
            }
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
        var loads: [String: Task<Void, Never>] = [:]
        var out: [String: Client.Request] = [:]
        var rider = Rider(Read(client))
        var (off, last): (String?, String) = (nil, "")
        var cards: [String: String] = [:]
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
                guard parts.count > 1 else { continue }
                last = parts[1]
                if off == nil, await !until(within: patience, { Read(client).line == last }) { off = "\(line) => \(Read(client).line)" }
                rider.goes(to: Read(client), elsewhere: event[0] == "there")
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
            let then = parts[1].replacingOccurrences(of: ", again", with: "").components(separatedBy: ", says ")
            last = then[0]
            try await lands(event[0])
            if off == nil, await !until(within: patience, { Read(client).line == last }) { off = "\(line) => \(Read(client).line)" }
            let now = Read(client)
            if event[1] != "refused", event[1] != "lost", event[1] != "landed", event[1] != "fails" { cards[event[0]] = event[1] }
            rider.reads(
                now, after: parts[0], told: client.told(), says: then.count > 1 ? then[1] : nil, isOver: cards[now.shown] == "past")
            let isCheckSent =
                event[1] == "lost" || event[1] == "landed" || (["save", "second"].contains(event[0]) && last.contains(", checking,"))
            let check = event[0] == "second" ? "recheck" : "check"
            if isCheckSent, order.contains(where: { $0.hasPrefix("\(check) ") }), await !next(check) {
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
            rider.reads(Read(client), after: "fresh", told: client.told())
        }
        rider.ends(Read(client))
        return (off.map { [$0] } ?? []) + rider.faults
    }
}
