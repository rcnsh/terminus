import Foundation

enum WidgetStore {
    private static var d: UserDefaults { Shared.defaults }

    static var answerAt: Date? {
        get { d.object(forKey: "widget.answerAt") as? Date }
        set { d.set(newValue, forKey: "widget.answerAt") }
    }

    static var error: String? {
        get { isTapOut ? WidgetFace.updating : said }
        set { d.set(newValue, forKey: "widget.error") }
    }

    static var said: String? { d.string(forKey: "widget.error").flatMap { $0 == WidgetFace.updating ? nil : $0 } }

    private static var tapAsked: Date? {
        get { d.object(forKey: "widget.tapAsked") as? Date }
        set { d.set(newValue, forKey: "widget.tapAsked") }
    }

    static var tapEnds: Date? { tapAsked.map(NearbyShared.tapEnds(after:)) }

    private static var isTapOut: Bool { tapAsked.map(NearbyShared.isOut(_:)) ?? false }

    static func refreshTapped() async {
        let asked = Date()
        tapAsked = asked
        WidgetReload.redrawAll()
        await refreshPlan(force: true)
        guard tapAsked == asked else { return }
        tapAsked = nil
        WidgetReload.redrawPlans()
    }

    private(set) static var failedAt: Date? {
        get { d.object(forKey: "widget.failedAt") as? Date }
        set { d.set(newValue, forKey: "widget.failedAt") }
    }

    private(set) static var failedAskedAt: Date? {
        get { d.object(forKey: "widget.failedAskedAt") as? Date }
        set { d.set(newValue, forKey: "widget.failedAskedAt") }
    }

    static var refreshFailed: Bool { failedAt != nil || said != nil }

    enum DrawnFailed: String {
        case partly, fully
    }

    static var drawnFailed: DrawnFailed? {
        get { d.string(forKey: "widget.drawnFailed").flatMap(DrawnFailed.init) }
        set { d.set(newValue?.rawValue, forKey: "widget.drawnFailed") }
    }

    private(set) static var askedAt: CardOrder.Place {
        get {
            let place = CardOrder.Place(ns: d.object(forKey: "widget.askedAt") as? UInt64 ?? 0)
            return CardOrder.isFromAnEarlierBoot(place) ? .start : place
        }
        set { d.set(newValue.ns, forKey: "widget.askedAt") }
    }

    struct Check {
        fileprivate let token: String
        let asked: CardOrder.Place
        fileprivate let startedAt = Date()

        fileprivate var isNewest: Bool { TokenStore.read() == token && asked > WidgetStore.askedAt }
    }

    static func checking(_ token: String, asked: CardOrder.Place = CardOrder.next()) -> Check { Check(token: token, asked: asked) }

    static func failed(_ check: Check, saying problem: String? = nil) {
        guard check.isNewest else { return }
        failedAt = Date()
        failedAskedAt = check.startedAt
        if let problem { error = problem }
        if drawnFailed == nil { drawnFailed = .partly }
    }

    static func confirmed(at: Date = Date()) {
        answerAt = at
        error = nil
        failedAt = nil
        if drawnFailed == .fully { drawnFailed = .partly }
    }

    static func plan() -> (NextAnswer, Date)? {
        guard let data = Shared.lastAnswer, var a = try? NextAnswer.decode(data) else { return nil }
        a.refreshFailed = refreshFailed
        return (a, answerAt ?? .distantPast)
    }

    static func day() -> DayPlan? {
        guard let data = Shared.lastDay, var day = try? JSONDecoder().decode(DayPlan.self, from: data) else { return nil }
        day.putBack(Shared.backInLastDay)
        day.leaveOut(Shared.outOfLastDay)
        return day
    }

    @discardableResult
    static func keep(_ a: NextAnswer, asked: CardOrder.Place = CardOrder.next(), at: Date = Date()) -> Bool {
        guard asked > askedAt else { return false }
        Shared.lastAnswer = a.raw
        askedAt = asked
        confirmed(at: at)
        return true
    }

    static let recent: TimeInterval = 15

    static func isRecent(_ at: Date) -> Bool { (0..<recent).contains(-at.timeIntervalSinceNow) }

    @discardableResult
    static func refreshPlan(force: Bool = false) async -> NextAnswer? {
        guard let token = TokenStore.read() else {
            error = nil
            return nil
        }
        if !force, let (a, at) = plan(), isRecent(at), said == nil || isTapOut { return a }
        let loc = location
        let check = checking(token)
        do {
            let a = try await Api(token: token, fast: true).next(.plan, lat: loc?.lat, lon: loc?.lon, acc: loc?.acc)
            guard TokenStore.read() == token else { return nil }
            return keep(a, asked: check.asked) ? a : plan()?.0
        } catch let e as ApiError {
            if e.status == 401 { refused(token) } else { failed(check, saying: e.message) }
        } catch is DecodingError {
            failed(check, saying: L("Unexpected response from terminus"))
        } catch {
            failed(check, saying: L("Offline"))
        }
        return nil
    }

    static var linkKey: String {
        if let k = d.string(forKey: "linkKey") { return k }
        let k = UUID().uuidString
        d.set(k, forKey: "linkKey")
        return k
    }

    static var location: (lat: Double, lon: Double, acc: Double?)? {
        guard let kept = keptLocation else { return nil }
        let since = (d.object(forKey: "widget.loc.savedAt") ?? d.object(forKey: "widget.loc.at")) as? Date ?? .distantPast
        return (kept.lat, kept.lon, (kept.acc ?? 0) + max(0, -since.timeIntervalSinceNow) * Api.accPerS)
    }

    static var nearbyLocation: (lat: Double, lon: Double, acc: Double?)? {
        guard let kept = keptLocation else { return nil }
        guard let acc = kept.acc, !Api.takesPlace(acc: acc), let at = d.object(forKey: "widget.loc.at") as? Date,
            let savedAt = d.object(forKey: "widget.loc.savedAt") as? Date
        else { return kept }
        return Api.takesPlace(acc: acc - max(0, savedAt.timeIntervalSince(at)) * Api.accPerS) ? nil : kept
    }

    static var hasOnlyApproximate: Bool {
        get { d.bool(forKey: "location.approximate") }
        set { d.set(newValue, forKey: "location.approximate") }
    }

    private static var keptLocation: (lat: Double, lon: Double, acc: Double?)? {
        guard Kept.isMine, let at = d.object(forKey: "widget.loc.at") as? Date else { return nil }
        guard -at.timeIntervalSinceNow < 2 * 3600 else {
            forgetLocation()
            return nil
        }
        let acc = d.object(forKey: "widget.loc.acc") as? Double
        return (d.double(forKey: "widget.loc.lat"), d.double(forKey: "widget.loc.lon"), acc)
    }

    static func saveLocation(lat: Double, lon: Double, acc: Double?, at: Date, savedAt: Date = Date()) {
        Kept.claim()
        d.set((lat * 10_000).rounded() / 10_000, forKey: "widget.loc.lat")
        d.set((lon * 10_000).rounded() / 10_000, forKey: "widget.loc.lon")
        d.set(acc, forKey: "widget.loc.acc")
        d.set(at, forKey: "widget.loc.at")
        d.set(savedAt, forKey: "widget.loc.savedAt")
    }

    struct Slot: Codable {
        var mode: String = "plan"
        var label: String?
        var at: Date?
        var json: Data?
        var fetchedAt: Date?
        var error: String? {
            didSet { if error != WidgetFace.updating { refreshFailed = error != nil } }
        }
        var refreshFailed: Bool?
        var failedAt: Date?
        var failedAskedAt: Date?
        var swap: WidgetSwap.Swap?

        var chosen: WidgetMode { WidgetMode.of(id: mode, label: label) }

        var nearby: [NearbyStop]? {
            guard chosen == .nearby else { return nil }
            return NearbyShared.stops()
        }

        var saidAfterTap: String? {
            if chosen == .nearby { return NearbyShared.said }
            return refreshFailed == true || json == nil ? L("Couldn't load") : nil
        }

        var shownAt: Date? { chosen == .nearby ? NearbyShared.fetchedAt : fetchedAt }

        var answer: NextAnswer? {
            guard case .to = chosen, let json else { return nil }
            var a = try? NextAnswer.decode(json)
            a?.refreshFailed = refreshFailed ?? WidgetFace.isFailure(error)
            return a
        }
    }

    private static func file(_ slot: String) -> URL { Shared.folder.appendingPathComponent("widget-\(slot).json") }

    static func slot(_ id: String) -> Slot {
        guard Kept.isMine, let data = try? Data(contentsOf: file(id)), var s = try? JSONDecoder().decode(Slot.self, from: data)
        else { return Slot() }
        let isUpdating = s.error == WidgetFace.updating
        if isUpdating ? !(s.at.map(NearbyShared.isOut(_:)) ?? false) : s.chosen == .nearby { s.error = s.saidAfterTap }
        return s
    }

    static func save(_ s: Slot, _ id: String) {
        Kept.claim()
        try? FileManager.default.createDirectory(at: Shared.folder, withIntermediateDirectories: true)
        try? JSONEncoder().encode(s).write(to: file(id), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    static let slots = ["next.large", "places.medium", "places.large"]
    static let nearbySlots = ["nearby.small", "nearby.medium", "nearby.large", "nearby.rect"]

    static func choose(_ mode: WidgetMode, slot id: String) async {
        var s = slot(id)
        let same = s.mode == mode.id
        s.mode = mode.id
        s.label = mode == .timetable ? nil : mode.label
        s.at = Date()
        s.error = WidgetFace.updating
        if !same {
            s.json = nil
            s.fetchedAt = nil
            s.swap = nil
        }
        save(s, id)
        if mode == .timetable {
            s.error = nil
            save(s, id)
            _ = await refreshPlan()
            return
        }
        let tappedAt = s.at
        await fetch(slot: id)
        s = slot(id)
        guard mode == .nearby, s.at == tappedAt else { return }
        s.error = nil
        save(s, id)
    }

    static func fetch(slot id: String, tapped: Bool = false) async {
        var s = slot(id)
        let mode = s.chosen
        guard mode != .timetable, let token = TokenStore.read() else { return }
        if mode == .nearby {
            _ = tapped ? await NearbyShared.refresh(tapped: false) : await NearbyShared.refreshUnlessRecent()
            return
        }
        let api = Api(token: token, fast: true)
        let loc = location
        let asked = Date()
        var data: Data?
        var problem: String?
        do {
            data = try await api.next(mode.target!, lat: loc?.lat, lon: loc?.lon, acc: loc?.acc).raw ?? Data()
        } catch let e as ApiError where e.status == 401 {
            return refused(token)
        } catch let e as ApiError {
            problem = e.message
        } catch is DecodingError {
            problem = L("Unexpected response from terminus")
        } catch {
            problem = L("Offline")
        }
        guard TokenStore.read() == token else { return }
        s = slot(id)
        guard s.mode == mode.id else { return }
        if let data {
            s.json = data
            s.fetchedAt = Date()
        } else if let answered = s.fetchedAt, answered >= asked {
            return
        }
        s.error = problem
        s.failedAt = problem.map { _ in Date() }
        s.failedAskedAt = problem.map { _ in asked }
        save(s, id)
    }

    static func refreshChosen(now: Date = Date()) async {
        for id in slots {
            let s = slot(id)
            guard s.chosen != .timetable, let at = s.at, now.timeIntervalSince(at) <= WidgetMode.keep else { continue }
            if let f = s.shownAt, now.timeIntervalSince(f) < WidgetMode.refetch { continue }
            await fetch(slot: id)
        }
    }

    static func swap(from: String, to: String, slot id: String) {
        var s = slot(id)
        s.swap = WidgetSwap.pressed(s.swap, from: from, to: to, now: Date())
        save(s, id)
    }

    static func refused(_ token: String) {
        guard TokenStore.read() == token else { return }
        Kept.forget()
        error = signedOutHere
        NearbyShared.error = signedOutHere
    }

    static func forget() {
        for id in slots + nearbySlots { try? FileManager.default.removeItem(at: file(id)) }
        NearbyShared.forget()
        Owner.files.forget()
        answerAt = nil
        d.removeObject(forKey: "widget.askedAt")
        tapAsked = nil
        error = nil
        failedAt = nil
        failedAskedAt = nil
        drawnFailed = nil
        WidgetReload.forget()
        forgetLocation()
    }

    static func forgetLocation() {
        for k in ["widget.loc.lat", "widget.loc.lon", "widget.loc.acc", "widget.loc.at", "widget.loc.savedAt"] { d.removeObject(forKey: k) }
    }

    static var added: [(code: String, label: String)] {
        struct A: Decodable {
            let code: String
            let label: String
        }
        guard Owner.account.isHere else { return [] }
        let list = d.data(forKey: "added").flatMap { try? JSONDecoder().decode([A].self, from: $0) } ?? []
        return list.map { ($0.code, $0.label) }
    }
}
