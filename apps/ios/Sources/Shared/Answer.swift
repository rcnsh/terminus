import Foundation

struct Place: Decodable, Hashable, Sendable {
    let key: String
    let label: String
}

struct NextAnswer: Decodable, Sendable {
    struct Stop: Decodable, Sendable {
        let code: String
        let name: String
    }
    struct Dest: Decodable, Sendable {
        let to: String?
        let label: String
        let why: String?
        let place: Bool?
    }
    struct Timing: Decodable, Sendable {
        let status: String?
        let text: String?
        let classAt: String?
        let reachAt: String?
    }
    struct Leave: Decodable, Sendable {
        let at: String
        let estimated: Bool?
        let svc: String?
        let stop: String?
        let board: String?
        let arrive: String?
        let note: String?
        let off: String?
        let toStop: String?
    }
    struct ArrivalLite: Decodable, Sendable {
        let svc: String
        let crowd: String?
    }

    let label: String
    let detail: String
    let alt: String?
    let stop: Stop?
    let quality: String
    let asOf: String?
    let mode: String
    let dest: Dest?
    let places: [Place]
    let departsAt: String?
    let arrived: Bool
    let refreshAt: String?
    let timing: Timing?
    let arrivals: [ArrivalLite]
    let leave: Leave?
    let card: Card?
    let walkSpeedMs: Double?
    var raw: Data? = nil
    var asked = Date.distantPast

    enum CodingKeys: String, CodingKey {
        case label, detail, alt, stop, quality, asOf, mode, dest, places, departsAt, refreshAt, timing, arrivals, arrived, leave, card,
            walkSpeedMs
    }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        label = try c.decode(String.self, forKey: .label)
        detail = c.string(.detail) ?? ""
        alt = c.string(.alt)
        stop = try? c.decodeIfPresent(Stop.self, forKey: .stop)
        quality = c.string(.quality) ?? "unknown"
        asOf = c.string(.asOf)
        mode = c.string(.mode) ?? "trip"
        dest = try? c.decodeIfPresent(Dest.self, forKey: .dest)
        places = c.lenientList(Place.self, forKey: .places) ?? []
        departsAt = c.string(.departsAt)
        refreshAt = c.string(.refreshAt)
        timing = try? c.decodeIfPresent(Timing.self, forKey: .timing)
        arrivals = c.lenientList(ArrivalLite.self, forKey: .arrivals) ?? []
        arrived = c.bool(.arrived) ?? false
        leave = try? c.decodeIfPresent(Leave.self, forKey: .leave)
        card = try? c.decodeIfPresent(Card.self, forKey: .card)
        walkSpeedMs = (try? c.decodeIfPresent(Double.self, forKey: .walkSpeedMs)).flatMap { $0 }
    }

    static func decode(_ data: Data, asked: Date = .distantPast) throws -> NextAnswer {
        var a = try JSONDecoder().decode(NextAnswer.self, from: data)
        a.raw = data
        a.asked = asked
        return a
    }

    var departure: Date? { departsAt.flatMap(parseISODate) }
    var leaveAt: Date? { leave.flatMap { parseISODate($0.at) } }
    var classAt: Date? { timing?.classAt.flatMap(parseISODate) }
    var staleAt: Date? { card?.staleAt.flatMap(parseISODate) }
    var nextChange: Date? { card?.nextChangeAt.flatMap(parseISODate) }
    var planChanges: Date? { refreshAt.flatMap(parseISODate) }

    var isClassPlan: Bool { card?.kind == "class" }
    func startsAt(_ c: Date) -> String { dest?.place == true ? L("arrive by %@", campusTime(c)) : L("starts %@", campusTime(c)) }
    var isFree: Bool { mode == "free" }
    var phase: String { card?.phase ?? "idle" }
    var tripUnderWay: Bool { ["heading", "waiting", "riding", "missed"].contains(phase) }
    var leaveLate: Bool { card?.late ?? false }
    var qualityText: String? { card?.quality }
    var leaveNote: String? { leave?.note }

    var countdownAt: Date? {
        if phase == "waiting", let board = leave?.board.flatMap(parseISODate) { return board }
        return leaveAt
    }

    func leaveHeadline(now: Date) -> String? {
        guard let at = leaveAt else { return nil }
        if phase == "waiting" { return card?.leaveBy }
        return now >= at ? L("Leave now") : card?.leaveBy
    }

    func leaveText(now: Date) -> String? {
        guard let head = leaveHeadline(now: now) else { return nil }
        return card?.leaveVia.map { "\(head) · \($0)" } ?? head
    }

    var crowdText: String? {
        guard let c = card?.crowd else { return nil }
        return detail.localizedCaseInsensitiveContains(c) ? nil : c
    }

    var title: String { card?.title ?? label }

    func isOld(at now: Date) -> Bool { staleAt.map { now >= $0 } ?? false }
}

struct Card: Decodable, Sendable {
    let kind: String
    let staleAt: String?
    let crowd: String?
    let quality: String?
    let leaveBy: String?
    let leaveVia: String?
    let `catch`: String?
    let arrive: String?
    let catchLine: String?
    let late: Bool
    let goNow: String?
    let note: String?
    let estimate: String?
    let phase: String
    let phaseText: String?
    let glance: String?
    let line: String?
    let actions: [CardAction]
    let warning: String?
    let nextChangeAt: String?
    let remind: Bool
    let suggestion: Suggestion?
    let notice: String?
    let upcoming: Upcoming?
    let title: String?
    let heading: String?
    let remindAt: String?
    let journey: Journey?
    let ride: Ride?
    let gone: Bool
    let walkTo: WalkTo?
    let step: Step?
    let fromNus: Bool
    let reasons: [String]?

    static let kinds: Set = ["class", "trip", "nearby", "rest", "arrived", "setup", "free"]

    enum CodingKeys: String, CodingKey {
        case kind, staleAt, crowd, quality, leaveBy, leaveVia, `catch`, arrive, catchLine, late, goNow, note, estimate, phase, phaseText,
            glance, line, actions, warning, nextChangeAt, remind, suggestion, notice, upcoming
        case title, heading, remindAt, journey, ride, gone, walkTo, step, fromNus, reasons
    }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        kind = c.string(.kind).flatMap { Self.kinds.contains($0) ? $0 : nil } ?? "trip"
        staleAt = c.string(.staleAt)
        crowd = c.string(.crowd)
        quality = c.string(.quality)
        leaveBy = c.string(.leaveBy)
        leaveVia = c.string(.leaveVia)
        `catch` = c.string(.catch)
        arrive = c.string(.arrive)
        catchLine = c.string(.catchLine)
        late = c.bool(.late) ?? false
        goNow = c.string(.goNow)
        note = c.string(.note)
        estimate = c.string(.estimate)
        fromNus = c.bool(.fromNus) ?? false
        reasons = c.lenientList(String.self, forKey: .reasons)
        phase = c.string(.phase) ?? "idle"
        phaseText = c.string(.phaseText)
        glance = c.string(.glance)
        line = c.string(.line)
        actions = c.lenientList(CardAction.self, forKey: .actions) ?? []
        warning = c.string(.warning)
        nextChangeAt = c.string(.nextChangeAt)
        remind = c.bool(.remind) ?? true
        suggestion = try? c.decodeIfPresent(Suggestion.self, forKey: .suggestion)
        notice = c.string(.notice)
        upcoming = try? c.decodeIfPresent(Upcoming.self, forKey: .upcoming)
        title = c.string(.title)
        heading = c.string(.heading)
        remindAt = c.string(.remindAt)
        journey = try? c.decodeIfPresent(Journey.self, forKey: .journey)
        ride = try? c.decodeIfPresent(Ride.self, forKey: .ride)
        gone = c.bool(.gone) ?? false
        walkTo = try? c.decodeIfPresent(WalkTo.self, forKey: .walkTo)
        step = try? c.decodeIfPresent(Step.self, forKey: .step)
    }
}

struct Step: Decodable, Sendable {
    let trip: String
    let earlier: StepTarget?
    let later: StepTarget?
    let moved: Bool
    let earlierLabel: String
    let laterLabel: String
    let bestLabel: String

    enum CodingKeys: String, CodingKey { case trip, earlier, later, moved, earlierLabel, laterLabel, bestLabel }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        trip = try c.decode(String.self, forKey: .trip)
        earlier = try? c.decodeIfPresent(StepTarget.self, forKey: .earlier)
        later = try? c.decodeIfPresent(StepTarget.self, forKey: .later)
        moved = c.bool(.moved) ?? false
        earlierLabel = try c.decode(String.self, forKey: .earlierLabel)
        laterLabel = try c.decode(String.self, forKey: .laterLabel)
        bestLabel = try c.decode(String.self, forKey: .bestLabel)
    }
}

struct StepTarget: Decodable, Hashable, Sendable {
    let svc: String
    let stop: String
    let board: String
    let fields: [String: String]

    private struct Key: CodingKey {
        let stringValue: String
        var intValue: Int? { nil }
        init(stringValue: String) { self.stringValue = stringValue }
        init?(intValue: Int) { nil }
    }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: Key.self)
        var fields: [String: String] = [:]
        for k in c.allKeys { if let v = c.string(k) { fields[k.stringValue] = v } }
        guard let svc = fields["svc"], let stop = fields["stop"], let board = fields["board"] else {
            throw DecodingError.dataCorrupted(
                .init(codingPath: d.codingPath, debugDescription: "a bus to step to needs svc, stop and board"))
        }
        self.svc = svc
        self.stop = stop
        self.board = board
        self.fields = fields
    }
}

struct CardAction: Decodable, Hashable, Sendable {
    let id: String
    let label: String
    let trip: String
}

struct Suggestion: Decodable, Hashable, Sendable {
    let id: String
    let text: String
    let accept: String
    let dismiss: String
}

struct Upcoming: Decodable, Sendable {
    let when: String
    let title: String
    let `where`: String
    let off: String?

    enum CodingKeys: String, CodingKey { case when, title, `where`, off }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        title = try c.decode(String.self, forKey: .title)
        when = c.string(.when) ?? ""
        `where` = c.string(.where) ?? ""
        off = c.string(.off)
    }
}

struct WalkTo: Decodable, Sendable {
    let name: String
    let lat: Double
    let lon: Double

    var mapsURL: URL? {
        var u = URLComponents(string: "https://maps.apple.com/")!
        u.queryItems = [
            URLQueryItem(name: "daddr", value: String(format: "%.6f,%.6f", locale: Locale(identifier: "en_US_POSIX"), lat, lon)),
            URLQueryItem(name: "dirflg", value: "w"),
        ]
        return u.url
    }
}

struct Ride: Decodable, Sendable {
    struct Stop: Decodable, Hashable, Sendable {
        let code: String?
        let name: String
    }
    struct Change: Decodable, Sendable {
        let svc: String
        let color: String?
        let text: String
    }
    let svc: String
    let color: String?
    let stops: [Stop]
    let board: String
    let arrive: String
    let change: Change?

    enum CodingKeys: String, CodingKey { case svc, color, stops, board, arrive, change }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        svc = try c.decode(String.self, forKey: .svc)
        color = c.string(.color)
        stops = c.lenientList(Stop.self, forKey: .stops) ?? []
        board = try c.decode(String.self, forKey: .board)
        arrive = try c.decode(String.self, forKey: .arrive)
        change = try? c.decodeIfPresent(Change.self, forKey: .change)
        guard stops.count >= 2, let b = parseISODate(board), let a = parseISODate(arrive), a > b else {
            throw DecodingError.dataCorruptedError(forKey: .stops, in: c, debugDescription: "a ride needs two stops and its times")
        }
    }

    var boardAt: Date { parseISODate(board) ?? .distantPast }
    var arriveAt: Date { parseISODate(arrive) ?? .distantPast }

    func progress(at now: Date) -> Double {
        min(1, max(0, now.timeIntervalSince(boardAt) / max(1, arriveAt.timeIntervalSince(boardAt))))
    }

    func passed(at now: Date) -> Int { Int(progress(at: now) * Double(stops.count - 1)) }

    func nextText(at now: Date, withChange: Bool = true) -> String {
        let p = passed(at: now)
        let left = max(0, stops.count - 1 - p)
        let next = p + 1 < stops.count ? stops[p + 1].name : nil
        let text: String
        if next == nil || left == 0 {
            text = L("Getting off at %@", stops.last!.name)
        } else if left == 1 {
            text = L("Next: %@, where you get off", stops.last!.name)
        } else {
            text = L("Next: %@ · %@ stops to go", next!, "\(left)")
        }
        if withChange, let change, left <= 1 { return "\(text) · \(change.text)" }
        return text
    }
}

struct Journey: Decodable, Sendable {
    struct Bus: Decodable, Sendable {
        let svc: String
        let color: String?
        let stop: String
        let board: String
        let paid: Bool
        enum CodingKeys: String, CodingKey { case svc, color, stop, board, paid }
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            svc = try c.decode(String.self, forKey: .svc)
            color = c.string(.color)
            stop = c.string(.stop) ?? ""
            board = c.string(.board) ?? ""
            paid = c.bool(.paid) ?? false
        }
    }
    struct Change: Decodable, Sendable {
        let from: String
        let stop: String
        let reach: String?
        let walk: String?
        let wait: String?
        let bus: Bus
        let boardAt: String
        let ride: String?
        let firstRide: String?
        let firstRideText: String?
        let changeText: String
        let rideText: String?
    }

    let leave: String?
    let walk: String?
    let bus: Bus?
    let boardAt: String?
    let ride: String?
    let off: String?
    let to: String
    let toStop: String
    let arrive: String?
    let walkEnd: String?
    let arriveStop: String?
    let slack: String?
    let live: Bool
    let backup: Bus?
    let why: String?
    let change: Change?
    let title: String?
    let placeText: String?
    let byText: String?
    let walkText: String?
    let rideText: String?
    let walkEndText: String?
    let arriveText: String?
    let arriveWhere: String?
    let backupText: String?
    let summary: String?

    enum CodingKeys: String, CodingKey {
        case leave, walk, bus, boardAt, ride, off, to, toStop, arrive, walkEnd, arriveStop, slack, live, backup, why, change
        case title
        case placeText = "place"
        case byText, walkText, rideText, walkEndText, arriveText, arriveWhere, backupText, summary
    }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        let busPresent = (try? c.decodeNil(forKey: .bus)) == false && c.contains(.bus)
        bus = try? c.decodeIfPresent(Bus.self, forKey: .bus)
        if busPresent && bus == nil { throw DecodingError.dataCorruptedError(forKey: .bus, in: c, debugDescription: "unreadable bus") }
        boardAt = bus == nil ? nil : c.string(.boardAt)
        if bus != nil && boardAt.flatMap(parseISODate) == nil {
            throw DecodingError.dataCorruptedError(forKey: .boardAt, in: c, debugDescription: "a bus needs its time")
        }
        walk = c.string(.walk)
        if bus == nil && walk == nil {
            throw DecodingError.dataCorruptedError(forKey: .walk, in: c, debugDescription: "neither bus nor walk")
        }
        leave = c.string(.leave)
        ride = bus == nil ? nil : c.string(.ride)
        off = c.string(.off)
        to = c.string(.to) ?? ""
        toStop = c.string(.toStop) ?? ""
        arrive = c.string(.arrive)
        walkEnd = c.string(.walkEnd)
        arriveStop = c.string(.arriveStop) ?? arrive
        slack = c.string(.slack)
        live = c.bool(.live) ?? false
        backup = try? c.decodeIfPresent(Bus.self, forKey: .backup)
        why = c.string(.why)
        change = bus == nil ? nil : try? c.decodeIfPresent(Change.self, forKey: .change)
        title = c.string(.title)
        placeText = c.string(.placeText)
        byText = c.string(.byText)
        walkText = c.string(.walkText)
        rideText = c.string(.rideText)
        walkEndText = c.string(.walkEndText)
        arriveText = c.string(.arriveText)
        arriveWhere = c.string(.arriveWhere)
        backupText = c.string(.backupText)
        summary = c.string(.summary)
    }

    var boardDate: Date? { boardAt.flatMap(parseISODate) }

    var place: String { placeText ?? to }
}

struct DayPlan: Decodable, Sendable {
    static func datedKey(_ key: String, on date: String?) -> String { "\(date ?? "") \(key)" }
    static let everyTrip = "*"
    static func sinceSkipped(_ key: String) -> String { "+\(key)" }

    mutating func putBack(_ rows: [String: Data]) {
        struct Kept: Decodable { let aheadOf: [String]? }
        for (dated, data) in rows.sorted(by: { $0.key < $1.key }) {
            guard let row = try? JSONDecoder().decode(Item.self, from: data), dated == Self.datedKey(row.key, on: date) else { continue }
            guard !items.contains(where: { $0.key == row.key }) else { continue }
            let ahead = (try? JSONDecoder().decode(Kept.self, from: data))?.aheadOf ?? []
            items.insert(row, at: items.firstIndex { $0.startsAt > row.startsAt || ahead.contains($0.key) } ?? items.endIndex)
        }
    }

    static func row(_ key: String, on date: String?, in list: Data) -> Data? {
        guard let day = try? JSONSerialization.jsonObject(with: list) as? [String: Any], day["date"] as? String == date,
            let items = day["items"] as? [[String: Any]], let at = items.firstIndex(where: { $0["key"] as? String == key })
        else { return nil }
        var row = items[at]
        row["aheadOf"] = items[(at + 1)...].filter { $0["startsAt"] as? String == row["startsAt"] as? String }.compactMap {
            $0["key"] as? String
        }
        return try? JSONSerialization.data(withJSONObject: row)
    }

    mutating func leaveOut(_ out: Set<String>) {
        func says(_ key: String) -> Bool { out.contains(Self.datedKey(key, on: date)) }
        let skipped = says(Self.everyTrip)
        items = items.filter { !says($0.key) && !(skipped && $0.removable && !says(Self.sinceSkipped($0.key))) }
    }

    struct Item: Decodable, Identifiable, Sendable {
        struct Leave: Decodable, Sendable {
            let at: String
            let estimated: Bool?
            let svc: String?
            let stop: String?
        }
        struct Timing: Decodable, Sendable {
            let status: String?
            let text: String?
        }
        struct OnBus: Decodable, Sendable {
            let svc: String
            let off: String?
            let arrive: String?
        }
        let kind: String
        let key: String
        let label: String
        let title: String
        let line: String?
        let status: String
        let fromName: String?
        let startsAt: String
        let endsAt: String?
        let leave: Leave?
        let timing: Timing?
        let onBus: OnBus?
        let removable: Bool
        var id: String { key }

        enum CodingKeys: String, CodingKey {
            case kind, key, label, title, line, status, fromName, startsAt, endsAt, leave, timing, onBus, removable
        }

        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            kind = c.string(.kind) ?? "class"
            key = try c.decode(String.self, forKey: .key)
            label = c.string(.label) ?? ""
            title = c.string(.title) ?? label
            line = c.string(.line)
            status = c.string(.status) ?? "later"
            fromName = c.string(.fromName)
            startsAt = try c.decode(String.self, forKey: .startsAt)
            endsAt = c.string(.endsAt)
            leave = try? c.decodeIfPresent(Leave.self, forKey: .leave)
            timing = try? c.decodeIfPresent(Timing.self, forKey: .timing)
            onBus = try? c.decodeIfPresent(OnBus.self, forKey: .onBus)
            removable = c.bool(.removable) ?? false
        }

        var starts: Date? { parseISODate(startsAt) }
    }
    var items: [Item]
    let note: String?
    let date: String?

    enum CodingKeys: String, CodingKey { case items, note, date }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        items = c.lenientList(Item.self, forKey: .items) ?? []
        note = c.string(.note)
        date = c.string(.date)
    }
}

struct Lossy<T: Decodable>: Decodable {
    let value: T?
    init(from d: Decoder) throws { value = try? T(from: d) }
}

extension KeyedDecodingContainer {
    func lenientList<T: Decodable>(_ type: T.Type, forKey key: Key) -> [T]? {
        (try? decodeIfPresent([Lossy<T>].self, forKey: key))?.compactMap(\.value)
    }

    func lenientInt(forKey key: Key) -> Int? {
        (try? decodeIfPresent(Double.self, forKey: key))?.flatMap { $0.isFinite ? Int($0.rounded()) : nil }
    }

    func string(_ key: Key) -> String? { (try? decodeIfPresent(String.self, forKey: key)) ?? nil }
    func bool(_ key: Key) -> Bool? { (try? decodeIfPresent(Bool.self, forKey: key)) ?? nil }
}
