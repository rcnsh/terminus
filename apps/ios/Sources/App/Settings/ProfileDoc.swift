import Foundation

struct ProfileDoc: @unchecked Sendable {
    var json: [String: Any]

    init(_ json: [String: Any]) { self.json = json }

    init?(data: Data) {
        guard let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        json = o
    }

    var data: Data { (try? JSONSerialization.data(withJSONObject: json)) ?? Data("{}".utf8) }

    typealias Change = (inout ProfileDoc) -> Void

    struct Refusals: OptionSet, Sendable {
        let rawValue: Int
        static let classChanged = Refusals(rawValue: 1)
        static let favouritesFull = Refusals(rawValue: 2)
    }

    private(set) var refused: Refusals = []

    func after(_ changes: [Change]) -> ProfileDoc {
        var next = self
        next.refused = []
        for change in changes { change(&next) }
        return next
    }

    struct Limits: Equatable {
        var homeStops = 3
        var label = 60
        var places = 12
        var placeLabel = 24
        var homeWalkMin = 0...30
    }

    var limits: Limits {
        var l = Limits()
        guard let o = json["limits"] as? [String: Any] else { return l }
        func n(_ key: String, _ fallback: Int) -> Int { (o[key] as? Int).flatMap { $0 > 0 ? $0 : nil } ?? fallback }
        l.homeStops = n("homeStops", l.homeStops)
        l.label = n("label", l.label)
        l.places = n("places", l.places)
        l.placeLabel = n("placeLabel", l.placeLabel)
        if let w = o["homeWalkMin"] as? [String: Any] {
            let lo = w["min"] as? Int ?? 0
            let hi = w["max"] as? Int ?? 30
            if hi >= lo { l.homeWalkMin = lo...hi }
        }
        return l
    }

    private var home: [String: Any]? { json["home"] as? [String: Any] }

    var homeStops: [String] { home?["stops"] as? [String] ?? [] }

    private var residenceCode: String? { home?["residence"] as? String }

    func residence(in campus: Campus) -> Campus.Residence? {
        campus.residences.first { $0.code == residenceCode }
    }

    mutating func setHomeStops(_ stops: [String]) { setHome(stops, residence: nil) }

    mutating func setFirstHomeStop(_ code: String) {
        setHomeStops((code.isEmpty ? [] : [code]) + (residenceCode == nil ? homeStops.dropFirst() : []))
    }

    mutating func setResidence(_ r: Campus.Residence) {
        setHome(r.stops, residence: r.code)
        homeWalkMin = r.walkMin
    }

    func livesIn(_ r: Campus.Residence) -> Bool {
        let there = after([{ $0.setResidence(r) }])
        return there.same("home", as: self) && same("home", as: there)
    }

    private mutating func setHome(_ stops: [String], residence: String?) {
        var unique: [String] = []
        for s in stops where !unique.contains(s) { unique.append(s) }
        let code: Any = residence ?? NSNull()
        json["home"] = unique.isEmpty ? NSNull() : ["stops": Array(unique.prefix(limits.homeStops)), "residence": code]
    }

    var lang: String {
        get { json["lang"] as? String ?? "auto" }
        set { json["lang"] = newValue }
    }

    var clock: String {
        get { json["clock"] as? String ?? "auto" }
        set { json["clock"] = newValue }
    }

    var homeWalkMin: Int {
        get { json["homeWalkMin"] as? Int ?? 5 }
        set { json["homeWalkMin"] = min(max(newValue, limits.homeWalkMin.lowerBound), limits.homeWalkMin.upperBound) }
    }

    var walkPace: String {
        get { json["walkPace"] as? String ?? "normal" }
        set { json["walkPace"] = newValue }
    }

    var preferBus: Bool {
        get { json["preferBus"] as? Bool ?? true }
        set { json["preferBus"] = newValue }
    }

    var publicBuses: Bool {
        get { json["publicBuses"] as? Bool ?? false }
        set { json["publicBuses"] = newValue }
    }

    var gapHours: Double {
        get { (json["gapHours"] as? NSNumber)?.doubleValue ?? 2 }
        set { json["gapHours"] = min(max(newValue, 0.5), 12) }
    }

    var dayStartMin: Int {
        get { json["dayStartMin"] as? Int ?? 6 * 60 }
        set { json["dayStartMin"] = newValue }
    }

    var dayEndMin: Int {
        get { json["dayEndMin"] as? Int ?? 18 * 60 }
        set { json["dayEndMin"] = newValue }
    }

    var share: String? { (json["share"] as? String).flatMap { $0.isEmpty ? nil : $0 } }

    var trips: [ProfileTrip] { list("trips").map(ProfileTrip.init) }
    var manual: [ProfileTrip] { list("manual").map(ProfileTrip.init) }

    var unplaced: [Unplaced] { list("unresolved").compactMap { Unplaced($0) } }

    var skippedClasses: [Unplaced] { list("unresolved").compactMap { Unplaced($0, skipped: true) } }

    mutating func restore(_ u: Unplaced) {
        var rows = list("unresolved")
        guard let i = rows.firstIndex(where: { Unplaced($0, skipped: true) == u }) else { return refused.formUnion(.classChanged) }
        rows[i].removeValue(forKey: "skipped")
        json["unresolved"] = rows
    }

    mutating func resolve(_ u: Unplaced, to: String?) {
        var rows = list("unresolved")
        guard let index = rows.firstIndex(where: { Unplaced($0) == u }) else { return refused.formUnion(.classChanged) }
        if let to {
            let row = rows.remove(at: index)
            let room =
                u.venue.uppercased().hasPrefix("E-HYBRID") ? u.venue : u.venue.split(separator: "-").first.map(String.init) ?? u.venue
            var trip = ProfileTrip(
                day: u.day, arriveByMin: u.arriveByMin, endMin: u.endMin, to: to, label: "\(u.module) @ \(room)", venue: u.venue
            ).json
            trip["weeks"] = row["weeks"]
            json["trips"] = list("trips") + [trip]
        } else {
            rows[index]["skipped"] = true
        }
        json["unresolved"] = rows
    }

    mutating func place(_ lesson: Lesson, at stop: String) {
        guard let row = unplaced.first(where: { $0.lesson == lesson }) else { return refused.formUnion(.classChanged) }
        resolve(row, to: stop)
    }

    var classes: [ClassEntry] {
        let all =
            trips.enumerated().map { ClassEntry(imported: true, index: $0.offset, trip: $0.element) }
            + manual.enumerated().map { ClassEntry(imported: false, index: $0.offset, trip: $0.element) }
        return all.sorted {
            let a = weekOrder($0.trip.day)
            let b = weekOrder($1.trip.day)
            return a != b ? a < b : $0.trip.arriveByMin < $1.trip.arriveByMin
        }
    }

    mutating func addManual(_ t: ProfileTrip) {
        json["manual"] = list("manual") + [t.json]
    }

    mutating func setClassStop(_ c: ClassEntry, to: String) {
        var l = list(c.list)
        guard let i = Self.find(c, in: l) ?? Self.find(c, in: l, atAnyStop: true) else { return refused.formUnion(.classChanged) }
        l[i]["to"] = to
        if c.imported { l[i]["chosenStop"] = true }
        json[c.list] = l
    }

    mutating func removeClass(_ c: ClassEntry, among shown: [ClassEntry]) {
        var l = list(c.list)
        if let i = Self.find(c, in: l) {
            l.remove(at: i)
            json[c.list] = l
            return
        }
        for other in shown where other.list == c.list && other.index != c.index {
            if let i = Self.find(other, in: l) ?? Self.find(other, in: l, atAnyStop: true) { l.remove(at: i) }
        }
        if l.contains(where: { c.trip.sameSlot(as: ProfileTrip($0)) }) { refused.formUnion(.classChanged) }
    }

    private static func find(_ c: ClassEntry, in l: [[String: Any]], atAnyStop: Bool = false) -> Int? {
        func same(_ o: [String: Any]) -> Bool {
            var t = ProfileTrip(o)
            if atAnyStop {
                t.to = c.trip.to
                t.chosenStop = c.trip.chosenStop
            }
            return t == c.trip
        }
        if l.indices.contains(c.index), same(l[c.index]) { return c.index }
        return l.firstIndex(where: same)
    }

    var places: [SavedPlace] {
        list("places").compactMap { p in
            guard let key = p["key"] as? String, let label = p["label"] as? String, let to = p["to"] as? String else { return nil }
            return SavedPlace(key: key, label: label, to: to)
        }
    }

    func place(at code: String) -> SavedPlace? { places.first { $0.to == code } }

    mutating func addPlace(label: String, to: String) {
        guard place(at: to) == nil else { return }
        guard list("places").count < limits.places else { return refused.formUnion(.favouritesFull) }
        let name = clippedUTF16(label.trimmingCharacters(in: .whitespaces), limits.placeLabel)
        let p: [String: Any] = ["key": placeKey(name, taken: places.map(\.key)), "label": name, "to": to]
        json["places"] = list("places") + [p]
    }

    mutating func removePlace(key: String) -> RemovedPlace? {
        let all = list("places")
        guard let i = all.firstIndex(where: { $0["key"] as? String == key }) else { return nil }
        var rest = all
        rest.remove(at: i)
        json["places"] = rest
        let usual = list("usual")
        if json["usual"] != nil { json["usual"] = usual.filter { $0["place"] as? String != key } }
        return RemovedPlace(index: i, place: all[i], usual: usual.filter { $0["place"] as? String == key })
    }

    mutating func restorePlace(_ r: RemovedPlace) {
        let now = places
        guard let to = r.place["to"] as? String, let key = r.place["key"] as? String, place(at: to) == nil else { return }
        guard now.count < limits.places else { return refused.formUnion(.favouritesFull) }
        var all = list("places")
        var restored = r.place
        let taken = now.map(\.key)
        let restoredKey = taken.contains(key) ? placeKey(r.label, taken: taken) : key
        restored["key"] = restoredKey
        all.insert(restored, at: min(r.index, all.count))
        json["places"] = all
        if !r.usual.isEmpty { json["usual"] = list("usual") + r.usual.map { $0.merging(["place": restoredKey]) { $1 } } }
    }

    var usual: [UsualTime] {
        list("usual").compactMap { u in
            guard let place = u["place"] as? String, let day = u["day"] as? Int, let at = u["atMin"] as? Int else { return nil }
            return UsualTime(place: place, day: day, atMin: at)
        }
    }

    mutating func removeUsual(_ u: UsualTime) {
        json["usual"] = list("usual").filter {
            !($0["place"] as? String == u.place && $0["day"] as? Int == u.day && $0["atMin"] as? Int == u.atMin)
        }
    }

    func holds(_ sent: ProfileDoc, now: Date = ServerClock.now) -> Bool {
        let today = OfflineDay.sgtDate(now)
        let (kept, wanted) = (withoutOnce(before: today), sent.withoutOnce(before: today))
        return wanted.json.keys.allSatisfy { $0 == "limits" || kept.same($0, as: wanted) }
    }

    private func withoutOnce(before today: String) -> ProfileDoc {
        guard json["once"] != nil else { return self }
        var rest = self
        rest.json["once"] = list("once").filter { ($0["date"] as? String).map { $0 >= today } ?? true }
        return rest
    }

    func same(_ key: String, as other: ProfileDoc, countingRepeats: Bool = true) -> Bool {
        let residenceIsTheServers = key == "home" && other.residenceCode == nil
        func tidy(_ p: ProfileDoc) -> NSObject {
            Self.tidied(residenceIsTheServers ? p.home?.filter { $0.key != "residence" } : p.json[key], key, countingRepeats)
        }
        return tidy(self) == tidy(other)
    }

    private static let sortedByTheServer: Set<String> = ["trips", "manual", "usual", "once"]
    private static let chosenOneByOne = sortedByTheServer.union(["places"])
    private static let cutByTheServer = ["trips.venue": 40, "manual.venue": 40]

    private static func tidied(_ value: Any?, _ key: String, _ countingRepeats: Bool) -> NSObject {
        switch value {
        case let text as String:
            return asKept(text.utf16.prefix(cutByTheServer[key] ?? .max)) as NSString
        case let fields as [String: Any]:
            return Dictionary(uniqueKeysWithValues: fields.map { ($0, tidied($1, "\(key).\($0)", countingRepeats)) })
                .filter { $0.value != "" as NSString } as NSDictionary
        case let items as [Any]:
            let tidy = items.map { tidied($0, key, countingRepeats) }
            if !countingRepeats, chosenOneByOne.contains(key) { return NSSet(array: tidy) }
            guard sortedByTheServer.contains(key) else { return tidy as NSArray }
            return NSCountedSet(array: tidy)
        case let number as NSNumber: return number
        default: return "" as NSString
        }
    }

    static func asKept(_ units: some Sequence<UInt16>) -> String {
        wholeCharacters(units).split(whereSeparator: isGap).map { String(String.UnicodeScalarView($0)) }.joined(separator: " ")
    }

    private static func wholeCharacters(_ units: some Sequence<UInt16>) -> [Unicode.Scalar] {
        var rest = units.makeIterator()
        var decoder = UTF16()
        var whole: [Unicode.Scalar] = []
        while true {
            switch decoder.decode(&rest) {
            case .scalarValue(let c): whole.append(c)
            case .error: continue
            case .emptyInput: return whole
            }
        }
    }

    private static func isGap(_ c: Unicode.Scalar) -> Bool {
        c.value < 0x20 || c.value == 0x7F || c.value == 0xFEFF || (c.properties.isWhitespace && c.value != 0x85)
    }

    private func list(_ key: String) -> [[String: Any]] { json[key] as? [[String: Any]] ?? [] }
}

struct ProfileTrip: Hashable, Sendable {
    var day: Int
    var arriveByMin: Int
    var endMin: Int?
    var to: String
    var label: String
    var venue: String
    var weeks: [Int]?
    var chosenStop = false
    var weekRule: Data?

    var json: [String: Any] {
        var o: [String: Any] = ["day": day, "arriveByMin": arriveByMin, "to": to, "label": label, "venue": venue]
        if let endMin { o["endMin"] = endMin }
        if let weeks { o["weeks"] = weeks }
        if let weekRule { o["weeks"] = try? JSONSerialization.jsonObject(with: weekRule) }
        if chosenStop { o["chosenStop"] = true }
        return o
    }

    func sameSlot(as other: ProfileTrip) -> Bool {
        day == other.day && arriveByMin == other.arriveByMin && label == other.label
    }
}

extension ProfileTrip {
    init(_ o: [String: Any]) {
        day = o["day"] as? Int ?? 1
        arriveByMin = o["arriveByMin"] as? Int ?? 0
        endMin = o["endMin"] as? Int
        to = o["to"] as? String ?? ""
        label = o["label"] as? String ?? ""
        venue = o["venue"] as? String ?? ""
        weeks = o["weeks"] as? [Int]
        chosenStop = o["chosenStop"] as? Bool ?? false
        if let rule = o["weeks"] as? [String: Any] {
            weekRule = try? JSONSerialization.data(withJSONObject: rule, options: .sortedKeys)
        }
    }
}

struct Unplaced: Hashable, Identifiable, Sendable {
    let module: String
    let venue: String
    let day: Int
    let arriveByMin: Int
    let endMin: Int?
    let offCampus: Bool
    var id: Self { self }
    var lesson: Lesson { Lesson(module: module, venue: venue, day: day, arriveByMin: arriveByMin, endMin: endMin) }

    init?(_ row: [String: Any], skipped: Bool = false) {
        guard (row["skipped"] as? Bool ?? false) == skipped, let module = row["module"] as? String, let venue = row["venue"] as? String,
            let day = row["day"] as? Int, let start = row["arriveByMin"] as? Int
        else { return nil }
        self.module = module
        self.venue = venue
        self.day = day
        arriveByMin = start
        endMin = row["endMin"] as? Int
        offCampus = row["offCampus"] as? Bool ?? false
    }
}

func unplacedCount(_ n: Int) -> String {
    n == 1 ? L("1 class needs a stop") : L("%@ classes need a stop", "\(n)")
}

struct ClassEntry: Identifiable, Hashable, Sendable {
    let imported: Bool
    let index: Int
    let trip: ProfileTrip
    var id: String { "\(imported ? "t" : "m")\(index)" }
    var list: String { imported ? "trips" : "manual" }
}

struct SavedPlace: Hashable, Identifiable, Sendable {
    let key: String
    let label: String
    let to: String
    var id: String { key }
}

struct UsualTime: Hashable, Sendable {
    let place: String
    let day: Int
    let atMin: Int
}

struct RemovedPlace: @unchecked Sendable {
    let index: Int
    let place: [String: Any]
    let usual: [[String: Any]]
    var label: String { place["label"] as? String ?? "" }
}

func clippedUTF16(_ s: String, _ limit: Int) -> String {
    guard s.utf16.count > limit else { return s }
    var n = 0
    return String(
        s.prefix { c in
            n += c.utf16.count
            return n <= limit
        })
}

func placeKey(_ label: String, taken: [String]) -> String {
    let slug = label.lowercased()
        .replacingOccurrences(of: "[^a-z0-9]+", with: "-", options: .regularExpression)
        .trimmingCharacters(in: CharacterSet(charactersIn: "-"))
    var key = String(slug.prefix(24))
    if key.isEmpty { key = "place" }
    let base = String(key.prefix(21))
    var n = 2
    while taken.contains(key) {
        key = "\(base)-\(n)"
        n += 1
    }
    return key
}

let mondayFirst = [1, 2, 3, 4, 5, 6, 0]

private func weekOrder(_ day: Int) -> Int { mondayFirst.firstIndex(of: day) ?? 7 }
