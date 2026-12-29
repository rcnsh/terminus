import AppKit
import CoreImage.CIFilterBuiltins
import CoreLocation
import Observation
import SwiftUI
import UniformTypeIdentifiers

enum ProfileLists {
    private static let unordered: Set = ["trips", "manual", "usual", "once"]
    private static let withVenues: Set = ["trips", "manual"]
    private static let venueMax = 40

    static func landed(_ sent: [String: Any], _ held: [String: Any], today: String = OfflineDay.sgtDate(ServerClock.now)) -> Bool {
        let (sent, held) = (comparable(sent, today: today), comparable(held, today: today))
        return Set(sent.keys) == Set(held.keys)
            && sent.keys.allSatisfy { key in
                guard named(key), let a = items(key, sent[key]), let b = items(key, held[key]) else {
                    return whole(key, sent[key], held[key])
                }
                return unordered.contains(key) ? counts(a) == counts(b) : a == b
            }
    }

    private static func comparable(_ profile: [String: Any], today: String) -> [String: Any] {
        var out = profile
        out["limits"] = nil
        if let once = profile["once"] as? [[String: Any]] { out["once"] = once.filter { ($0["date"] as? String ?? today) >= today } }
        return out
    }

    static func same(_ key: String, _ a: Any?, _ b: Any?) -> Bool {
        guard named(key), let a = items(key, a), let b = items(key, b) else {
            return whole(key, a, b)
        }
        return Set(a) == Set(b)
    }

    private static func whole(_ key: String, _ wanted: Any?, _ held: Any?) -> Bool {
        guard key == "home", let wanted = wanted as? [String: Any], let held = held as? [String: Any] else {
            return wanted as? NSObject == held as? NSObject
        }
        guard wanted["stops"] as? NSObject == held["stops"] as? NSObject else { return false }
        guard let code = wanted["residence"] as? String else { return true }
        return code == held["residence"] as? String
    }

    private static func counts(_ list: [NSObject]) -> [NSObject: Int] { list.reduce(into: [:]) { $0[$1, default: 0] += 1 } }

    private static func named(_ key: String) -> Bool { unordered.contains(key) || key == "places" }

    private static func items(_ key: String, _ list: Any?) -> [NSObject]? {
        (list as? [[String: Any]])?.map { item in
            var tidy = item
            if let label = item["label"] as? String { tidy["label"] = oneLine(label) }
            if withVenues.contains(key) {
                tidy["venue"] = oneLine(cut(item["venue"] as? String ?? "", to: venueMax))
            }
            return tidy as NSDictionary
        }
    }

    private static func cut(_ text: String, to max: Int) -> String {
        let units = text.utf16.prefix(max)
        return String(decoding: units.last.map(UTF16.isLeadSurrogate) == true ? units.dropLast() : units, as: UTF16.self)
    }

    private static func oneLine(_ text: String) -> String {
        text.unicodeScalars.split(whereSeparator: isGap).map { String($0) }.joined(separator: " ")
    }

    private static func isGap(_ c: Unicode.Scalar) -> Bool {
        c.value < 32 || c.value == 0x7F || c.value == 0xFEFF || (c.properties.isWhitespace && c.value != 0x85)
    }
}

@MainActor
@Observable
final class SetupModel {
    private(set) var profile: [String: Any]?
    private(set) var campus: Campus?
    @ObservationIgnored private var campusChanges = 0
    var message: String?
    private(set) var importing = false
    private(set) var importError: String?
    private(set) var imported: ImportResult?
    private(set) var devices: [Device]? { didSet { if let devices { deviceCount = settingsCounted(devices) } } }
    private(set) var deviceCount: Int?
    var sharesTimetable: Bool { (deviceCount ?? 1) > 1 }

    struct Leaving: Equatable {
        enum Way: Equatable {
            case unpair
            case delete(others: Bool)
        }
        let way: Way
        let session: Int
    }
    var leaving: Leaving?
    private var leavingAsked = 0
    private(set) var pairCode: String?
    private var pairCodeAt = Date()
    private var issuedAt: Double = 0
    private var devicesBeforeCode: Set<String>?
    static let pairCodeS: TimeInterval = 10 * 60
    private(set) var busy = false
    private(set) var unplaced: [Unplaced] = []
    private(set) var me: Me?
    @ObservationIgnored private var meAsked = 0
    @ObservationIgnored private var meShown = 0

    private let token: @MainActor () -> String?
    private let session: @MainActor () -> Int
    private let rejected: @MainActor (String) -> Void
    private var owner: Int?
    var stale: Bool { owner != nil && owner != session() }
    private func current(_ s: Int) -> Bool { s == session() }

    var onSaved: @MainActor () -> Void = {}

    private let announces: Bool
    private var failureShows: Duration = .seconds(4)
    private let server: (@MainActor () -> Server)?

    init(app: @autoclosure @escaping @MainActor () -> AppModel = .shared, announces: Bool = false) {
        token = { app().currentToken() }
        session = { app().session }
        rejected = { app().rejected($0) }
        self.announces = announces
        server = nil
    }

    private func mine() -> (api: Api, session: Int)? {
        let before = session()
        let api = Api(token: token())
        guard before == session(), !stale else { return nil }
        return (api, before)
    }

    private func refused(_ error: any Error, _ token: String?) -> Bool {
        guard (error as? ApiError)?.status == 401, let token else { return false }
        let before = session()
        rejected(token)
        return !current(before)
    }

    #if DEBUG
        init(
            profile: [String: Any], campus: Campus, devices: [Device]? = nil, pairCode: String? = nil,
            session: @escaping @MainActor () -> Int = { 0 }, announces: Bool = false, version: String? = nil, saveState: SaveState? = nil,
            failureShows: Duration = .seconds(4),
            server: (@MainActor () -> Server)? = nil
        ) {
            token = { TokenStore.read() }
            self.session = session
            rejected = { _ in }
            self.announces = announces
            self.version = version
            self.saveState = saveState
            self.failureShows = failureShows
            self.server = server
            owner = session()
            self.profile = profile
            self.campus = campus
            self.devices = devices
            self.pairCode = pairCode
        }
    #endif

    func reset() {
        dropLookup()
        owner = nil
        saveTask?.cancel()
        saveTask = nil
        sends += 1
        sending = nil
        pending = []
        adding = []
        confirmed = nil
        lost = nil
        version = nil
        slow?.cancel()
        slow = nil
        stateTask?.cancel()
        saveState = nil
        profile = nil
        message = nil
        importError = nil
        imported = nil
        unplaced = []
        devices = nil
        deviceCount = nil
        leaving = nil
        pairCode = nil
        devicesBeforeCode = nil
        added = nil
        me = nil
    }

    func load(new: NewAccount? = nil) async {
        let token = new?.profile == nil ? token() : nil
        let s = session()
        if owner != s { reset() }
        message = nil
        importError = nil
        if let new, let base = new.profile {
            profile = base
            version = new.version
            me = new.me
            deviceCount = new.me?.devices
            owner = s
            await loadCampus(s)
            return
        }
        let api = Api(token: token)
        let asked = revision
        do {
            async let p = api.taggedProfile()
            let changes = campusChanges
            async let c = CampusStore.shared.load(self, token: token) { [weak self] in
                guard let self, let c = $0.campus else { return }
                campus = c
                campusChanges += 1
            }
            let meAsk = askForMe()
            async let m = try? api.me()
            let (data, tag) = try await p
            let loaded = try object(data)
            guard let cam = try await c.campus else { throw CampusCopy.unreadable }
            let who = await m
            guard current(s) else { return }
            owner = s
            if !saving, asked == revision {
                profile = loaded
                version = tag
            }
            Clock.pref = clock
            if campusChanges == changes { campus = cam }
            show(who, asked: meAsk)
        } catch {
            guard current(s), !refused(error, token) else { return }
            message = failureMessage(error)
        }
    }

    private func loadCampus(_ s: Int) async {
        do {
            let copy = try await CampusStore.shared.load(self, token: token()) { [weak self] in
                if let c = $0.campus { self?.campus = c }
            }
            guard current(s) else { return }
            guard let c = copy.campus else { throw CampusCopy.unreadable }
            if campus == nil { campus = c }
        } catch {
            guard current(s) else { return }
            message = failureMessage(error)
        }
    }

    var homeStops: [String] { (profile?["home"] as? [String: Any])?["stops"] as? [String] ?? [] }
    var homeWalkMin: Int { profile?["homeWalkMin"] as? Int ?? 5 }
    var walkPace: String { profile?["walkPace"] as? String ?? "normal" }
    var clock: String { profile?["clock"] as? String ?? "auto" }
    var publicBuses: Bool { profile?["publicBuses"] as? Bool ?? false }
    var preferBus: Bool { profile?["preferBus"] as? Bool ?? true }
    var dayStartMin: Int { profile?["dayStartMin"] as? Int ?? 360 }
    var dayEndMin: Int { profile?["dayEndMin"] as? Int ?? 1080 }
    var gapHours: Double { (profile?["gapHours"] as? NSNumber)?.doubleValue ?? 2 }
    var share: String? { profile?["share"] as? String }
    var importedClasses: Int { (profile?["trips"] as? [Any])?.count ?? 0 }

    var residence: Campus.Residence? {
        campus?.residences.first { $0.code == residenceCode }
    }

    private var residenceCode: String? { (profile?["home"] as? [String: Any])?["residence"] as? String }

    struct Limits: Sendable {
        var homeStops = 3
        var places = 12
        var placeLabel = 24
        var label = 60
        var homeWalkMin = 0...30

        init(_ o: [String: Any]? = nil) {
            guard let o else { return }
            if let n = o["homeStops"] as? Int, n > 0 { homeStops = n }
            if let n = o["places"] as? Int, n > 0 { places = n }
            if let n = o["placeLabel"] as? Int, n > 0 { placeLabel = n }
            if let n = o["label"] as? Int, n > 0 { label = n }
            if let w = o["homeWalkMin"] as? [String: Any], let lo = w["min"] as? Int, let hi = w["max"] as? Int, lo <= hi {
                homeWalkMin = lo...hi
            }
        }
    }

    var limits: Limits { Limits(profile?["limits"] as? [String: Any]) }

    private(set) var nearestNote: String?
    @ObservationIgnored private var lookups = 0
    @ObservationIgnored private var lookingForStop = false

    private func dropLookup() {
        lookups += 1
        lookingForStop = false
        nearestNote = nil
    }

    func leftHome() {
        if !lookingForStop { nearestNote = nil }
    }

    func setHomeStops(_ stops: [String]) {
        dropLookup()
        let home = Array(stops.prefix(limits.homeStops))
        edit { $0["home"] = home.isEmpty ? NSNull() : ["stops": home, "residence": NSNull()] as [String: Any] }
    }

    func setFirstHomeStop(_ code: String) {
        let kept = residenceCode == nil ? homeStops.dropFirst().filter { $0 != code } : []
        setHomeStops((code.isEmpty ? [] : [code]) + kept)
    }

    func pickNearestStop(_ campus: Campus, here: () async -> CLLocation?) async {
        dropLookup()
        let mine = lookups
        lookingForStop = true
        nearestNote = L("Finding the nearest stop…")
        let loc = await here()
        guard mine == lookups else { return }
        lookingForStop = false
        guard let loc, let near = campus.nearest(lat: loc.coordinate.latitude, lon: loc.coordinate.longitude) else {
            nearestNote = L("Couldn't get this Mac's location. Choose your stop instead.")
            return
        }
        setFirstHomeStop(near.code)
        guard homeStops.first == near.code else { return }
        nearestNote = L("Picked %@. Change it if you use a different stop.", near.name)
    }

    func setResidence(_ r: Campus.Residence) {
        dropLookup()
        let walk = Self.homeWalk(r, within: limits.homeWalkMin)
        let (stops, code) = (r.stops, r.code)
        edit {
            $0["home"] = ["stops": stops, "residence": code] as [String: Any]
            $0["homeWalkMin"] = walk
        }
    }

    nonisolated static func homeWalk(_ r: Campus.Residence, within range: ClosedRange<Int>) -> Int {
        min(range.upperBound, max(range.lowerBound, r.walkMin))
    }

    var places: [(key: String, label: String, to: String)] {
        (profile?["places"] as? [[String: Any]] ?? []).compactMap { p in
            guard let key = p["key"] as? String, let label = p["label"] as? String, let to = p["to"] as? String else { return nil }
            return (key, label, to)
        }
    }

    var maxPlaces: Int { limits.places }

    @discardableResult
    func addPlace(_ d: Destination) -> String? {
        let to = d.goesTo
        if let same = places.first(where: { $0.to == to }) { return L("Already a favourite: %@", same.label) }
        guard places.count < maxPlaces else { return Self.placesFull }
        let label = clippedUTF16(d.kind == "building" || d.kind == "room" ? d.code : d.label, limits.placeLabel)
        let slug = label.lowercased().replacingOccurrences(of: "[^a-z0-9]+", with: "-", options: .regularExpression).trimmingCharacters(
            in: CharacterSet(charactersIn: "-"))
        var key = String(slug.prefix(24)).isEmpty ? "place" : String(slug.prefix(24))
        while places.contains(where: { $0.key == key }) { key = "\(key.prefix(21))-\(Int.random(in: 10...99))" }
        let place = ["key": key, "label": label, "to": to]
        edit(adding: key) {
            var list = $0["places"] as? [[String: Any]] ?? []
            guard Self.hasRoom(list, in: $0) else { return }
            list.append(place)
            $0["places"] = list
        }
        return nil
    }

    private static var placesFull: String { L("Favourites are full. Remove one first.") }

    nonisolated private static func hasRoom(_ places: [[String: Any]], in profile: [String: Any]) -> Bool {
        places.count < Limits(profile["limits"] as? [String: Any]).places
    }

    private func turnedAway(_ keys: Set<String>) -> Bool {
        let held = confirmed?["places"] as? [[String: Any]] ?? []
        return !Self.hasRoom(held, in: confirmed ?? [:]) && !keys.isSubset(of: held.compactMap { $0["key"] as? String })
    }

    struct RemovedPlace {
        let index: Int
        let place: [String: Any]
        let usual: [[String: Any]]
        var label: String { place["label"] as? String ?? "" }
    }

    @discardableResult
    func removePlace(_ key: String) -> RemovedPlace? {
        let list = profile?["places"] as? [[String: Any]] ?? []
        guard let index = list.firstIndex(where: { $0["key"] as? String == key }) else { return nil }
        let usual = (profile?["usual"] as? [[String: Any]] ?? []).filter { $0["place"] as? String == key }
        adding.remove(key)
        edit {
            $0["places"] = ($0["places"] as? [[String: Any]] ?? []).filter { $0["key"] as? String != key }
            $0["usual"] = ($0["usual"] as? [[String: Any]] ?? []).filter { $0["place"] as? String != key }
        }
        return RemovedPlace(index: index, place: list[index], usual: usual)
    }

    func restorePlace(_ r: RemovedPlace) {
        let now = places
        guard now.count < maxPlaces, !now.contains(where: { $0.to == r.place["to"] as? String || $0.key == r.place["key"] as? String })
        else { return }
        nonisolated(unsafe) let place = r.place
        nonisolated(unsafe) let usual = r.usual
        let index = r.index
        edit(adding: r.place["key"] as? String) {
            var list = $0["places"] as? [[String: Any]] ?? []
            guard Self.hasRoom(list, in: $0) else { return }
            list.insert(place, at: min(index, list.count))
            $0["places"] = list
            if !usual.isEmpty { $0["usual"] = ($0["usual"] as? [[String: Any]] ?? []) + usual }
        }
    }

    func setHomeWalk(_ min: Int) { edit(.run) { $0["homeWalkMin"] = min } }
    func setPace(_ pace: String) { edit { $0["walkPace"] = pace } }
    func setPublicBuses(_ on: Bool) { edit { $0["publicBuses"] = on } }
    func setPreferBus(_ on: Bool) { edit { $0["preferBus"] = on } }
    func setDayStart(_ min: Int) { if min < dayEndMin { edit(.run) { $0["dayStartMin"] = min } } }
    func setDayEnd(_ min: Int) { if min > dayStartMin { edit(.run) { $0["dayEndMin"] = min } } }
    func setGapHours(_ h: Double) { edit(.run) { $0["gapHours"] = h } }
    func setClock(_ pref: String) {
        Clock.pref = pref
        edit { $0["clock"] = pref }
    }

    enum SaveState: Equatable {
        case saving
        case failed(String)

        var text: String {
            switch self {
            case .saving: L("Saving…")
            case .failed(let why): L("Not saved. %@", why)
            }
        }

        var failed: Bool { failure != nil }
        var failure: String? { if case .failed = self { text } else { nil } }
    }

    struct Server: Sendable {
        let read: @Sendable () async throws -> (Data, String?)
        let save: @Sendable (Data, String?) async throws -> (Data, String?)

        static func account(_ api: Api) -> Server {
            Server(read: { try await api.taggedProfile() }, save: { try await api.saveProfile($0, ifMatch: $1) })
        }
    }

    enum Pace {
        case tap, run

        static let holdMs = 400
    }

    private struct Change: Sendable {
        let misses: @Sendable ([String: Any]) -> Bool
        let make: @Sendable (inout [String: Any]) -> Void

        func callAsFunction(_ profile: inout [String: Any]) { make(&profile) }
    }

    private(set) var saveState: SaveState?
    @ObservationIgnored private var stateTask: Task<Void, Never>?
    @ObservationIgnored private var slow: Task<Void, Never>?
    private var saveTask: Task<Void, Never>?
    private var sending: Task<Void, Never>?
    private var sends = 0
    private var editedAt = Marks.now
    private var pending: [Change] = []
    @ObservationIgnored private var adding: Set<String> = []
    private var confirmed: [String: Any]?
    private var lost: Lost?
    private var version: String?
    @ObservationIgnored private var revision = 0
    var saving: Bool { saveTask != nil || sending != nil || !pending.isEmpty }

    func edit(
        _ pace: Pace = .tap, adding key: String? = nil, misses: @escaping @Sendable ([String: Any]) -> Bool = { _ in false },
        _ change: @escaping @Sendable (inout [String: Any]) -> Void
    ) {
        guard let current = profile, !importing, owner == session() else { return }
        if !saving { confirmed = current }
        var next = current
        change(&next)
        profile = next
        editedAt = Marks.now
        revision += 1
        pending.append(Change(misses: misses, make: change))
        if let key { adding.insert(key) }
        saveTask?.cancel()
        saveTask = nil
        guard pace == .run else { return send() }
        saveTask = Task {
            try? await Task.sleep(for: .milliseconds(Pace.holdMs))
            guard !Task.isCancelled else { return }
            saveTask = nil
            send()
        }
    }

    private func send() {
        guard sending == nil, !pending.isEmpty else { return }
        guard owner != nil, let (api, mine) = mine() else {
            pending = []
            adding = []
            return
        }
        let (changes, added) = (pending, adding)
        (pending, adding) = ([], [])
        let server = server?() ?? .account(api)
        sends += 1
        let id = sends
        saySaving()
        sending = Task {
            do {
                let missed = try await save(changes, to: server, for: mine)
                if sends == id { sending = nil }
                guard current(mine) else { return hush(id) }
                revision += 1
                lost = lost.flatMap { $0.after(changes, server: confirmed ?? [:]) }
                showPending()
                message = nil
                importError = nil
                onSaved()
                if pending.isEmpty { saved() }
                if missed { say(.failed(L("A class was changed on another device. Check it and try again.")), for: failureShows) }
                if turnedAway(added) { say(.failed(Self.placesFull), for: failureShows) }
            } catch {
                if sends == id { sending = nil }
                guard current(mine) else { return hush(id) }
                revision += 1
                let before = saveState?.failed == true ? lost : nil
                lost = (before ?? Lost(wanted: confirmed ?? [:])).failed(changes, server: confirmed ?? [:])
                showPending()
                Clock.pref = clock
                say(.failed(failureMessage(error)), for: failureShows)
            }
            if saveTask == nil { send() }
        }
    }

    private func save(_ changes: [Change], to server: Server, for mine: Int) async throws -> Bool {
        var tries = 0
        while true {
            tries += 1
            if version == nil {
                let (data, tag) = try await server.read()
                guard current(mine) else { return false }
                confirmed = try object(data)
                version = tag
            }
            var next = confirmed ?? [:]
            var missed = false
            for change in changes {
                missed = missed || change.misses(next)
                change(&next)
            }
            do {
                let (data, tag) = try await server.save(JSONSerialization.data(withJSONObject: next), version)
                guard current(mine) else { return false }
                guard let held = try? object(data) else { throw URLError(.networkConnectionLost) }
                (confirmed, version) = (held, tag)
                return missed
            } catch let e as ApiError where e.status == 412 && tries < 3 {
                guard current(mine) else { return false }
                version = nil
            } catch  where Self.mayHaveLanded(error) {
                guard current(mine) else { return false }
                version = nil
                guard let (data, tag) = try? await server.read(), let held = try? object(data) else { throw error }
                guard current(mine) else { return false }
                (confirmed, version) = (held, tag)
                guard ProfileLists.landed(next, held) else { throw error }
                return missed
            }
        }
    }

    private static func mayHaveLanded(_ error: any Error) -> Bool {
        if let e = error as? ApiError { return e.status >= 500 }
        return [.timedOut, .networkConnectionLost, .cannotParseResponse].contains((error as? URLError)?.code)
    }

    private struct Lost {
        var wanted: [String: Any]
        var keys: Set<String> = []

        func failed(_ changes: [Change], server: [String: Any]) -> Lost? {
            var next = server
            for change in changes { change(&next) }
            let missing = next.keys.filter { !ProfileLists.same($0, next[$0], server[$0]) }
            return Lost(wanted: wanted, keys: keys.union(missing)).after(changes, server: server)
        }

        func after(_ changes: [Change], server: [String: Any]) -> Lost? {
            var wanted = wanted
            for change in changes { change(&wanted) }
            let missing = keys.filter { !ProfileLists.same($0, wanted[$0], server[$0]) }
            return missing.isEmpty ? nil : Lost(wanted: wanted, keys: missing)
        }
    }

    private func showPending() {
        guard var shown = confirmed else { return }
        for change in pending { change(&shown) }
        profile = shown
    }

    private func saySaving() {
        guard announces, slow == nil else { return }
        slow = Task {
            try? await Task.sleep(for: .seconds(1))
            if saveState?.failed == true { await stateTask?.value }
            guard !Task.isCancelled else { return }
            say(.saving)
        }
    }

    private func hush(_ id: Int) {
        guard sends == id else { return }
        slow?.cancel()
        slow = nil
        if saveState == .saving { saveState = nil }
    }

    private func saved() {
        slow?.cancel()
        slow = nil
        if lost == nil || saveState?.failed != true {
            stateTask?.cancel()
            saveState = nil
        }
        Marks.took(.profileSave, begun: editedAt)
    }

    private func say(_ state: SaveState, for time: Duration? = nil) {
        if state != .saving {
            slow?.cancel()
            slow = nil
        }
        stateTask?.cancel()
        saveState = state
        guard let time else { return }
        stateTask = Task {
            try? await Task.sleep(for: time)
            if !Task.isCancelled { saveState = nil }
        }
    }

    func sendNow() {
        saveTask?.cancel()
        saveTask = nil
        send()
    }

    func flush() async {
        sendNow()
        let mine = session()
        while let s = sending, current(mine) { await s.value }
    }

    struct Class: Identifiable {
        let list: String
        let index: Int
        let day: Int
        let arriveByMin: Int
        let endMin: Int?
        let to: String
        let label: String
        let weeks: [Int]?
        var id: String { "\(list)-\(index)" }
    }

    var classes: [Class] {
        ["trips", "manual"].flatMap { list in
            (profile?[list] as? [[String: Any]] ?? []).enumerated().compactMap { i, c -> Class? in
                guard let day = c["day"] as? Int, let at = c["arriveByMin"] as? Int, let to = c["to"] as? String else { return nil }
                return Class(
                    list: list, index: i, day: day, arriveByMin: at, endMin: c["endMin"] as? Int, to: to,
                    label: c["label"] as? String ?? "", weeks: c["weeks"] as? [Int])
            }
        }
    }

    nonisolated static func find(_ c: Class, in list: [[String: Any]]) -> Int? {
        findMoved(c, in: list.map { $0["to"] as? String == c.to ? $0 : [:] })
    }

    nonisolated static func findMoved(_ c: Class, in list: [[String: Any]]) -> Int? {
        func same(_ o: [String: Any]) -> Bool {
            sameSlot(c, o) && o["endMin"] as? Int == c.endMin && o["weeks"] as? [Int] == c.weeks
        }
        if list.indices.contains(c.index), same(list[c.index]) { return c.index }
        return list.firstIndex(where: same)
    }

    nonisolated private static func sameSlot(_ c: Class, _ o: [String: Any]) -> Bool {
        o["day"] as? Int == c.day && o["arriveByMin"] as? Int == c.arriveByMin && (o["label"] as? String ?? "") == c.label
    }

    nonisolated private static func classes(_ c: Class, in profile: [String: Any]) -> [[String: Any]] {
        profile[c.list] as? [[String: Any]] ?? []
    }

    func setClassStop(_ c: Class, to: String) {
        let place: @Sendable ([[String: Any]]) -> Int? = { Self.find(c, in: $0) ?? Self.findMoved(c, in: $0) }
        edit(misses: { place(Self.classes(c, in: $0)) == nil }) {
            var list = Self.classes(c, in: $0)
            guard let i = place(list) else { return }
            list[i]["to"] = to
            $0[c.list] = list
        }
    }

    func removeClass(_ c: Class) {
        let others = classes.filter { $0.list == c.list && $0.index != c.index }
        let changed: @Sendable ([String: Any]) -> Bool = {
            var list = Self.classes(c, in: $0)
            guard Self.find(c, in: list) == nil else { return false }
            for other in others {
                if let i = Self.find(other, in: list) ?? Self.findMoved(other, in: list) { list.remove(at: i) }
            }
            return list.contains { Self.sameSlot(c, $0) }
        }
        edit(misses: changed) {
            var list = Self.classes(c, in: $0)
            guard let i = Self.find(c, in: list) else { return }
            list.remove(at: i)
            $0[c.list] = list
        }
    }

    func addManual(day: Int, at: Int, end: Int?, to: String, label: String, venue: String = "") {
        edit {
            var list = $0["manual"] as? [[String: Any]] ?? []
            var c: [String: Any] = ["day": day, "arriveByMin": at, "to": to, "label": label, "venue": venue]
            if let end, end > at { c["endMin"] = end }
            list.append(c)
            $0["manual"] = list
        }
    }

    var usual: [(place: String, day: Int, atMin: Int, label: String, to: String)] {
        (profile?["usual"] as? [[String: Any]] ?? []).compactMap { u in
            guard let key = u["place"] as? String, let day = u["day"] as? Int, let at = u["atMin"] as? Int,
                let p = places.first(where: { $0.key == key })
            else { return nil }
            return (key, day, at, p.label, p.to)
        }
    }

    func removeUsual(place: String, day: Int, atMin: Int) {
        edit {
            $0["usual"] = ($0["usual"] as? [[String: Any]] ?? []).filter {
                !($0["place"] as? String == place && $0["day"] as? Int == day && $0["atMin"] as? Int == atMin)
            }
        }
    }

    func place(_ u: Unplaced, to: String) {
        addManual(
            day: u.day, at: u.arriveByMin, end: u.endMin, to: to,
            label: "\(u.module) @ \(u.venue.split(separator: "-").first.map(String.init) ?? u.venue)", venue: u.venue)
        skip(u)
    }

    func skip(_ u: Unplaced) { unplaced.removeAll { $0 == u } }

    private func askForMe() -> Int {
        meAsked += 1
        return meAsked
    }

    private func show(_ who: Me?, asked: Int) {
        guard asked > meShown else { return }
        meShown = asked
        me = who
        if let n = who?.devices { deviceCount = n }
    }

    func sendFeedback(_ note: String, contact: String = "") async -> String? {
        guard let (api, _) = mine() else { return L("Couldn't reach terminus. Try again in a moment.") }
        do {
            try await api.feedback(
                note: note.trimmingCharacters(in: .whitespacesAndNewlines),
                contact: contact.trimmingCharacters(in: .whitespacesAndNewlines))
            return nil
        } catch {
            if refused(error, api.token) { return L("This Mac is no longer paired. Open terminus in the menu bar.") }
            return failureMessage(error, otherwise: L("Couldn't reach terminus. Try again in a moment."))
        }
    }

    func export() async {
        guard let (api, s) = mine() else { return }
        do {
            let data = try await api.export()
            guard current(s) else { return }
            let panel = NSSavePanel()
            panel.nameFieldStringValue = "terminus-export.json"
            panel.allowedContentTypes = [.json]
            NSApp.activate()
            guard panel.runModal() == .OK, let url = panel.url else { return }
            try data.write(to: url)
            message = nil
        } catch let e as ApiError {
            guard current(s), !refused(e, api.token) else { return }
            message = e.message
        } catch {
            message = L("Couldn't save your data. %@", error.localizedDescription)
        }
    }

    func importTimetable(_ link: String) async {
        let share = link.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !share.isEmpty, !importing else { return }
        importing = true
        imported = nil
        message = nil
        importError = nil
        defer { importing = false }
        guard owner == session() else { return }
        await flush()
        guard let (api, s) = mine() else { return }
        do {
            let (data, tag) = try await api.importTimetable(share)
            let r = ImportResult(try object(data))
            guard current(s) else { return }
            revision += 1
            version = tag
            imported = r
            profile = r.profile
            unplaced = r.unplaced
            meShown = meAsked
            let meAsk = askForMe()
            let who = try? await api.me()
            guard current(s) else { return }
            show(who, asked: meAsk)
        } catch {
            guard current(s), !refused(error, api.token) else { return }
            importError = failureMessage(error)
        }
    }

    func finish(with app: AppModel) async {
        let mine = session()
        sendNow()
        var notSaved = saveState?.failure
        while let s = sending, current(mine) {
            await s.value
            notSaved = lost == nil ? nil : saveState?.failure ?? notSaved
        }
        guard current(mine) else { return }
        app.notSaved = notSaved
        async let marked: Void = markSeen()
        await app.setupDone()
        await marked
    }

    private func markSeen() async {
        guard !(profile?["seen"] as? [String] ?? []).contains("onboarding") else { return }
        edit {
            var seen = $0["seen"] as? [String] ?? []
            if !seen.contains("onboarding") { seen.append("onboarding") }
            $0["seen"] = seen
        }
        await flush()
    }

    @discardableResult
    func loadDevices() async -> [Device]? {
        guard let (api, s) = mine() else { return nil }
        do {
            let d = try await api.devices()
            guard current(s) else { return nil }
            devices = d
            return d
        } catch {
            guard current(s), !(error is CancellationError), (error as? URLError)?.code != .cancelled else { return nil }
            if refused(error, api.token) { return nil }
            message = failureMessage(error)
            return nil
        }
    }

    func remove(_ d: Device) async {
        guard let (api, s) = mine() else { return }
        busy = true
        defer { busy = false }
        do {
            try await api.removeDevice(d.id)
            guard current(s) else { return }
            devices?.removeAll { $0.id == d.id || $0.phone == d.id }
        } catch {
            guard current(s), !refused(error, api.token) else { return }
            message = failureMessage(error, otherwise: L("Couldn't remove it. Try again in a moment."))
        }
    }

    func newPairCode() async {
        guard let (api, s) = mine() else { return }
        busy = true
        defer { busy = false }
        guard let before = await loadDevices(), current(s) else { return }
        do {
            let made = try await api.pairCode()
            guard current(s) else { return }
            devicesBeforeCode = Set(before.map(\.id))
            issuedAt = made.issuedAt ?? 0
            pairCode = made.code
            pairCodeAt = Date()
            message = nil
        } catch {
            guard current(s), !refused(error, api.token) else { return }
            message = failureMessage(error)
        }
    }

    func stopLeaving() {
        leavingAsked += 1
        leaving = nil
    }

    func askToLeave(deleting: Bool) async {
        guard !busy, let (api, s) = mine() else { return }
        busy = true
        defer { busy = false }
        message = nil
        let turn = leavingAsked
        do {
            let asked = askForMe()
            let who = try await api.me()
            guard current(s) else { return }
            show(who, asked: asked)
        } catch {
            guard current(s), !refused(error, api.token), turn == leavingAsked else { return }
            guard deleting, (error as? ApiError)?.updateRequired == true else {
                message = failureMessage(error)
                return
            }
        }
        guard turn == leavingAsked else { return }
        if deleting {
            leaving = Leaving(way: .delete(others: deviceCount != 1), session: s)
        } else if sharesTimetable {
            leaving = Leaving(way: .unpair, session: s)
        } else {
            message = L("Only this Mac has your timetable now.")
        }
    }

    var added: String?

    func waitForNewDevice(every poll: Duration = .seconds(3), for lasts: TimeInterval = pairCodeS) async {
        var known = devicesBeforeCode
        let code = pairCode
        let s = session()
        let until = pairCodeAt.addingTimeInterval(lasts)
        while !Task.isCancelled, pairCode == code {
            guard Date() < until else {
                await loadDevices()
                guard current(s), pairCode == code else { return }
                message = L("That code expired. Choose Add a device for a new one.")
                pairCode = nil
                return
            }
            try? await Task.sleep(for: poll)
            guard !Task.isCancelled, pairCode == code else { continue }
            guard let (api, _) = mine() else { return }
            guard let now = try? await api.devices() else { continue }
            guard current(s), pairCode == code, !Task.isCancelled else { return }
            guard let before = known else {
                known = Set(now.map(\.id))
                continue
            }
            if let added = now.first(where: { $0.installing != true && ($0.created ?? 0) >= issuedAt && !before.contains($0.id) }) {
                self.added = added.name ?? settingsPlatformName(added) ?? L("A device")
                try? await Task.sleep(for: .seconds(1.2))
                guard current(s) else { return }
                self.added = nil
                guard pairCode == code else { return }
                devices = now
                pairCode = nil
                return
            }
        }
    }

    func closePairCode() async {
        pairCode = nil
        await loadDevices()
    }

    private func object(_ data: Data) throws -> [String: Any] {
        guard let o = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw ApiError(status: 0, message: L("terminus sent something this version can't read."))
        }
        return o
    }
}

struct SetupView: View {
    @Bindable var app: AppModel
    @State private var setup: SetupModel
    @State private var step: Int
    @Environment(\.dismissWindow) private var dismissWindow
    private let steps = 3

    init(app: AppModel, setup: SetupModel = SetupModel(), step: Int = 0) {
        self.app = app
        _setup = State(initialValue: setup)
        _step = State(initialValue: step)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(L("Step %@ of %@", "\(step + 1)", "\(steps)")).font(.callout.weight(.medium)).foregroundStyle(.secondary)
                Spacer()
                Button(L("Skip setup")) { finish() }.buttonStyle(.link)
            }
            ProgressView(value: Double(step + 1), total: Double(steps)).padding(.vertical, 10)

            Group {
                if setup.profile == nil {
                    VStack(spacing: 12) {
                        if let m = setup.message {
                            Text(m).foregroundStyle(Color.bad).announced(m)
                            Button(L("Try again")) { Task { await setup.load() } }
                        } else {
                            SetupSkeleton()
                        }
                    }
                    .frame(maxWidth: .infinity, minHeight: 240, alignment: .top)
                } else {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 12) {
                            switch step {
                            case 0:
                                VStack(alignment: .leading, spacing: 12) { HomeStep(setup: setup, app: app) }
                                    .onDisappear { setup.leftHome() }
                            case 1: TimetableStep(setup: setup)
                            default: PermissionsStep(app: app)
                            }
                            if step == 1, let e = setup.importError { Text(e).font(.callout).foregroundStyle(Color.bad).announced(e) }
                            if let m = setup.message {
                                Text(m).font(.callout).foregroundStyle(Color.bad).announced(m)
                            }
                            SaveLine(state: setup.saveState)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.vertical, 4)
                        .disabled(setup.importing)
                    }
                }
            }
            .frame(maxHeight: .infinity, alignment: .top)

            HStack {
                if step > 0 { Button(L("Back")) { step -= 1 }.disabled(setup.importing) }
                Spacer()
                Button(step + 1 >= steps ? L("Done") : L("Continue")) { step + 1 >= steps ? finish() : (step += 1) }
                    .keyboardShortcut(.defaultAction)
                    .disabled(setup.profile == nil || setup.importing)
            }
            .padding(.top, 12)
        }
        .padding(20)
        .frame(width: 460, height: 540)
        .task(id: app.session) { if setup.profile == nil || setup.stale { await setup.load(new: app.takeNewAccount()) } }
        .onChange(of: app.session) { step = 0 }
        .onChange(of: step) { setup.sendNow() }
    }

    private func finish() {
        app.needsSetup = false
        Task { await setup.finish(with: app) }
        dismissWindow(id: "setup")
    }
}

struct SaveLine: View {
    let state: SetupModel.SaveState?

    var body: some View {
        if let state {
            Text(state.text)
                .font(.callout)
                .foregroundStyle(state.failed ? Color.bad : .secondary)
                .fixedSize(horizontal: false, vertical: true)
                .announced(state.text)
        }
    }
}

struct StepTitle: View {
    let title: String
    var sub: String?
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.title2.weight(.semibold)).accessibilityAddTraits(.isHeader)
            if let sub { Text(sub).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
        }
        .padding(.bottom, 4)
    }
}

struct Hint: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View { Text(text).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
}

struct ResidenceItems: View {
    let residences: [Campus.Residence]

    var body: some View {
        let common = residences.filter { $0.common == true }
        if common.isEmpty {
            ForEach(residences, id: \.code) { Text($0.name).tag($0.code) }
        } else {
            Section(L("Most common")) { ForEach(common, id: \.code) { Text($0.name).tag($0.code) } }
            Section(L("Other residences")) { ForEach(residences.filter { $0.common != true }, id: \.code) { Text($0.name).tag($0.code) } }
        }
    }

    static func choice(of setup: SetupModel, offCampus: Binding<Bool>) -> Binding<String> {
        Binding(
            get: { offCampus.wrappedValue ? "" : setup.residence?.code ?? "" },
            set: { code in
                if let r = setup.campus?.residences.first(where: { $0.code == code }) {
                    offCampus.wrappedValue = false
                    setup.setResidence(r)
                } else {
                    offCampus.wrappedValue = true
                }
            }
        )
    }

    static func picker(of setup: SetupModel, offCampus: Binding<Bool>, offCampusRow: String) -> some View {
        Picker(L("Residence"), selection: choice(of: setup, offCampus: offCampus)) {
            Text(offCampusRow).tag("")
            ResidenceItems(residences: setup.campus?.residences ?? [])
        }
    }
}

struct HomeStep: View {
    let setup: SetupModel
    let app: AppModel
    @State private var offCampus = false

    var body: some View {
        StepTitle(
            title: L("Where do you live?"),
            sub: L("Your residence and stops are saved."))
        if let campus = setup.campus {
            ResidenceItems.picker(of: setup, offCampus: $offCampus, offCampusRow: L("Off campus, or I'll pick a stop"))
            if let r = setup.residence, !offCampus {
                Hint(
                    L(
                        "Stops for %@: %@. terminus won't direct you home when you're already there.", r.name,
                        r.stops.map(campus.stopName).joined(separator: ", ")))
            } else {
                Picker(
                    L("Home stop"),
                    selection: Binding(
                        get: { setup.homeStops.first ?? "" },
                        set: { setup.setFirstHomeStop($0) }
                    )
                ) {
                    Text(L("Choose a stop")).tag("")
                    ForEach(campus.stops, id: \.code) { Text($0.name).tag($0.code) }
                }
                Button(L("Pick the stop nearest me")) {
                    Task { await setup.pickNearestStop(campus) { await app.whereAmI() } }
                }
                .buttonStyle(.link)
                if let note = setup.nearestNote { Hint(note) }
            }
            Stepper(
                L("Walk from home to your stop: %@ min", "\(setup.homeWalkMin)"),
                value: Binding(get: { setup.homeWalkMin }, set: { setup.setHomeWalk($0) }), in: setup.limits.homeWalkMin
            )
            .padding(.top, 6)
            Hint(L("Used when your location isn't available, and as the shortest walk to your stop when you're in your residence."))
        } else {
            SkeletonRows(count: 3)
        }
    }
}

struct SetupSkeleton: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            SkeletonLine(font: .title2.weight(.semibold), fraction: 0.5)
            SkeletonLine(font: .callout, fraction: 0.85)
            SkeletonRows(count: 3, spoken: false)
        }
        .shimmering()
        .skeletonSpoken()
    }
}

struct SkeletonRows: View {
    let count: Int
    var spoken = true

    var body: some View {
        let rows = VStack(alignment: .leading, spacing: 10) {
            ForEach(0..<count, id: \.self) { i in
                HStack(spacing: 12) {
                    SkeletonLine(font: .body, fraction: SkeletonWidths.name(i) * 0.7)
                    SkeletonBar(width: 90, height: 18, radius: 5)
                }
            }
        }
        if spoken { rows.shimmering().skeletonSpoken() } else { rows }
    }
}

struct ProfileWait: View {
    let setup: SetupModel

    var body: some View {
        if setup.message == nil {
            SkeletonRows(count: 3)
        } else {
            Button(L("Try again")) { Task { await setup.load() } }
        }
    }
}

struct TimetableStep: View {
    let setup: SetupModel
    @State private var link = ""

    var body: some View {
        Group { content }.onAppear { if link.isEmpty { link = setup.share ?? "" } }
    }

    @ViewBuilder private var content: some View {
        StepTitle(title: L("Your timetable"), sub: L("Paste your NUSMods share link."))
        TextField(L("NUSMods share link"), text: $link, prompt: Text(verbatim: "https://nusmods.com/timetable/sem-1/share?…"))
            .textFieldStyle(.roundedBorder)
            .onSubmit { Task { await setup.importTimetable(link) } }
        Hint(L("In NUSMods: Timetable, then Share/Sync. Copy the link and paste it here."))
        HStack(spacing: 8) {
            Button(setup.importing ? L("Importing…") : L("Import")) { Task { await setup.importTimetable(link) } }
                .disabled(link.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || setup.importing)
            Button {
                NSWorkspace.shared.open(URL(string: "https://nusmods.com/timetable")!)
            } label: {
                HStack(spacing: 4) {
                    Text(L("Open NUSMods"))
                    Image(systemName: "arrow.up.right").imageScale(.small).accessibilityHidden(true)
                }
            }
        }
        if let r = setup.imported {
            Text(r.summary)
            UnplacedList(setup: setup)
            if let m = r.missingText { Hint(m) }
        } else if setup.importedClasses > 0 {
            Hint(setup.importedClasses == 1 ? L("1 class imported.") : L("%@ classes imported.", "\(setup.importedClasses)"))
        }
    }
}

enum WalkPace {
    static var all: [(String, String, String)] {
        [
            ("slow", L("Slow"), L("400 m in about 6 min")),
            ("normal", L("Normal"), L("400 m in about 5 min")),
            ("fast", L("Fast"), L("400 m in about 4 min")),
        ]
    }
}

private struct PermissionsStep: View {
    @Bindable var app: AppModel

    var body: some View {
        StepTitle(title: L("Turn these on?"))
        PermissionRow(
            title: L("Departure reminders"), hint: L("5 min before you leave"), done: app.leaveAlerts, ask: L("Turn on")
        ) {
            app.setLeaveAlerts(true)
        }
        Divider()
        PermissionRow(
            title: L("Your location"), hint: L("Finds your nearest stop"), done: !app.needsLocation && !app.locationDenied,
            ask: app.needsLocation ? L("Turn on") : L("Open Settings")
        ) {
            if app.needsLocation { app.askLocation() } else { app.openLocationSettings() }
        }
    }
}

private struct PermissionRow: View {
    let title: String
    let hint: String
    let done: Bool
    let ask: String
    let action: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.headline)
                Hint(hint)
            }
            Spacer()
            if done {
                Label(L("On"), systemImage: "checkmark").foregroundStyle(Color.good)
            } else {
                Button(ask, action: action).accessibilityLabel("\(ask), \(title)")
            }
        }
        .padding(.vertical, 4)
    }
}

struct DevicesView: View {
    let app: AppModel
    let setup: SetupModel
    @State private var removing: Device?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let code = setup.pairCode {
                PairCodeCard(code: code) { Task { await setup.closePairCode() } }
                    .transition(.opacity)
                    .task(id: code) { await setup.waitForNewDevice() }
                    .overlay { if let name = setup.added { AddedTick(name: name).transition(.opacity) } }
                    .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: setup.added)
            } else if app.pairPage {
                PairCard(model: app).transition(.opacity)
            } else {
                deviceList.transition(.opacity)
            }
            if let m = setup.message {
                Text(m).font(.callout).foregroundStyle(Color.bad).fixedSize(horizontal: false, vertical: true).announced(m)
            }
        }
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.15), value: setup.pairCode)
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.15), value: app.pairPage)
        .task { if setup.devices == nil { await setup.loadDevices() } }
        .onDisappear { app.leavePairing() }
        .alert(
            removing.map { L("Remove %@?", $0.name ?? settingsPlatformName($0) ?? L("this device")) } ?? "",
            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), presenting: removing
        ) { d in
            Button(L("Remove"), role: .destructive) { Task { await setup.remove(d) } }
            Button(L("Cancel"), role: .cancel) {}
        } message: { d in
            Text(
                setup.devices?.contains { $0.phone == d.id } == true
                    ? L("It and its Apple Watch will stop showing your timetable.") : L("It will stop showing your timetable."))
        }
    }

    @ViewBuilder private var deviceList: some View {
        TripsGroup(title: L("Your devices")) {
            if let devices = setup.devices.map(settingsInOrder) {
                ForEach(Array(devices.enumerated()), id: \.element.id) { i, d in
                    if i > 0 { Divider() }
                    DeviceRow(device: d, busy: setup.busy) { removing = d }
                }
            } else {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(0..<2, id: \.self) { i in
                        VStack(alignment: .leading, spacing: 2) {
                            SkeletonLine(font: .body, fraction: SkeletonWidths.name(i) * 0.6)
                            SkeletonLine(font: .caption, fraction: SkeletonWidths.sub(i) * 0.8)
                        }
                        .padding(.vertical, 2)
                    }
                }
                .shimmering()
                .skeletonSpoken()
            }
        }
        HStack {
            Button(L("Add a device")) { Task { await setup.newPairCode() } }
            Button(L("Pair with a code")) { app.openPairing() }
        }
        .disabled(setup.busy)
    }
}

private struct DeviceRow: View {
    let device: Device
    let busy: Bool
    let remove: () -> Void

    var body: some View {
        let name = device.name ?? settingsPlatformName(device) ?? L("A device")
        HStack(spacing: 10) {
            Image(systemName: deviceSymbol(device))
                .font(.title3)
                .foregroundStyle(.secondary)
                .frame(width: 24)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(name) + Text(device.current == true ? "  " + L("This Mac") : "").foregroundColor(.secondary)
                Hint([settingsPlatformName(device), used].compactMap { $0 }.joined(separator: " · "))
            }
            Spacer()
            if device.current != true {
                Button(L("Remove"), action: remove).disabled(busy).accessibilityLabel(L("Remove %@", name))
            }
        }
        .padding(.leading, device.watch == true ? 34 : 0)
        .padding(.vertical, 2)
    }

    private var used: String? {
        guard let ms = device.lastSeen else { return nil }
        let at = Date(timeIntervalSince1970: ms / 1000)
        if -at.timeIntervalSinceNow < 60 { return L("used %@", L("just now")) }
        return L("used %@", at.formatted(.relative(presentation: .named).locale(Lang.locale)))
    }
}

func deviceSymbol(_ d: Device) -> String {
    if d.watch == true { return "applewatch" }
    return switch d.platform {
    case "mac": "laptopcomputer"
    case "web": "globe"
    default: isIPad(d) ? "ipad" : "iphone"
    }
}

private struct AddedTick: View {
    let name: String
    @State private var shown = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(spacing: 10) {
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: 64))
                .foregroundStyle(.white, .green)
                .scaleEffect(shown || reduceMotion ? 1 : 0.4)
                .opacity(shown ? 1 : 0)
            Text(L("%@ added", name)).font(.headline)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .onAppear { withAnimation(reduceMotion ? .easeOut(duration: 0.2) : .spring(response: 0.35, dampingFraction: 0.6)) { shown = true } }
        .accessibilityElement(children: .combine)
    }
}

private struct PairCodeCard: View {
    let code: String
    let onDone: () -> Void

    var body: some View {
        VStack(spacing: 8) {
            Text(L("On the new device, open terminus and enter:"))
            Text("\(code.prefix(3)) \(code.dropFirst(3))").font(.system(size: 30, weight: .bold, design: .monospaced)).textSelection(
                .enabled
            )
            .accessibilityLabel(L("Pairing code") + L(", ") + code.map(String.init).joined(separator: " "))
            Text(L("Or scan this with a phone's camera:")).font(.callout)
            if let qr = qrImage("\(Api.linkBase)/pair?code=\(code)") {
                Image(nsImage: qr).interpolation(.none).resizable().frame(width: 160, height: 160)
                    .accessibilityLabel(L("QR code for pairing code %@", code))
            }
            Hint(L("Works once, for 10 minutes."))
            Button(L("Done"), action: onDone)
        }
        .frame(maxWidth: .infinity)
        .card()
    }

    private func qrImage(_ text: String) -> NSImage? {
        let f = CIFilter.qrCodeGenerator()
        f.message = Data(text.utf8)
        f.correctionLevel = "M"
        let scale: CGFloat = 8
        let margin = 3 * scale
        guard let out = f.outputImage?.transformed(by: CGAffineTransform(scaleX: scale, y: scale)) else { return nil }
        let framed = out.transformed(by: CGAffineTransform(translationX: margin, y: margin))
            .composited(
                over: CIImage(color: .white).cropped(to: out.extent.insetBy(dx: -margin, dy: -margin).offsetBy(dx: margin, dy: margin)))
        guard let cg = CIContext().createCGImage(framed, from: framed.extent) else { return nil }
        return NSImage(cgImage: cg, size: NSSize(width: cg.width, height: cg.height))
    }
}
