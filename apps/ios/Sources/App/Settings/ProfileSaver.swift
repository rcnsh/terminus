import Foundation
import Observation

struct ProfileWire: Sendable {
    var fetch: @Sendable (String) async throws -> (Data, String?)
    var save: @Sendable (String, Data, String?) async throws -> (Data, String?)

    static let tries = 3

    struct Held {
        var doc: ProfileDoc
        var tag: String?
    }

    struct Landed {
        let held: Held
        let refused: ProfileDoc.Refusals
    }

    struct NotLanded: Error {
        let why: any Error
        let held: Held?
    }

    static func mayWorkLater(_ failure: any Error) -> Bool {
        guard let e = failure as? ApiError else { return true }
        return e.status == 429 || e.status >= 500
    }

    static func mayHaveSaved(_ failure: any Error) -> Bool {
        if let e = failure as? ApiError { return e.status >= 500 }
        guard let e = failure as? URLError else { return false }
        return [.networkConnectionLost, .timedOut, .cannotParseResponse].contains(e.code)
    }

    @MainActor
    func change(for token: String, _ change: @escaping ProfileDoc.Change) async throws -> ProfileDoc {
        do {
            guard let landed = try await land([change], on: nil, for: token) else { throw CancellationError() }
            return landed.held.doc
        } catch let failure as NotLanded {
            throw failure.why
        }
    }

    @MainActor
    func land(
        _ changes: [ProfileDoc.Change], on base: Held?, for token: String, while wanted: @MainActor () -> Bool = { true }
    ) async throws -> Landed? {
        var latest: Held?
        do {
            for attempt in 1...Self.tries {
                let held: Held
                if let known = latest ?? base, known.tag != nil {
                    held = known
                } else {
                    held = try await read(token)
                    guard wanted() else { return nil }
                    latest = held
                }
                let body = held.doc.after(changes)
                do {
                    let (data, tag) = try await save(token, body.data, held.tag)
                    guard wanted() else { return nil }
                    guard let saved = ProfileDoc(data: data) else { throw URLError(.cannotParseResponse) }
                    return Landed(held: Held(doc: saved, tag: tag), refused: body.refused)
                } catch let e as ApiError where e.status == 412 && attempt < Self.tries {
                    guard wanted() else { return nil }
                    let fresh = try await read(token)
                    guard wanted() else { return nil }
                    if fresh.doc.holds(body) { return Landed(held: fresh, refused: body.refused) }
                    latest = fresh
                } catch  where Self.mayHaveSaved(error) {
                    guard wanted() else { return nil }
                    guard let now = try? await read(token) else { throw error }
                    guard wanted() else { return nil }
                    latest = now
                    guard now.doc.holds(body) else { throw error }
                    return Landed(held: now, refused: body.refused)
                }
            }
            return nil
        } catch {
            throw NotLanded(why: error, held: latest)
        }
    }

    private func read(_ token: String) async throws -> Held {
        let (data, tag) = try await fetch(token)
        guard let doc = ProfileDoc(data: data) else { throw URLError(.cannotParseResponse) }
        return Held(doc: doc, tag: tag)
    }
}

struct SaveTiming: Sendable {
    var began: @MainActor () -> Void = {}
    var shown: @MainActor () -> Void = {}
    var saved: @MainActor () -> Void = {}
    var dropped: @MainActor () -> Void = {}
}

@MainActor @Observable
final class ProfileSaver {
    private(set) var doc: ProfileDoc?
    @ObservationIgnored private(set) var revision = 0

    enum Editor { case user, app }
    enum Change { case whole, partOfRun }
    enum Keeps: Int, Comparable {
        case nothing, whatMayWorkLater, everything

        static func < (a: Keeps, b: Keeps) -> Bool { a.rawValue < b.rawValue }
    }
    enum Event {
        case slow
        case saved(ProfileDoc, was: ProfileDoc?)
        case settled
        case failed(any Error)
        case turnedAway(ProfileDoc.Refusals)
        case rejected(String)
    }

    @ObservationIgnored var keeps: () -> Keeps = { .nothing }
    @ObservationIgnored var held: () -> Bool = { false }
    @ObservationIgnored var tell: (Event) -> Void = { _ in }

    @ObservationIgnored private let wire: ProfileWire
    @ObservationIgnored private let wait: Duration
    @ObservationIgnored private let slowAfter: Duration
    @ObservationIgnored private let token: () -> String?
    @ObservationIgnored private let timing: SaveTiming
    @ObservationIgnored private var saveTask: Task<Void, Never>?
    @ObservationIgnored private var sending: Task<Void, Never>?
    @ObservationIgnored private var slow: Task<Void, Never>?
    @ObservationIgnored private var confirmed: ProfileDoc?
    @ObservationIgnored private var version: String?
    @ObservationIgnored private var pending: [ProfileDoc.Change] = []
    @ObservationIgnored private var epoch = 0
    @ObservationIgnored private var pendingByUser = false
    @ObservationIgnored private var changesFor: String?
    @ObservationIgnored private var sendingByUser = false
    @ObservationIgnored private var lost: Lost?
    @ObservationIgnored private var sendsAgain = Keeps.nothing

    init(
        wire: ProfileWire = .api, wait: Duration = .milliseconds(400), slowAfter: Duration = .seconds(1), timing: SaveTiming = .app,
        token: @escaping () -> String?
    ) {
        self.wire = wire
        self.wait = wait
        self.slowAfter = slowAfter
        self.timing = timing
        self.token = token
    }

    private(set) var awaitsAccount = false

    func open(on doc: ProfileDoc) {
        self.doc = doc
        awaitsAccount = true
    }

    private struct Lost {
        var wanted: ProfileDoc
        var keys: Set<String>

        func after(_ changes: [ProfileDoc.Change], held: ProfileDoc) -> Lost? {
            var next = self
            next.wanted = wanted.after(changes)
            next.keys = keys.filter { !held.same($0, as: next.wanted, countingRepeats: false) }
            return next.keys.isEmpty ? nil : next
        }
    }

    var hasLost: Bool { lost != nil }
    func forgetLost() { lost = nil }

    private func lose(_ changes: [ProfileDoc.Change], held: ProfileDoc) {
        let wanted = held.after(changes)
        let missing = wanted.json.keys.filter { !held.same($0, as: wanted, countingRepeats: false) }
        lost = Lost(wanted: lost?.wanted ?? held, keys: (lost?.keys ?? []).union(missing)).after(changes, held: held)
    }

    var saving: Bool { saveTask != nil || sending != nil || !pending.isEmpty }

    @discardableResult
    func loaded(_ p: ProfileDoc, tag: String?, askedAt: Int? = nil) -> Bool {
        guard !saving, askedAt == nil || askedAt == revision else { return false }
        doc = p
        version = tag
        return true
    }

    func adopt(_ saved: ProfileDoc, tag: String?) {
        awaitsAccount = false
        revision += 1
        confirmed = saved
        if let tag { version = tag }
        doc = saved.after(pending)
        resume()
    }

    func edit(by editor: Editor = .user, as kind: Change = .partOfRun, _ change: @escaping ProfileDoc.Change) {
        guard let shown = doc, awaitsAccount || token() != nil else { return }
        let next = shown.after([change])
        guard next.refused.isEmpty else { return tell(.turnedAway(next.refused)) }
        guard !(next.json as NSDictionary).isEqual(to: shown.json) else { return sendNow() }
        if !saving {
            confirmed = doc
            changesFor = awaitsAccount ? nil : token()
        }
        if editor == .user {
            timing.began()
            pendingByUser = true
            if slow == nil {
                slow = Task {
                    try? await Task.sleep(for: slowAfter)
                    if !Task.isCancelled, token() != nil { tell(.slow) }
                }
            }
        }
        revision += 1
        pending.append(change)
        askAgain()
        doc = next
        timing.shown()
        saveTask?.cancel()
        saveTask = nil
        if kind == .whole { return send() }
        saveTask = Task {
            try? await Task.sleep(for: wait)
            guard !Task.isCancelled else { return }
            saveTask = nil
            send()
        }
    }

    func residence(_ r: Campus.Residence) -> ProfileDoc.Change {
        let isSaved = [doc, saving ? confirmed : doc].allSatisfy { $0?.livesIn(r) == true }
        return { if isSaved { $0.homeWalkMin = r.walkMin } else { $0.setResidence(r) } }
    }

    func removePlace(_ key: String, by editor: Editor = .user) -> RemovedPlace? {
        guard let place = doc?.places.first(where: { $0.key == key }) else { return nil }
        var removed: RemovedPlace?
        edit(by: editor, as: .whole) { profile in
            let match = profile.places.first { $0.key == key && $0.to == place.to } ?? profile.place(at: place.to)
            if let match { removed = profile.removePlace(key: match.key) }
        }
        return removed
    }

    func resume() {
        if saveTask == nil { send() }
    }

    func sendNow() {
        askAgain()
        saveTask?.cancel()
        saveTask = nil
        send()
    }

    private func askAgain() {
        if sending != nil { sendsAgain = max(sendsAgain, keeps()) }
    }

    func flush() async {
        if saveTask != nil {
            saveTask?.cancel()
            saveTask = nil
            send()
        }
        let mine = epoch
        while let s = sending, mine == epoch { await s.value }
    }

    func reset() {
        saveTask?.cancel()
        saveTask = nil
        sending = nil
        epoch += 1
        awaitsAccount = false
        doc = nil
        confirmed = nil
        version = nil
        pending = []
        lost = nil
        doneSaving()
    }

    private func doneSaving() {
        slow?.cancel()
        slow = nil
        pendingByUser = false
        sendingByUser = false
        timing.dropped()
    }

    private func current(_ mine: Int, _ token: String) -> Bool { mine == epoch && self.token() == token }

    private func dropped(_ mine: Int) {
        if mine == epoch { sending = nil }
    }

    private func send() {
        guard sending == nil, !awaitsAccount, !held(), !pending.isEmpty, let token = token(), let base = confirmed else { return }
        if let changesFor, changesFor != token {
            pending = []
            doc = base
            return doneSaving()
        }
        let changes = pending
        pending = []
        sendingByUser = pendingByUser
        pendingByUser = false
        sendsAgain = .nothing
        let from = ProfileWire.Held(doc: base, tag: version)
        let mine = epoch
        let wire = wire
        sending = Task {
            do {
                let landed = try await wire.land(changes, on: from, for: token) { self.current(mine, token) }
                guard let landed, current(mine, token) else { return dropped(mine) }
                saved(landed, changes)
            } catch {
                guard current(mine, token) else { return dropped(mine) }
                failed(error as? ProfileWire.NotLanded ?? .init(why: error, held: nil), changes, token)
            }
        }
    }

    private func saved(_ landed: ProfileWire.Landed, _ changes: [ProfileDoc.Change]) {
        sending = nil
        let byUser = sendingByUser
        sendingByUser = false
        let before = confirmed
        revision += 1
        (confirmed, version) = (landed.held.doc, landed.held.tag)
        lost = lost?.after(changes, held: landed.held.doc)
        doc = landed.held.doc.after(pending)
        tell(.saved(landed.held.doc, was: before))
        if !pendingByUser {
            slow?.cancel()
            slow = nil
            timing.saved()
            if byUser { tell(.settled) }
        }
        if !landed.refused.isEmpty { tell(.turnedAway(landed.refused)) }
        resume()
    }

    private func failed(_ failure: ProfileWire.NotLanded, _ changes: [ProfileDoc.Change], _ token: String) {
        sending = nil
        let byUser = sendingByUser
        sendingByUser = false
        revision += 1
        if let held = failure.held { (confirmed, version) = (held.doc, held.tag) }
        if let e = failure.why as? ApiError, e.status == 401 {
            saveTask?.cancel()
            saveTask = nil
            pending = []
            doneSaving()
            return tell(.rejected(token))
        }
        let mayWork = ProfileWire.mayWorkLater(failure.why)
        let kept = max(sendsAgain, keeps())
        let keepsThese = kept == .everything || (kept == .whatMayWorkLater && mayWork)
        if keepsThese, sendsAgain != .nothing, mayWork || !pending.isEmpty {
            pending.insert(contentsOf: changes, at: 0)
            pendingByUser = pendingByUser || byUser
            return resume()
        }
        if !pendingByUser { doneSaving() }
        if keepsThese {
            pending.insert(contentsOf: changes, at: 0)
            pendingByUser = pendingByUser || byUser
            return tell(.failed(failure.why))
        }
        if let held = confirmed {
            lose(changes, held: held)
            doc = held.after(pending)
        }
        tell(.failed(failure.why))
        resume()
    }
}
