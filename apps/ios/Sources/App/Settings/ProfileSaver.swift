import Foundation
import Observation

struct ProfileWire: Sendable {
    var fetch: @Sendable (String) async throws -> (Data, String?)
    var save: @Sendable (String, Data, String?) async throws -> (Data, String?)

    static let api = ProfileWire(
        fetch: { try await Api(token: $0).profileData() },
        save: { try await Api(token: $0).saveProfileData($1, ifMatch: $2) })
}

@MainActor @Observable
final class ProfileSaver {
    private(set) var doc: ProfileDoc?
    @ObservationIgnored private(set) var revision = 0

    @ObservationIgnored var token: () -> String? = { AppModel.shared.token }
    @ObservationIgnored var keepsFailedEdits: () -> Bool = { false }
    @ObservationIgnored var held: () -> Bool = { false }
    @ObservationIgnored var onSaved: (_ saved: ProfileDoc, _ before: ProfileDoc?) -> Void = { _, _ in }
    @ObservationIgnored var onRejected: (_ token: String) -> Void = { _ in }
    @ObservationIgnored var say: (String) -> Void = { _ in }
    @ObservationIgnored var saying: (any Error) -> String = { L("Not saved. %@", failureMessage($0)) }

    @ObservationIgnored private let wire: ProfileWire
    @ObservationIgnored private let wait: Duration
    @ObservationIgnored private var saveTask: Task<Void, Never>?
    @ObservationIgnored private var sending: Task<Void, Never>?
    @ObservationIgnored private var confirmed: ProfileDoc?
    @ObservationIgnored private var version: String?
    @ObservationIgnored private var pending: [(inout ProfileDoc) -> Void] = []
    @ObservationIgnored private var epoch = 0

    init(wire: ProfileWire = .api, wait: Duration = .milliseconds(400), slowAfter: Duration = .seconds(1)) {
        self.wire = wire
        self.wait = wait
        self.slowAfter = slowAfter
    }

    enum Editor { case user, app }
    enum Change { case whole, partOfRun }
    enum Progress: Equatable {
        case slow, saved
        case failed(String)
    }

    @ObservationIgnored var progress: ((Progress) -> Void)?
    @ObservationIgnored private let slowAfter: Duration
    @ObservationIgnored private var slow: Task<Void, Never>?

    private(set) var awaitsAccount = false

    func open(on doc: ProfileDoc) {
        self.doc = doc
        awaitsAccount = true
    }

    private struct Lost {
        var wanted: ProfileDoc
        var keys: Set<String>

        func after(_ changes: [(inout ProfileDoc) -> Void], held: ProfileDoc) -> Lost? {
            var next = self
            for change in changes { change(&next.wanted) }
            next.keys = keys.filter { !held.same($0, as: next.wanted) }
            return next.keys.isEmpty ? nil : next
        }
    }

    @ObservationIgnored private var lost: Lost?
    var hasLost: Bool { lost != nil }
    func forgetLost() { lost = nil }

    private func lose(_ changes: [(inout ProfileDoc) -> Void], held: ProfileDoc) {
        var wanted = held
        for change in changes { change(&wanted) }
        let missing = wanted.json.keys.filter { !held.same($0, as: wanted) }
        lost = Lost(wanted: lost?.wanted ?? held, keys: (lost?.keys ?? []).union(missing)).after(changes, held: held)
    }

    static let tries = 3

    @ObservationIgnored private var pendingByUser = false
    @ObservationIgnored private var changesFor: String?
    @ObservationIgnored private var sendingByUser = false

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
        var shown = saved
        for change in pending { change(&shown) }
        doc = shown
        resume()
    }

    func edit(by editor: Editor = .user, as kind: Change = .partOfRun, _ change: @escaping (inout ProfileDoc) -> Void) {
        guard var next = doc, awaitsAccount || token() != nil else { return }
        next.foundFull = false
        change(&next)
        if next.foundFull { return sayFull() }
        if !saving {
            confirmed = doc
            changesFor = awaitsAccount ? nil : token()
        }
        if editor == .user {
            Timings.begin(.profileSave)
            Timings.begin(.profileShown)
            pendingByUser = true
            if slow == nil, progress != nil {
                slow = Task {
                    try? await Task.sleep(for: slowAfter)
                    if !Task.isCancelled { progress?(.slow) }
                }
            }
        }
        revision += 1
        pending.append(change)
        doc = next
        Timings.reached(.profileShown)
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

    func resume() {
        if saveTask == nil { send() }
    }

    func sendNow() {
        guard saveTask != nil else { return }
        saveTask?.cancel()
        saveTask = nil
        send()
    }

    func flush() async {
        sendNow()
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

    private func sayFull() { say(L("That's the most favourites you can have. Remove one to add another.")) }

    private func doneSaving() {
        slow?.cancel()
        slow = nil
        pendingByUser = false
        sendingByUser = false
        Timings.drop(.profileSave, .profileShown)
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
        var body = base
        for change in changes { change(&body) }
        if body.foundFull { sayFull() }
        let from = version
        let mine = epoch
        let wire = wire
        sending = Task {
            do {
                var (data, tag): (Data, String?)
                var (put, match) = (body, from)
                var tries = 0
                while true {
                    tries += 1
                    do {
                        (data, tag) = try await wire.save(token, put.data, match)
                        guard ProfileDoc(data: data) != nil else { throw URLError(.cannotParseResponse) }
                        break
                    } catch let e as ApiError where e.status == 412 && tries < Self.tries {
                        let (fresh, freshTag) = try await wire.fetch(token)
                        guard current(mine, token) else { return dropped(mine) }
                        guard var latest = ProfileDoc(data: fresh) else { throw URLError(.cannotParseResponse) }
                        if latest.holds(put) {
                            (data, tag) = (fresh, freshTag)
                            break
                        }
                        for change in changes { change(&latest) }
                        if latest.missed { say(L("A class was changed on another device. Check it and try again.")) }
                        if latest.foundFull { sayFull() }
                        (put, match) = (latest, freshTag)
                    } catch let e where Api.mayHaveSaved(e) {
                        guard let (fresh, freshTag) = try? await wire.fetch(token), let now = ProfileDoc(data: fresh) else { throw e }
                        guard current(mine, token) else { return dropped(mine) }
                        guard now.holds(put) else {
                            (confirmed, version) = (now, freshTag)
                            throw e
                        }
                        (data, tag) = (fresh, freshTag)
                        break
                    }
                }
                guard current(mine, token) else { return dropped(mine) }
                sending = nil
                let byUser = sendingByUser
                sendingByUser = false
                guard let saved = ProfileDoc(data: data) else { throw URLError(.cannotParseResponse) }
                version = tag
                let before = confirmed
                revision += 1
                confirmed = saved
                lost = lost?.after(changes, held: saved)
                var shown = saved
                for change in pending { change(&shown) }
                doc = shown
                if !pendingByUser {
                    slow?.cancel()
                    slow = nil
                    if byUser, let progress { progress(.saved) } else { Timings.answered(.profileSave) }
                }
                onSaved(saved, before)
                resume()
            } catch {
                guard current(mine, token) else { return dropped(mine) }
                sending = nil
                sendingByUser = false
                if let e = error as? ApiError, e.status == 401 {
                    saveTask?.cancel()
                    saveTask = nil
                    pending = []
                    doneSaving()
                    onRejected(token)
                    return
                }
                if !pendingByUser { doneSaving() }
                if keepsFailedEdits() {
                    pending.insert(contentsOf: changes, at: 0)
                    say(saying(error))
                    return
                }
                if var shown = confirmed {
                    lose(changes, held: shown)
                    for change in pending { change(&shown) }
                    doc = shown
                }
                let failure = saying(error)
                if let progress { progress(.failed(failure)) } else { say(failure) }
                resume()
            }
        }
    }
}
