import Foundation
import os

struct Place: Decodable, Hashable {
    let key: String
    let label: String
}

struct NextAnswer: Decodable {
    struct Dest: Decodable {
        let to: String?
        let label: String
    }

    let label: String
    let detail: String
    let quality: String
    let asOf: String?
    let mode: String?
    let dest: Dest?
    let places: [Place]?
    let departsAt: String?
    let arrived: Bool
    let refreshAt: String?
    let timing: Timing?
    let leave: Leave?
    let bus: Bus?
    let card: Card?
    let walkSpeedMs: Double?
    let searchFrom: String?
    var raw: Data? = nil
    var refreshFailed = false

    struct Timing: Decodable {
        let status: String?
        let text: String?
        let classAt: String?
    }
    struct Leave: Decodable {
        let at: String
        let svc: String?
        let stopCode: String?
        let route: String?
        let board: String?
    }
    struct Bus: Decodable {
        let svc: String?
        let stopCode: String?
        let route: String?
        let board: String?
    }
    struct Card: Decodable {
        let kind: String
        let tripId: String?
        let staleAt: String?
        let crowd: String?
        let quality: String?
        let leaveBy: String?
        let leaveVia: String?
        let `catch`: String?
        let arrive: String?
        let late: Bool?
        let estimate: String?
        let fromNus: Bool?
        let reasons: [String]?
        let phase: String?
        let phaseText: String?
        let glance: String?
        let line: String?
        let actions: [CardAction]?
        let warning: String?
        let nextChangeAt: String?
        let notice: String?
        let upcoming: Upcoming?
        let title: String?
        let heading: String?
        let remindAt: String?
        let journey: Journey?
        let ride: Ride?
        let gone: Bool
        let walkTo: WalkTo?
        let onFoot: OnFoot?
        let primaryDetail: String?
        let compare: Compare?
        let choose: ChooseStop?
        let h12: Bool?

        static let kinds: Set = ["class", "trip", "rest", "arrived", "setup", "free"]

        enum CodingKeys: String, CodingKey {
            case kind, tripId, staleAt, crowd, quality, leaveBy, leaveVia, `catch`, arrive, late, estimate, phase, phaseText, glance,
                line, actions, warning, nextChangeAt, notice, upcoming
            case title, heading, remindAt, journey, ride, gone, walkTo, onFoot, primaryDetail, compare, fromNus, reasons, choose, h12
        }

        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            let s = { (k: CodingKeys) in try? c.decodeIfPresent(String.self, forKey: k) }
            kind = s(.kind).flatMap { Self.kinds.contains($0) ? $0 : nil } ?? "trip"
            tripId = s(.tripId)
            staleAt = s(.staleAt)
            crowd = s(.crowd)
            quality = s(.quality)
            leaveBy = s(.leaveBy)
            leaveVia = s(.leaveVia)
            `catch` = s(.catch)
            arrive = s(.arrive)
            late = try? c.decodeIfPresent(Bool.self, forKey: .late)
            estimate = s(.estimate)
            fromNus = try? c.decodeIfPresent(Bool.self, forKey: .fromNus)
            reasons = try? c.decodeIfPresent([String].self, forKey: .reasons)
            phase = s(.phase)
            phaseText = s(.phaseText)
            glance = s(.glance)
            line = s(.line)
            actions = c.lenientList(CardAction.self, forKey: .actions)
            warning = s(.warning)
            nextChangeAt = s(.nextChangeAt)
            notice = s(.notice)
            upcoming = try? c.decodeIfPresent(Upcoming.self, forKey: .upcoming)
            title = s(.title)
            heading = s(.heading)
            remindAt = s(.remindAt)
            journey = try? c.decodeIfPresent(Journey.self, forKey: .journey)
            ride = try? c.decodeIfPresent(Ride.self, forKey: .ride)
            gone = (try? c.decodeIfPresent(Bool.self, forKey: .gone)) == true
            walkTo = try? c.decodeIfPresent(WalkTo.self, forKey: .walkTo)
            onFoot = try? c.decodeIfPresent(OnFoot.self, forKey: .onFoot)
            primaryDetail = try? c.decodeIfPresent(String.self, forKey: .primaryDetail)
            compare = try? c.decodeIfPresent(Compare.self, forKey: .compare)
            choose = try? c.decodeIfPresent(ChooseStop.self, forKey: .choose)
            h12 = try? c.decodeIfPresent(Bool.self, forKey: .h12)
        }
    }

    struct Journey: Decodable {
        let title: String
        let byText: String?
        let walkText: String?
        let rideText: String?
        let walkEndText: String?
        let arriveText: String?
        let arriveWhere: String?
        let backupText: String?
        let live: Bool
        let bus: Bus?
        struct Bus: Decodable {
            let svc: String
            let color: String?
            let stop: String?
            let paid: Bool

            enum CodingKeys: String, CodingKey { case svc, color, stop, paid }

            init(from d: Decoder) throws {
                let c = try d.container(keyedBy: CodingKeys.self)
                svc = try c.decode(String.self, forKey: .svc)
                color = try? c.decodeIfPresent(String.self, forKey: .color)
                stop = try? c.decodeIfPresent(String.self, forKey: .stop)
                paid = (try? c.decodeIfPresent(Bool.self, forKey: .paid)) == true
            }
        }
        let change: Change?
        struct Change: Decodable {
            let bus: Bus
            let firstRideText: String
            let changeText: String
            let rideText: String
        }

        enum CodingKeys: String, CodingKey {
            case title, byText, walkText, rideText, walkEndText, arriveText, arriveWhere, backupText, live, bus, change
        }

        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            title = try c.decode(String.self, forKey: .title)
            let s = { (k: CodingKeys) in try? c.decodeIfPresent(String.self, forKey: k) }
            byText = s(.byText)
            walkText = s(.walkText)
            rideText = s(.rideText)
            walkEndText = s(.walkEndText)
            arriveText = s(.arriveText)
            arriveWhere = s(.arriveWhere)
            backupText = s(.backupText)
            live = (try? c.decodeIfPresent(Bool.self, forKey: .live)) == true
            bus = try? c.decodeIfPresent(Bus.self, forKey: .bus)
            change = bus == nil ? nil : try? c.decodeIfPresent(Change.self, forKey: .change)
        }
    }

    struct Ride: Decodable {
        struct Stop: Decodable, Hashable {
            let name: String
        }
        let svc: String
        let color: String?
        let stops: [Stop]
        let board: String
        let arrive: String
        let change: Change?
        struct Change: Decodable {
            let text: String
        }

        enum CodingKeys: String, CodingKey { case svc, color, stops, board, arrive, change }

        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            svc = try c.decode(String.self, forKey: .svc)
            color = try? c.decodeIfPresent(String.self, forKey: .color)
            stops = c.lenientList(Stop.self, forKey: .stops) ?? []
            board = try c.decode(String.self, forKey: .board)
            arrive = try c.decode(String.self, forKey: .arrive)
            change = try? c.decodeIfPresent(Change.self, forKey: .change)
            guard stops.count >= 2 else {
                throw DecodingError.dataCorruptedError(forKey: .stops, in: c, debugDescription: "a ride needs two stops")
            }
        }

        func progress(at now: Date) -> Double {
            guard let b = parseISODate(board), let a = parseISODate(arrive) else { return 0 }
            return min(1, max(0, now.timeIntervalSince(b) / max(1, a.timeIntervalSince(b))))
        }

        func passed(at now: Date) -> Int { Int(progress(at: now) * Double(stops.count - 1)) }
    }
    struct Upcoming: Decodable {
        let when: String
        let title: String
        let `where`: String
        let off: String?
    }

    enum CodingKeys: String, CodingKey {
        case label, detail, quality, asOf, mode, dest, places, departsAt, refreshAt, timing, arrived, leave, bus, card, walkSpeedMs,
            searchFrom
    }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        label = try c.decode(String.self, forKey: .label)
        quality = (try? c.decodeIfPresent(String.self, forKey: .quality)) ?? "unknown"
        asOf = try? c.decodeIfPresent(String.self, forKey: .asOf)
        mode = try? c.decodeIfPresent(String.self, forKey: .mode)
        dest = try? c.decodeIfPresent(Dest.self, forKey: .dest)
        places = c.lenientList(Place.self, forKey: .places)
        departsAt = try? c.decodeIfPresent(String.self, forKey: .departsAt)
        refreshAt = try? c.decodeIfPresent(String.self, forKey: .refreshAt)
        timing = try? c.decodeIfPresent(Timing.self, forKey: .timing)
        arrived = (try? c.decodeIfPresent(Bool.self, forKey: .arrived)) ?? false
        leave = try? c.decodeIfPresent(Leave.self, forKey: .leave)
        bus = try? c.decodeIfPresent(Bus.self, forKey: .bus)
        card = try? c.decodeIfPresent(Card.self, forKey: .card)
        detail = card?.primaryDetail ?? (try? c.decodeIfPresent(String.self, forKey: .detail)) ?? ""
        walkSpeedMs = try? c.decodeIfPresent(Double.self, forKey: .walkSpeedMs)
        searchFrom = (try? c.decodeIfPresent(String.self, forKey: .searchFrom)).flatMap { $0.isEmpty ? nil : $0 }
    }

    var departure: Date? { departsAt.flatMap(parseISODate) }
    var planChanges: Date? { refreshAt.flatMap(parseISODate) }
    var leaveAt: Date? { leave.flatMap { parseISODate($0.at) } }
    var countdownAt: Date? {
        if card?.phase == "waiting", let board = leave?.board.flatMap(parseISODate) { return board }
        return leaveAt
    }
    var staleAt: Date? { card?.staleAt.flatMap(parseISODate) }

    var isClassPlan: Bool { card?.kind == "class" }
    var isFree: Bool { mode == "free" }
    var nextChange: Date? { card?.nextChangeAt.flatMap(parseISODate) }
    func leaveHeadline(now: Date = ServerClock.now) -> String? {
        if card?.phase == "waiting" { return card?.leaveBy }
        guard let at = leaveAt else { return nil }
        return now >= at ? L("Leave now") : card?.leaveBy
    }
    var leaveLate: Bool { card?.late ?? false }
    var crowdText: String? {
        guard let c = card?.crowd else { return nil }
        return detail.localizedCaseInsensitiveContains(c) ? nil : c
    }
    func leaveText(now: Date = ServerClock.now) -> String? {
        guard let head = leaveHeadline(now: now) else { return nil }
        return card?.leaveVia.map { "\(head) · \($0)" } ?? head
    }

    var hasLiveTime: Bool { shownDeparture != nil && quality != "unknown" && quality != "ended" }
}

extension NextAnswer: KeptAnswer {
    var hasCard: Bool { card != nil }
    var saidAt: Date? { asOf.flatMap(parseISODate) }
    var classAt: Date? { timing?.classAt.flatMap(parseISODate) }
    var rideEnds: Date? { card?.phase == "riding" ? card?.ride.flatMap { parseISODate($0.arrive) } : nil }

    func saysLive(at now: Date) -> Bool { freshness(at: now).saysLive(shownQuality == "live") }
}

enum ServerClock {
    static let ignoreS: TimeInterval = 3

    private static let lock = NSLock()
    nonisolated(unsafe) private static var offset: TimeInterval = 0
    nonisolated(unsafe) private static var heard = false

    static var skew: TimeInterval { lock.withLock { offset } }

    static var now: Date { now(local: Date()) }

    static func now(local: Date) -> Date { now(local: local, skew: skew) }

    static func now(local: Date, skew: TimeInterval) -> Date { local.addingTimeInterval(skew) }

    static func start(skew: TimeInterval) { lock.withLock { if !heard { offset = skew } } }

    static func skew(server: Date, local: Date) -> TimeInterval {
        let s = server.timeIntervalSince(local)
        return abs(s) < ignoreS ? 0 : s
    }

    static func parseHTTPDate(_ s: String) -> Date? { httpDate.date(from: s) }

    static func skew(from resp: HTTPURLResponse, at local: Date) -> TimeInterval? {
        guard (resp.value(forHTTPHeaderField: "cache-control") ?? "").contains("no-store"),
            let server = resp.value(forHTTPHeaderField: "date").flatMap(parseHTTPDate)
        else { return nil }
        return skew(server: server, local: local)
    }

    static func observe(_ resp: HTTPURLResponse, at local: Date = Date()) {
        guard let s = skew(from: resp, at: local) else { return }
        lock.withLock {
            offset = s
            heard = true
        }
    }

    private static let httpDate: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "GMT")
        f.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
        return f
    }()
}

func parseISODate(_ s: String) -> Date? {
    ISOFormats.plain.date(from: s) ?? ISOFormats.fractional.date(from: s)
}

private enum ISOFormats {
    nonisolated(unsafe) static let plain = ISO8601DateFormatter()
    nonisolated(unsafe) static let fractional: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
}

func campusTime(_ d: Date) -> String {
    let f = DateFormatter()
    f.locale = Lang.locale
    f.timeZone = .campus
    f.setLocalizedDateFormatFromTemplate(Clock.answered ?? usesHour12 ? "hmm" : "HHmm")
    return f.string(from: d).replacingOccurrences(of: #"([上下]午)(\d)"#, with: "$1 $2", options: .regularExpression)
}

extension TimeZone {
    static let campus = TimeZone(identifier: "Asia/Singapore")!
}

extension Calendar {
    static let campus: Calendar = {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = .campus
        return cal
    }()
}

enum Clock {
    private static let key = "clock"
    static var pref: String {
        get { AppData.settings.string(forKey: key) ?? "auto" }
        set {
            AppData.settings.set(["12", "24"].contains(newValue) ? newValue : "auto", forKey: key)
            answered = nil
        }
    }

    private static let ofAnswer = OSAllocatedUnfairLock<Bool?>(initialState: nil)
    static var answered: Bool? {
        get { ofAnswer.withLock { $0 } }
        set { ofAnswer.withLock { $0 = newValue } }
    }
}

var usesHour12: Bool {
    switch Clock.pref {
    case "12": true
    case "24": false
    default: (DateFormatter.dateFormat(fromTemplate: "j", options: 0, locale: .current) ?? "").contains("a")
    }
}

func isNewer(_ latest: String, than current: String) -> Bool {
    func split(_ v: String) -> (String, String?) {
        let p = v.split(separator: "-", maxSplits: 1).map(String.init)
        return (p.first ?? "", p.count > 1 ? p[1] : nil)
    }
    let (an, ap) = split(latest)
    let (bn, bp) = split(current)
    switch an.compare(bn, options: .numeric) {
    case .orderedDescending: return true
    case .orderedAscending: return false
    case .orderedSame:
        guard let bp else { return false }
        guard let ap else { return true }
        return ap.compare(bp, options: .numeric) == .orderedDescending
    }
}

struct BoardRow: Decodable, Hashable, StoppableRow {
    let svc: String
    var etaS: Int?
    var quality: String
    var color: String? = nil
    var paid: Bool? = nil
    var later: [Later]? = nil
    var eta: String? = nil
    var dest: String? = nil
    var destPlace: String? = nil
    var ends: Bool? = nil
    var runs: Bool? = nil
    var resumesAt: String? = nil
    var towards: [String]? = nil
    var hours: [OffHours]? = nil

    var running: Bool {
        get { runs ?? true }
        set { runs = newValue }
    }
    var offHours: [OffHours] { hours ?? [] }
    var endsNow: Bool { ends == true && etaS != nil }

    mutating func close(until: String?) {
        running = false
        quality = "unknown"
        resumesAt = until
        etaS = nil
        eta = nil
        later = nil
        ends = nil
    }

    enum CodingKeys: String, CodingKey {
        case svc, etaS, quality, color, paid, later, eta, dest, destPlace, ends, resumesAt, towards
        case runs = "running"
        case hours = "offHours"
    }

    struct Later: Decodable, Hashable {
        let etaS: Int?
        let quality: String
        var eta: String? = nil
    }
}

struct StopBoard {
    let available: Bool
    let rows: [BoardRow]
    var starts: Starts? = nil

    private struct Reply: Decodable { let starts: Starts? }

    static func parse(_ data: Data) -> StopBoard? {
        guard let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        let all = o["board"] as? [[String: Any]] ?? []
        let rows: [BoardRow] = all.compactMap { r in
            guard let svc = r["svc"] as? String else { return nil }
            return BoardRow(
                svc: svc, etaS: r["etaS"] as? Int, quality: r["quality"] as? String ?? "",
                eta: (r["eta"] as? String).flatMap { $0.isEmpty ? nil : $0 },
                ends: r["ends"] as? Bool, runs: r["running"] as? Bool, resumesAt: r["resumesAt"] as? String,
                towards: r["towards"] as? [String],
                hours: (r["offHours"] as? [[String: Any]])?.compactMap { o in
                    (o["from"] as? String).map { OffHours(from: $0, until: o["until"] as? String) }
                })
        }
        return StopBoard(
            available: o["available"] as? Bool ?? false, rows: rows, starts: (try? JSONDecoder().decode(Reply.self, from: data))?.starts)
    }
}

struct NearbyStop: Decodable, Identifiable, Sendable {
    struct Stop: Decodable {
        let code: String
        let name: String
    }
    let stop: Stop
    var walkS: Int?
    let available: Bool
    var board: [BoardRow]
    var starts: Starts?
    var id: String { stop.code }

    enum CodingKeys: String, CodingKey { case stop, walkS, available, board, starts }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        stop = try c.decode(Stop.self, forKey: .stop)
        walkS = c.lenientInt(forKey: .walkS)
        available = (try? c.decodeIfPresent(Bool.self, forKey: .available)) ?? true
        board = c.lenientList(BoardRow.self, forKey: .board) ?? []
        starts = try? c.decodeIfPresent(Starts.self, forKey: .starts)
    }
}

extension BoardRow {
    private static let countedFromS: TimeInterval = 30

    func aged(got: Date, now: Date, old oldS: TimeInterval) -> BoardRow {
        byHours(now).counted(got: got, now: now, old: oldS)
    }

    private func counted(got: Date, now: Date, old oldS: TimeInterval) -> BoardRow {
        let age = now.timeIntervalSince(got)
        let isOld = age > oldS
        guard isOld || (age > Self.countedFromS && running && etaS != nil) else { return self }
        guard running || resumes.map({ $0 <= now }) == true else { return self }
        func then(_ etaS: Int?, _ quality: String) -> Later? {
            guard let etaS else { return nil }
            let left = etaS - Int(age)
            guard left > (quality == "live" && TimeInterval(etaS) <= oldS ? 0 : -60) else { return nil }
            let words = L("%@ min", "\(max(1, (left + 30) / 60))")
            return Later(etaS: max(0, left), quality: isOld && quality == "live" ? "stale" : quality, eta: words)
        }
        var old = self
        old.running = true
        let first = then(etaS, quality)
        var rest = (later ?? []).compactMap { then($0.etaS, $0.quality) }.filter { $0.etaS != 0 }
        let next = first ?? (rest.isEmpty ? nil : rest.removeFirst())
        old.etaS = next?.etaS
        old.eta = next?.eta
        old.quality = next?.quality ?? (isOld ? "unknown" : "scheduled")
        old.later = rest
        if first == nil { old.ends = nil }
        return old
    }
}

extension NearbyStop {
    func aged(got: Date, now: Date, old: TimeInterval) -> NearbyStop {
        var s = self
        s.board = board.map { $0.aged(got: got, now: now, old: old) }
        return s
    }
}

struct Destination: Decodable, Hashable {
    static func list(_ campus: Data) -> [Destination]? {
        struct R: Decodable { let destinations: [Destination] }
        return (try? JSONDecoder().decode(R.self, from: campus))?.destinations
    }

    let code: String
    let label: String
    let stopCode: String
    let kind: String
    let walkM: Int?
    let aliases: [String]?
    let stops: [String]?
    let detail: String?
    let codes: [String]

    var goesTo: String { kind == "landmark" ? code : stopCode }

    enum CodingKeys: String, CodingKey { case code, label, stopCode, kind, walkM, aliases, stops, detail, codes }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        code = try c.decode(String.self, forKey: .code)
        label = try c.decode(String.self, forKey: .label)
        stopCode = try c.decode(String.self, forKey: .stopCode)
        kind = try c.decode(String.self, forKey: .kind)
        walkM = c.lenientInt(forKey: .walkM)
        aliases = c.lenientList(String.self, forKey: .aliases)
        stops = c.lenientList(String.self, forKey: .stops)
        detail = try? c.decodeIfPresent(String.self, forKey: .detail)
        codes = c.lenientList(String.self, forKey: .codes) ?? []
    }
}

func rankDestinations(_ all: [Destination], _ query: String, max: Int = 8) -> [Destination] {
    SearchRank.rank(all, query, max: max) {
        SearchRank.Key(kind: $0.kind, code: $0.code, label: $0.label, aliases: $0.aliases ?? [], codes: $0.codes)
    }
}

enum Target: Hashable {
    case plan
    case place(key: String)
    case code(String, label: String)
    case search(Trip)

    init(_ trip: Trip) {
        if trip.from != nil || trip.arriveBy != nil {
            self = .search(trip)
        } else {
            switch trip.to {
            case .place(let key): self = .place(key: key)
            case .code(let code, let label): self = .code(code, label: label)
            }
        }
    }

    var trip: Trip? {
        switch self {
        case .plan: nil
        case .place(let key): Trip(to: .place(key: key))
        case .code(let code, let label): Trip(to: .code(code, label: label))
        case .search(let trip): trip
        }
    }

    var isSearch: Bool { if case .search = self { true } else { false } }
}

enum TripEnd: Hashable {
    case place(key: String)
    case code(String, label: String)
}

struct Trip: Hashable {
    var to: TripEnd
    var from: TripEnd?
    var arriveBy: Date?
}

struct Campus: Decodable {
    struct Stop: Decodable, Hashable {
        let code: String
        let name: String
        let lat: Double?
        let lon: Double?
    }
    struct Residence: Decodable, Hashable {
        let code: String
        let name: String
        let stops: [String]
        let walkMin: Int
        var common: Bool?
    }
    let stops: [Stop]
    let residences: [Residence]

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        stops = try c.decode([Stop].self, forKey: .stops).sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        residences = (c.lenientList(Residence.self, forKey: .residences) ?? []).sorted {
            ($0.common == true) != ($1.common == true) ? $0.common == true : $0.name.localizedStandardCompare($1.name) == .orderedAscending
        }
    }
    enum CodingKeys: String, CodingKey { case stops, residences }

    func stopName(_ code: String) -> String { stops.first { $0.code == code }?.name ?? code }

    func nearest(lat: Double, lon: Double) -> Stop? {
        stops.filter { $0.lat != nil && $0.lon != nil }.min { a, b in
            func d(_ s: Stop) -> Double {
                let dLat = s.lat! - lat
                let dLon = (s.lon! - lon) * cos(lat * .pi / 180)
                return dLat * dLat + dLon * dLon
            }
            return d(a) < d(b)
        }
    }
}

struct Me: Decodable {
    let devices: Int?
    let needsReimport: Bool?
    let term: String?
}

struct NewAccount {
    let token: String
    let me: Me?
    let profile: [String: Any]?
    let version: String?

    init(_ data: Data) throws {
        struct R: Decodable {
            let token: String
            let me: Me?
            let profileVersion: String?
            enum CodingKeys: String, CodingKey { case token, me, profileVersion }
            init(from d: Decoder) throws {
                let c = try d.container(keyedBy: CodingKeys.self)
                token = try c.decode(String.self, forKey: .token)
                me = try? c.decodeIfPresent(Me.self, forKey: .me)
                profileVersion = try? c.decodeIfPresent(String.self, forKey: .profileVersion)
            }
        }
        let r = try JSONDecoder().decode(R.self, from: data)
        token = r.token
        me = r.me
        version = r.profileVersion
        profile = ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["profile"] as? [String: Any]
    }
}

func busName(_ svc: String, paid: Bool) -> String { paid ? "\(svc) ($)" : svc }

struct Device: Decodable, Identifiable, Hashable {
    let id: String
    let name: String?
    let platform: String?
    var watch: Bool? = nil
    var phone: String? = nil
    var installing: Bool? = nil
    var created: Double? = nil
    let lastSeen: Double?
    let current: Bool?
}

struct DayPlan: Decodable {
    struct Item: Decodable, Identifiable {
        struct Leave: Decodable {
            let at: String
            let svc: String?
            let stop: String?
            var paid: Bool? = nil
        }
        struct OnBus: Decodable {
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
        let onBus: OnBus?
        let removable: Bool?
        let choose: ChooseStop?
        var id: String { key }

        enum CodingKeys: String, CodingKey {
            case kind, key, label, title, line, status, fromName, startsAt, endsAt, leave, onBus, removable, choose
        }

        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            kind = try c.decode(String.self, forKey: .kind)
            key = try c.decode(String.self, forKey: .key)
            label = try c.decode(String.self, forKey: .label)
            title = try c.decode(String.self, forKey: .title)
            line = c.string(.line)
            status = try c.decode(String.self, forKey: .status)
            fromName = c.string(.fromName)
            startsAt = try c.decode(String.self, forKey: .startsAt)
            endsAt = c.string(.endsAt)
            leave = try? c.decodeIfPresent(Leave.self, forKey: .leave)
            onBus = try? c.decodeIfPresent(OnBus.self, forKey: .onBus)
            removable = c.bool(.removable)
            choose = try? c.decodeIfPresent(ChooseStop.self, forKey: .choose)
        }
    }

    var items: [Item]
    let date: String?
    var raw: Data? = nil
    var answeredAt: Date? = nil

    enum CodingKeys: String, CodingKey { case items, date }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        items = c.lenientList(Item.self, forKey: .items) ?? []
        date = try? c.decodeIfPresent(String.self, forKey: .date)
    }

    static func row(_ key: String, of raw: Data?) -> [String: Any]? {
        let day = raw.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
        return (day?["items"] as? [[String: Any]])?.first { $0["key"] as? String == key }
    }

    static func raw(_ raw: Data, with row: [String: Any], before next: String?) -> Data {
        guard var day = (try? JSONSerialization.jsonObject(with: raw)) as? [String: Any], var items = day["items"] as? [[String: Any]]
        else { return raw }
        items.insert(row, at: items.firstIndex { next != nil && $0["key"] as? String == next } ?? items.count)
        day["items"] = items
        return (try? JSONSerialization.data(withJSONObject: day)) ?? raw
    }

    static func raw(_ raw: Data, without isOut: (String, Bool) -> Bool) -> Data {
        guard var day = (try? JSONSerialization.jsonObject(with: raw)) as? [String: Any], let items = day["items"] as? [[String: Any]]
        else { return raw }
        let left = items.filter { !isOut($0["key"] as? String ?? "", $0["removable"] as? Bool == true) }
        guard left.count < items.count else { return raw }
        day["items"] = left
        return (try? JSONSerialization.data(withJSONObject: day)) ?? raw
    }
}

struct CardAction: Decodable, Hashable {
    let id: String
    let label: String
    let trip: String
}

struct PairMaker: Decodable {
    let name: String
    let paired: Bool
}

enum Quiet {
    enum Scope { case anon, signIn, app }

    static let maxS: TimeInterval = 300

    private static let lock = NSLock()
    nonisolated(unsafe) private static var untilDates: [Scope: Date] = [:]
    nonisolated(unsafe) private static var laterDate = Date.distantPast

    static func scope(_ path: String) -> Scope {
        if path == "/api/auth/anon" { return .anon }
        return path.hasPrefix("/api/pair") || path == "/api/me/pair-code" || path.hasPrefix("/api/auth/") ? .signIn : .app
    }

    static func until(_ scope: Scope) -> Date { lock.withLock { untilDates[scope] ?? .distantPast } }

    static func after(_ retryAfter: String?, scope: Scope, now: Date = Date()) {
        let s = retryAfterS(retryAfter, now: now) ?? 60
        lock.withLock { untilDates[scope] = now.addingTimeInterval(cap(s)) }
    }

    static func later(_ retryAfter: String?, now: Date = Date()) {
        guard let s = retryAfterS(retryAfter, now: now) else { return }
        lock.withLock { laterDate = now.addingTimeInterval(cap(s)) }
    }

    static func wait(now: Date = Date()) -> TimeInterval {
        max(until(.app).timeIntervalSince(now), lock.withLock { laterDate }.timeIntervalSince(now), 0)
    }

    static func cap(_ s: TimeInterval) -> TimeInterval { min(max(s, 1), maxS) }
}

enum Outdated {
    static let holdS: TimeInterval = 30 * 60

    private static let lock = NSLock()
    nonisolated(unsafe) private static var untilDate = Date.distantPast

    static var active: Bool { lock.withLock { Date() < untilDate } }

    static func mark(until end: Date = Date().addingTimeInterval(holdS)) { lock.withLock { untilDate = end } }

    static func gated(_ method: String, _ path: String) -> Bool {
        let p = path.split(separator: "?", maxSplits: 1).first.map(String.init) ?? path
        if method == "DELETE" && (p == "/api/me" || p == "/api/me/push") { return false }
        return p == "/api/me" || p.hasPrefix("/api/me/") || answers.contains(p)
    }

    private static let answers: Set<String> = [
        "/api/arrivals", "/api/buses", "/api/lines", "/api/line", "/api/campus",
    ]
}

func failureMessage(_ error: Error, otherwise: String = L("Couldn't reach terminus. Check your connection and try again.")) -> String {
    if let e = error as? ApiError { return e.message }
    if error is DecodingError { return L("terminus sent something this version can't read.") }
    return otherwise
}

struct Api {
    static let stableSite = "https://terminus.run"
    static let site = Bundle.main.object(forInfoDictionaryKey: "TerminusSite") as? String ?? stableSite
    static var siteHost: String { site.replacingOccurrences(of: "https://", with: "") }
    static let linkBase = site
    static var isBeta: Bool { site != stableSite }
    static let base = devOverride("TERMINUS_API_BASE") ?? Servers.current

    static func devOverride(_ name: String) -> String? {
        guard let value = ProcessInfo.processInfo.environment[name], !value.isEmpty else { return nil }
        #if DEBUG
            return value
        #else
            guard let host = URL(string: value)?.host?.lowercased(), host == "localhost" || host == "127.0.0.1" else { return nil }
            return value
        #endif
    }

    let token: String?

    static let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String

    static let client = "mac/\(version ?? "dev")"

    func pair(code: String, name: String, replacing: Bool) async throws -> String {
        struct R: Decodable {
            let token: String
            let activate: Bool?
        }
        let r: R = try await request("POST", "/api/pair", body: ["code": code, "name": name, "platform": "mac"])
        guard !replacing || r.activate == true else { throw URLError(.cannotParseResponse) }
        return r.token
    }

    func pairCheck(code: String) async throws -> PairMaker {
        try await request("POST", "/api/pair/check", body: ["code": code])
    }

    func next(_ target: Target, lat: Double?, lon: Double?, acc: Double? = nil) async throws -> NextAnswer {
        try await answer("GET", "/api/me/next", query: Self.nextQuery(target, lat: lat, lon: lon, acc: acc) + Self.h12)
    }

    static func nextQuery(_ target: Target, lat: Double?, lon: Double?, acc: Double?) -> [URLQueryItem] {
        guard let trip = target.trip else { return coords(lat, lon, acc) }
        var q: [URLQueryItem]
        switch trip.from {
        case nil: q = coords(lat, lon, acc)
        case .place(let key): q = [URLQueryItem(name: "fromPlace", value: key)]
        case .code(let code, _): q = [URLQueryItem(name: "from", value: code)]
        }
        switch trip.to {
        case .place(let key): q.append(URLQueryItem(name: "place", value: key))
        case .code(let code, _): q.append(URLQueryItem(name: "to", value: code))
        }
        if let by = trip.arriveBy {
            q.append(URLQueryItem(name: "arriveBy", value: String(Int((by.timeIntervalSince1970 * 1000).rounded()))))
        }
        return q
    }

    func signal(_ action: CardAction) async throws -> NextAnswer {
        let body: [String: Any] = ["kind": action.id, "trip": action.trip]
        return try await answer("POST", "/api/me/signal", query: Self.h12, json: try JSONSerialization.data(withJSONObject: body))
    }

    func step(trip: String, to: StepTarget?, lat: Double?, lon: Double?, acc: Double?) async throws -> NextAnswer {
        let body: [String: Any] = ["trip": trip, "to": to?.fields ?? NSNull()]
        return try await answer(
            "POST", "/api/me/step", query: Self.coords(lat, lon, acc) + Self.h12, json: try JSONSerialization.data(withJSONObject: body))
    }

    func report(reason: String?, note: String, contact: String = "", answer: Data?) async throws {
        try await feedback(
            kind: "wrong", note: note, contact: contact, reason: reason,
            context: answer.flatMap { try? JSONSerialization.jsonObject(with: $0) })
    }

    func profile() async throws -> Data {
        try await send("GET", "/api/me/profile")
    }

    func taggedProfile() async throws -> (Data, String?) { try await sendTagged("GET", "/api/me/profile") }

    func saveProfile(_ profile: Data, ifMatch: String?) async throws -> (Data, String?) {
        try await sendTagged("PUT", "/api/me/profile", json: profile, ifMatch: ifMatch)
    }

    @MainActor
    func place(_ lesson: Lesson, at stop: String) async throws -> Bool {
        let wire = ProfileWire(fetch: { _ in try await taggedProfile() }, save: { try await saveProfile($1, ifMatch: $2) })
        let landed = try await wire.land([{ $0.place(lesson, at: stop) }], on: nil, for: token ?? "")
        guard let landed else { throw CancellationError() }
        return landed.refused.isEmpty
    }

    @MainActor
    func changeProfile(_ change: @escaping (inout [String: Any]) -> Void) async throws -> [String: Any] {
        let mine = ProfileWire(fetch: { _ in try await taggedProfile() }, save: { try await saveProfile($1, ifMatch: $2) })
        return try await mine.change(for: token ?? "") { change(&$0.json) }.json
    }

    func previewImport(_ share: String) async throws -> ImportPreview {
        let asked = try JSONSerialization.data(withJSONObject: ["share": share])
        let (data, _) = try await sendTagged("POST", "/api/me/import/preview", query: Self.h12, json: asked)
        return try JSONDecoder().decode(ImportPreview.self, from: data)
    }

    func applyImport(_ share: String, review: String) async throws -> AppliedImport {
        let asked = try JSONSerialization.data(withJSONObject: ["share": share, "review": review])
        let (data, tag) = try await sendTagged("POST", "/api/me/import/apply", query: Self.h12, json: asked)
        return try AppliedImport(data, tag: tag)
    }

    func campusJSON(etag: String? = nil) async throws -> (Data, String?)? {
        do {
            return try await sendTagged("GET", "/api/campus", ifNoneMatch: etag)
        } catch let e as ApiError where e.status == 304 {
            return nil
        }
    }

    struct PairCode: Decodable {
        let code: String
        let issuedAt: Double?
    }

    func pairCode() async throws -> PairCode {
        try JSONDecoder().decode(PairCode.self, from: await send("POST", "/api/me/pair-code", json: Data("{}".utf8)))
    }

    func devices() async throws -> [Device] {
        struct R: Decodable { let devices: [Device] }
        return try JSONDecoder().decode(R.self, from: await send("GET", "/api/me/devices")).devices
    }

    func removeDevice(_ id: String) async throws {
        let safe = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        _ = try await send("DELETE", "/api/me/devices/\(safe)")
    }

    func day(lat: Double? = nil, lon: Double? = nil, acc: Double? = nil) async throws -> DayPlan {
        let data = try await send("GET", "/api/me/day", query: Self.coords(lat, lon, acc) + Self.h12)
        var day = try JSONDecoder().decode(DayPlan.self, from: data)
        day.raw = data
        day.answeredAt = ServerClock.now
        return day
    }

    func nearby(lat: Double?, lon: Double?, acc: Double? = nil) async throws -> NearbyReply {
        try await request("GET", "/api/me/nearby", query: Self.coords(lat, lon, acc) + [URLQueryItem(name: "stopped", value: "1")])
    }

    func anon(name: String) async throws -> NewAccount {
        try NewAccount(
            await send("POST", "/api/auth/anon", json: JSONSerialization.data(withJSONObject: ["name": name, "platform": "mac"])))
    }

    static func warmUp() async {
        guard let url = URL(string: base + "/favicon.svg") else { return }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
        req.httpMethod = "HEAD"
        _ = try? await URLSession.shared.data(for: req)
    }

    func activatePairing() async throws {
        let account: Me = try await request("GET", "/api/me", query: [URLQueryItem(name: "activate", value: "1")])
        guard let devices = account.devices, (1...5).contains(devices) else { throw URLError(.cannotParseResponse) }
    }

    func me() async throws -> Me {
        try JSONDecoder().decode(Me.self, from: await send("GET", "/api/me"))
    }

    func feedback(note: String, contact: String = "") async throws {
        try await feedback(kind: "other", note: note, contact: contact)
    }

    private func feedback(kind: String, note: String, contact: String, reason: String? = nil, context: Any? = nil) async throws {
        var body: [String: Any] = ["kind": kind, "note": note, "platform": "mac"]
        if !contact.isEmpty { body["contact"] = contact }
        if let reason { body["reason"] = reason }
        if let v = Api.version { body["appVersion"] = v }
        if let context { body["context"] = context }
        _ = try await send("POST", "/api/me/feedback", json: try JSONSerialization.data(withJSONObject: body))
    }

    func export() async throws -> Data {
        try await send("GET", "/api/me/export")
    }

    func deleteAccount() async throws {
        _ = try await send("DELETE", "/api/me")
    }

    func latestVersion() async throws -> String {
        struct R: Decodable { let version: String }
        let r: R = try await request("GET", "/download/latest.json")
        return r.version
    }

    func logout(replaced: Bool, discard: Bool = false) async throws {
        let query = replaced || discard ? [URLQueryItem(name: replaced ? "replaced" : "discard", value: "1")] : []
        _ = try await send("POST", "/api/auth/logout", query: query, json: Data("{}".utf8))
    }

    static func coords(_ lat: Double?, _ lon: Double?, _ acc: Double? = nil) -> [URLQueryItem] {
        guard let lat, let lon else { return [] }
        let f = { (v: Double) in String(format: "%.4f", locale: Locale(identifier: "en_US_POSIX"), v) }
        var q = [URLQueryItem(name: "lat", value: f(lat)), URLQueryItem(name: "lon", value: f(lon))]
        if let acc { q.append(URLQueryItem(name: "acc", value: String(Int(acc.rounded())))) }
        return q
    }

    private static var h12: [URLQueryItem] { usesHour12 ? [URLQueryItem(name: "h12", value: "1")] : [] }

    private func answer(_ method: String, _ path: String, query: [URLQueryItem], json: Data? = nil) async throws -> NextAnswer {
        let data = try await send(method, path, query: query, json: json)
        var answer = try JSONDecoder().decode(NextAnswer.self, from: data)
        answer.raw = data
        return answer
    }

    private func request<T: Decodable>(
        _ method: String, _ path: String, query: [URLQueryItem] = [], body: [String: String]? = nil
    ) async throws -> T {
        let json = try body.map { try JSONSerialization.data(withJSONObject: $0) }
        return try JSONDecoder().decode(T.self, from: try await send(method, path, query: query, json: json))
    }

    private func send(_ method: String, _ path: String, query: [URLQueryItem] = [], json: Data? = nil, ifMatch: String? = nil)
        async throws -> Data
    {
        try await sendTagged(method, path, query: query, json: json, ifMatch: ifMatch).0
    }

    private func sendTagged(
        _ method: String, _ path: String, query: [URLQueryItem] = [], json: Data? = nil, ifMatch: String? = nil, ifNoneMatch: String? = nil
    ) async throws -> (Data, String?) {
        let scope = Quiet.scope(path)
        if token != nil, Outdated.gated(method, path), Outdated.active {
            throw ApiError(status: 426, message: L("Update terminus to keep using it."))
        }
        let quietUntil = Quiet.until(scope)
        if Date() < quietUntil {
            throw ApiError(status: 429, message: L("terminus is busy. Try again in a minute."), retryAfter: quietUntil.timeIntervalSinceNow)
        }
        func urlRequest() -> URLRequest {
            var comps = URLComponents(string: Api.base + path)!
            if !query.isEmpty { comps.queryItems = query }
            var req = URLRequest(url: comps.url!, timeoutInterval: 10)
            req.httpMethod = method
            req.setValue("application/json", forHTTPHeaderField: "accept")
            req.setValue(Api.client, forHTTPHeaderField: "x-terminus-client")
            req.setValue(Lang.header, forHTTPHeaderField: "accept-language")
            if let token { req.setValue("Bearer \(token)", forHTTPHeaderField: "authorization") }
            if let ifMatch { req.setValue(ifMatch, forHTTPHeaderField: "if-match") }
            if let ifNoneMatch { req.setValue(ifNoneMatch, forHTTPHeaderField: "if-none-match") }
            if let json {
                req.setValue("application/json", forHTTPHeaderField: "content-type")
                req.httpBody = json
            }
            return req
        }
        let started = Date()
        func logged(_ status: Int?, _ error: Error?) {
            RequestLog.record(
                method, path, base: Api.base, status: status, tookMs: Int(Date().timeIntervalSince(started) * 1000), failure: error)
        }
        let source = Timings.Source()
        let began = Marks.now
        let data: Data
        let resp: URLResponse
        do {
            (data, resp) = try await URLSession.shared.data(for: urlRequest(), delegate: source)
        } catch {
            logged(nil, error)
            throw error
        }
        let http = resp as? HTTPURLResponse
        let status = http?.statusCode ?? 0
        logged(http?.statusCode, nil)
        if let http { ServerClock.observe(http) }
        Timings.answered(path, http, began: began, fromCache: source.wasCache)
        let retryAfter = http?.value(forHTTPHeaderField: "retry-after")
        if status == 429 { Quiet.after(retryAfter, scope: scope) }
        if status == 503 { Quiet.later(retryAfter) }
        if status == 426 { Outdated.mark() }
        guard (200..<300).contains(status) else {
            let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            let msg = o?["error"] as? String
            throw ApiError(
                status: status,
                message: status == 426
                    ? L("Update terminus to keep using it.") : msg.map(sentence) ?? L("Couldn't reach terminus. Try again in a moment."),
                missingPlaces: o?["missingPlaces"] as? [String] ?? [],
                preview: ImportPreview.held(in: o),
                retryAfter: retryAfterS(retryAfter)
            )
        }
        return (data, http?.value(forHTTPHeaderField: "etag"))
    }
}

extension ProfileWire {
    static let api = ProfileWire(
        fetch: { try await Api(token: $0).taggedProfile() },
        save: { try await Api(token: $0).saveProfile($1, ifMatch: $2) })
}

extension SaveTiming {
    @MainActor static var app: SaveTiming {
        let edited = Edited()
        return SaveTiming(began: { edited.at = Marks.now }, saved: { Marks.took(.profileSave, begun: edited.at) })
    }

    @MainActor private final class Edited {
        var at = Marks.now
    }
}
