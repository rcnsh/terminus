import Foundation

struct BoardRow: Decodable, Hashable, Sendable, StoppableRow {
    struct Later: Decodable, Hashable, Sendable {
        var etaS: Int
        var quality: String
        var eta: String?
        var at: String?
        enum CodingKeys: String, CodingKey { case etaS, quality, eta, at }
        init(etaS: Int, quality: String, eta: String?, at: String? = nil) {
            self.etaS = etaS
            self.quality = quality
            self.eta = eta
            self.at = at
        }
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            guard let e = c.lenientInt(forKey: .etaS) else {
                throw DecodingError.dataCorruptedError(forKey: .etaS, in: c, debugDescription: "no time")
            }
            etaS = e
            quality = c.string(.quality) ?? "live"
            eta = c.string(.eta)
            at = c.string(.at).flatMap { $0.isEmpty ? nil : $0 }
        }

        var etaText: String { eta ?? BusTimes.words(etaS, quality: quality) }
    }

    let svc: String
    var etaS: Int?
    var quality: String
    let color: String?
    let paid: Bool
    var later: [Later]
    let towards: [String]
    let via: [String]
    var crowd: String?
    var endsAt: String?
    let endsHere: Bool
    var running: Bool
    var stopped: String?
    var resumesAt: String?
    var offHours: [OffHours]
    var eta: String?
    var laterText: String?
    let toText: String?
    var at: String?
    var dest: String?
    var destPlace: String?
    let next: Bool
    var ends: Bool

    enum CodingKeys: String, CodingKey {
        case svc, etaS, quality, color, paid, later, towards, via, crowd, endsAt, running, stopped, resumesAt, offHours, eta, laterText,
            toText, at, dest, destPlace, next, ends
    }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        svc = try c.decode(String.self, forKey: .svc)
        etaS = c.lenientInt(forKey: .etaS)
        quality = c.string(.quality) ?? "unknown"
        color = c.string(.color).flatMap { $0.isEmpty ? nil : $0 }
        paid = c.bool(.paid) ?? false
        later = c.lenientList(Later.self, forKey: .later) ?? []
        let to = c.lenientList(String.self, forKey: .towards)
        towards = (to ?? []).filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
        endsHere = to.map { $0.allSatisfy { $0.trimmingCharacters(in: .whitespaces).isEmpty } } ?? false
        via = (c.lenientList(String.self, forKey: .via) ?? []).filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
        crowd = c.string(.crowd).flatMap { ["low", "medium", "high"].contains($0) ? $0 : nil }
        endsAt = c.string(.endsAt)
        running = c.bool(.running) ?? true
        stopped = c.string(.stopped).flatMap { ["ended", "notYet", "noService"].contains($0) ? $0 : nil }
        resumesAt = c.string(.resumesAt)
        offHours = c.lenientList(OffHours.self, forKey: .offHours) ?? []
        eta = c.string(.eta).flatMap { $0.isEmpty ? nil : $0 }
        laterText = c.string(.laterText).flatMap { $0.isEmpty ? nil : $0 }
        toText = c.string(.toText).flatMap { $0.isEmpty ? nil : $0 }
        at = c.string(.at).flatMap { $0.isEmpty ? nil : $0 }
        dest = c.string(.dest).flatMap { $0.isEmpty ? nil : $0 }
        destPlace = c.string(.destPlace).flatMap { $0.isEmpty ? nil : $0 }
        next = c.bool(.next) ?? false
        ends = c.bool(.ends) ?? false
    }

    var endsNow: Bool { ends && etaS != nil }

    mutating func run(until: String?) { endsAt = until }

    mutating func close(until: String?) {
        running = false
        stopped = "ended"
        quality = "unknown"
        resumesAt = until
        endsAt = nil
        etaS = nil
        eta = nil
        later = []
        laterText = nil
        at = nil
        crowd = nil
        ends = false
    }

    var etaText: String? { eta ?? etaS.map { BusTimes.words($0, quality: quality) } }

    var thenText: String? {
        if let laterText { return laterText }
        let mins = later.sorted { $0.etaS < $1.etaS }.prefix(2).map {
            let min = "\(BusTimes.minutes($0.etaS))"
            return ["scheduled", "stale"].contains($0.quality) ? L("~%@", min) : min
        }
        return mins.isEmpty ? nil : L("then %@ min", mins.joined(separator: L(", ")))
    }
}

struct NearbyStop: Decodable, Identifiable, Sendable {
    struct Stop: Decodable, Sendable {
        let code: String
        let name: String
        let longName: String?
    }
    let stop: Stop
    var walkS: Int?
    var available: Bool
    var board: [BoardRow]
    let opposite: String?
    let oppositeAcross: Bool
    let oppositeName: String?
    let viaText: String?
    var starts: Starts?
    var id: String { stop.code }

    enum CodingKeys: String, CodingKey { case stop, walkS, available, board, opposite, oppositeAcross, oppositeName, viaText, starts }

    func aged(got: Date?, now: Date, old: TimeInterval = BusTimes.oldS) -> NearbyStop {
        guard let got else { return self }
        var s = self
        s.board = board.map { BusTimes.aged($0, got: got, now: now, old: old) }
        return s
    }

    init(placeholder code: String, name: String) {
        stop = Stop(code: code, name: name, longName: nil)
        walkS = nil
        available = true
        board = []
        opposite = nil
        oppositeAcross = true
        oppositeName = nil
        viaText = nil
    }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        stop = try c.decode(Stop.self, forKey: .stop)
        walkS = c.lenientInt(forKey: .walkS)
        available = c.bool(.available) ?? true
        board = c.lenientList(BoardRow.self, forKey: .board) ?? []
        opposite = c.string(.opposite).flatMap { $0.isEmpty ? nil : $0 }
        oppositeAcross = c.bool(.oppositeAcross) ?? true
        oppositeName = c.string(.oppositeName)
        viaText = c.string(.viaText).flatMap { $0.isEmpty ? nil : $0 }
        starts = try? c.decodeIfPresent(Starts.self, forKey: .starts)
    }
}

struct Board: Sendable, Equatable {
    let code: String
    let name: String
    let opposite: String?
    let oppositeAcross: Bool
    let oppositeName: String?
    let available: Bool
    var rows: [BoardRow]
    let asOf: Date?
    var got: Date? = nil
    var starts: Starts? = nil

    func aged(_ now: Date) -> Board {
        guard let got else { return self }
        var b = self
        b.rows = rows.map { BusTimes.aged($0, got: got, now: now) }
        return b
    }
}

extension Board: Decodable {
    private struct StopJSON: Decodable {
        let code: String
        let name: String?
        let longName: String?
        let opposite: String?
        let oppositeAcross: Bool?
        let oppositeName: String?
    }
    enum CodingKeys: String, CodingKey { case stop, available, board, asOf, starts }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        let s = try c.decode(StopJSON.self, forKey: .stop)
        code = s.code
        name = [s.longName, s.name].compactMap { $0 }.first { !$0.isEmpty } ?? s.code
        opposite = s.opposite.flatMap { $0.isEmpty ? nil : $0 }
        oppositeAcross = s.oppositeAcross ?? true
        oppositeName = s.oppositeName.flatMap { $0.isEmpty ? nil : $0 }
        available = c.bool(.available) ?? true
        rows = c.lenientList(BoardRow.self, forKey: .board) ?? []
        asOf = c.string(.asOf).flatMap(parseISODate)
        starts = try? c.decodeIfPresent(Starts.self, forKey: .starts)
    }
}

struct Line: Decodable, Sendable {
    struct Stop: Decodable, Sendable {
        let code: String
        let name: String
        let services: [String]
        enum CodingKeys: String, CodingKey { case code, name, longName, services }
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            code = try c.decode(String.self, forKey: .code)
            name = Self.named(code, name: c.string(.name), longName: c.string(.longName))
            services = c.lenientList(String.self, forKey: .services) ?? []
        }
        static func named(_ code: String, name: String?, longName: String?) -> String {
            [longName, name].compactMap { $0 }.first { !$0.isEmpty } ?? code
        }
    }
    struct Bus: Decodable, Identifiable, Sendable {
        let id: String
        let plate: String?
        let crowd: String?
        let at: Int?
        let after: Int?
    }
    struct Here: Decodable, Sendable {
        let code: String
        let index: Int
        var row: BoardRow?
    }

    let svc: String
    let color: String?
    var endsAt: String?
    let stops: [Stop]
    var buses: [Bus]
    var here: Here?
    var available: Bool
    let asOf: Date?
    var running: Bool
    var stopped: String?
    var resumesAt: String?
    var quality: String?
    var out: LineCount?
    let offHours: [OffHours]
    var got: Date? = nil

    enum CodingKeys: String, CodingKey {
        case svc, color, endsAt, stops, buses
        case here = "stop"
        case available, asOf, running, stopped, resumesAt, quality, out, offHours
    }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        svc = try c.decode(String.self, forKey: .svc)
        color = c.string(.color)
        endsAt = c.string(.endsAt)
        stops = c.lenientList(Stop.self, forKey: .stops) ?? []
        let n = stops.count
        buses = (c.lenientList(Bus.self, forKey: .buses) ?? []).map {
            Bus(
                id: $0.id, plate: $0.plate.flatMap { $0.isEmpty ? nil : $0 }, crowd: $0.crowd,
                at: $0.at.flatMap { $0 >= 0 && $0 < n ? $0 : nil }, after: $0.after.flatMap { $0 >= 0 && $0 < n ? $0 : nil })
        }
        here = (try? c.decodeIfPresent(Here.self, forKey: .here)).flatMap { $0 }.flatMap { $0.index >= 0 && $0.index < n ? $0 : nil }
        available = c.bool(.available) ?? true
        asOf = c.string(.asOf).flatMap(parseISODate)
        running = c.bool(.running) ?? true
        stopped = c.string(.stopped)
        resumesAt = c.string(.resumesAt)
        quality = c.string(.quality)
        out = (try? c.decodeIfPresent(LineCount.self, forKey: .out)).flatMap { $0 }
        offHours = c.lenientList(OffHours.self, forKey: .offHours) ?? []
    }

    private var isDueHere: Bool { quality == "live" || quality == "stale" }

    var placesBuses: Bool { available && !isDueHere && (quality != "unknown" || out != nil) }

    var hasStopped: Bool { !running && !isDueHere }

    func whyStopped(now: Date) -> Stopped? {
        Stopped.of(running: !hasStopped, why: stopped, resumesAt: resumesAt, now: now, quality: quality)
    }

    private static let placesLostS: TimeInterval = 5 * 60

    func aged(_ now: Date) -> Line {
        guard let got else { return self }
        var l = self
        let row = here?.row.map { BusTimes.aged($0, got: got, now: now) }
        l.here?.row = row
        if quality != "ended", now.timeIntervalSince(min(got, asOf ?? got)) > Self.placesLostS {
            l.buses = []
            l.available = false
        }
        let hours = offHours.isEmpty ? endsAt.map { [OffHours(from: $0, until: nil)] } ?? [] : offHours
        let i = l.buses.isEmpty ? hours.lastIndex { $0.began(by: now) } ?? -1 : -1
        let closed = i > (running ? -1 : 0)
        let next = closed ? hours[i].until : resumesAt
        let resumes = next.flatMap(parseISODate)
        if let resumes, resumes <= now {
            l.running = true
            l.stopped = nil
            l.resumesAt = nil
            l.quality = nil
            l.available = false
            l.endsAt = i + 1 < hours.count ? hours[i + 1].from : nil
            return l
        }
        guard closed || isDueHere else {
            l.stopped = BusTimes.whyStopped(stopped, resumes: resumes, got: got, now: now)
            return l
        }
        l.running = false
        if let row, row.etaS != nil, row.quality == "live" || row.quality == "stale" {
            l.quality = row.quality
            return l
        }
        l.stopped = BusTimes.whyStopped(closed ? "ended" : stopped ?? "ended", resumes: resumes, got: got, now: now)
        l.resumesAt = next
        l.quality = "unknown"
        l.out = nil
        if row?.running == true {
            l.here?.row?.etaS = nil
            l.here?.row?.eta = nil
            l.here?.row?.quality = "unknown"
            l.here?.row?.later = []
            l.here?.row?.laterText = nil
        }
        return l
    }
}

enum BusTimes {
    static let arrivingS = 45
    static let refreshS: TimeInterval = 15
    private static let countedFromS: TimeInterval = 2 * refreshS
    static let oldS = countedFromS

    static func whyStopped(_ why: String?, resumes: Date?, got: Date, now: Date) -> String? {
        let cal = Calendar.campus
        guard why != nil, got < cal.startOfDay(for: now) else { return why }
        return resumes.map { cal.isDate($0, inSameDayAs: now) } == true ? "notYet" : "noService"
    }

    static func aged(_ raw: BoardRow, got: Date, now: Date, old oldS: TimeInterval = BusTimes.oldS) -> BoardRow {
        let r = raw.byHours(now)
        let age = now.timeIntervalSince(got)
        let old = age > oldS
        var out = r
        if !r.running {
            if let at = r.resumes, at <= now {
                out.running = true
                out.quality = old ? "unknown" : "scheduled"
            } else {
                out.stopped = whyStopped(r.stopped, resumes: r.resumes, got: got, now: now)
            }
            return out
        }
        guard old || (age > countedFromS && r.etaS != nil) else { return r }
        let s = Int(age)
        func aged(_ quality: String) -> String { old && quality == "live" ? "stale" : quality }
        out.eta = nil
        out.laterText = nil
        out.later = r.later.map { BoardRow.Later(etaS: $0.etaS - s, quality: aged($0.quality), eta: nil, at: $0.at) }
            .filter { $0.etaS > 0 }.sorted { $0.etaS < $1.etaS }
        if let eta = r.etaS, eta - s > (r.quality == "live" && oldS > countedFromS && TimeInterval(eta) <= oldS ? 0 : -60) {
            out.etaS = max(0, eta - s)
            out.quality = aged(r.quality)
            return out
        }
        let next = out.later.isEmpty ? nil : out.later.removeFirst()
        out.etaS = next?.etaS
        out.quality = next?.quality ?? (old ? "unknown" : "scheduled")
        out.at = next?.at
        out.crowd = nil
        out.ends = false
        return out
    }

    static func words(_ etaS: Int, quality: String) -> String {
        let m = "\(minutes(etaS))"
        guard quality == "live" else { return L("~%@ min", m) }
        return etaS < arrivingS ? L("Arriving") : L("%@ min", m)
    }

    static func minutes(_ etaS: Int) -> Int { max(1, (etaS + 30) / 60) }
}

struct Stopped: Equatable {
    struct Back: Equatable {
        let at: Date
        let today: Bool
        let tomorrow: Bool
    }
    let why: String
    let back: Back?

    static func of(running: Bool, why: String?, resumesAt: String?, now: Date, quality: String? = nil) -> Stopped? {
        guard !running else { return nil }
        let cal = Calendar.campus
        let back = resumesAt.flatMap(parseISODate).flatMap { at -> Back? in
            guard at > now else { return nil }
            let days = cal.dateComponents([.day], from: cal.startOfDay(for: now), to: cal.startOfDay(for: at)).day ?? 0
            return Back(at: at, today: days <= 0, tomorrow: days == 1)
        }
        return Stopped(why: quality == "unknown" ? "unknown" : why ?? "ended", back: back)
    }

    var lines: (String, String?) {
        let first =
            switch why {
            case "notYet": L("Not running yet")
            case "noService": L("No service today")
            case "unknown": L("No live times")
            default: L("Stopped for today")
            }
        guard let b = back else { return (first, nil) }
        let t = campusTime(b.at)
        if b.today { return (first, L("Starts at %@", t)) }
        if b.tomorrow { return (first, L("Back tomorrow at %@", t)) }
        let f = DateFormatter()
        f.locale = Lang.locale
        f.timeZone = .campus
        f.setLocalizedDateFormatFromTemplate("EEEE")
        return (first, L("Back %@ at %@", f.string(from: b.at), t))
    }
}

struct Destination: Decodable, Hashable, Sendable {
    let code: String
    let label: String
    let stopCode: String
    let kind: String
    let walkM: Int?
    let aliases: [String]
    let stops: [String]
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
        aliases = c.lenientList(String.self, forKey: .aliases) ?? []
        stops = c.lenientList(String.self, forKey: .stops) ?? []
        detail = c.string(.detail)
        codes = c.lenientList(String.self, forKey: .codes) ?? []
    }
}

func rankDestinations(_ all: [Destination], _ query: String, max: Int = 8) -> [Destination] {
    SearchRank.rank(all, query, max: max) {
        SearchRank.Key(kind: $0.kind, code: $0.code, label: $0.label, aliases: $0.aliases, codes: $0.codes)
    }
}

struct Campus: Decodable, Sendable {
    struct Stop: Decodable, Hashable, Sendable {
        let code: String
        let name: String
        let longName: String?
        let lat: Double?
        let lon: Double?
        let services: [String]
        enum CodingKeys: String, CodingKey { case code, name, longName, lat, lon, services }
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            code = try c.decode(String.self, forKey: .code)
            name = c.string(.name) ?? code
            longName = c.string(.longName)
            lat = try? c.decodeIfPresent(Double.self, forKey: .lat)
            lon = try? c.decodeIfPresent(Double.self, forKey: .lon)
            services = c.lenientList(String.self, forKey: .services) ?? []
        }
        var fullName: String { longName.flatMap { $0.isEmpty ? nil : $0 } ?? name }
    }
    struct Residence: Decodable, Hashable, Sendable {
        let code: String
        let name: String
        let stops: [String]
        let walkMin: Int
        let common: Bool?
    }
    struct Route: Decodable, Sendable { let color: String? }
    let stops: [Stop]
    let residences: [Residence]
    let destinations: [Destination]
    let routes: [String: Route]

    enum CodingKeys: String, CodingKey { case stops, residences, destinations, routes }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        stops = (c.lenientList(Stop.self, forKey: .stops) ?? []).sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        residences = (c.lenientList(Residence.self, forKey: .residences) ?? []).sorted {
            ($0.common == true) != ($1.common == true) ? $0.common == true : $0.name.localizedStandardCompare($1.name) == .orderedAscending
        }
        destinations = c.lenientList(Destination.self, forKey: .destinations) ?? []
        routes = (try? c.decodeIfPresent([String: Route].self, forKey: .routes)) ?? [:]
    }

    func stopName(_ code: String) -> String { stops.first { $0.code == code }?.name ?? code }
    func stop(_ code: String) -> Stop? { stops.first { $0.code == code } }
    func color(_ svc: String) -> String? { routes[svc]?.color }
    var services: [String] { routes.keys.sorted() }
}
