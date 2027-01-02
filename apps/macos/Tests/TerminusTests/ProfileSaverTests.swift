import Foundation
import Testing

@testable import Terminus

enum ProfileLoss { case reply, request, read, half, halfAndMissing }

final class ProfileAccount: @unchecked Sendable {
    private struct State {
        var profile: [String: Any]
        var version = 1
        var puts: [(body: [String: Any], match: String?)] = []
        var gets = 0
        var refuse: Set<Int> = []
        var breaking: Set<Int> = []
        var losing: ProfileLoss?
        var saveFails: (error: any Error, kept: Bool, from: Int)?
        var readFails: (any Error)?
        var keeps: [String: Any]?
        var elsewhere: [(inout [String: Any]) -> Void] = []
        var holding = false
        var held: [CheckedContinuation<Void, Never>] = []
        var holdingReads = false
        var reads: [CheckedContinuation<Void, Never>] = []
        var onRead: (@MainActor @Sendable () -> Void)?

        var tag: String { "\"\(version)\"" }
    }

    static var start: [String: Any] { ["walkPace": "normal", "homeWalkMin": 5, "preferBus": false] }

    private let lock = NSLock()
    private var state: State

    init(_ profile: [String: Any] = ProfileAccount.start, refusing: Set<Int> = [], breaking: Set<Int> = [], holding: Bool = false) {
        state = State(profile: profile, refuse: refusing, breaking: breaking, holding: holding)
    }

    private func locked<T>(_ f: (inout State) throws -> T) rethrows -> T {
        lock.lock()
        defer { lock.unlock() }
        return try f(&state)
    }

    var profile: [String: Any] { locked { $0.profile } }
    var waiting: Int { locked { $0.held.count } }
    var tag: String { locked { $0.tag } }
    var puts: [(body: [String: Any], match: String?)] { locked { $0.puts } }
    var gets: Int { locked { $0.gets } }
    var readsWaiting: Int { locked { $0.reads.count } }

    func lose(_ what: ProfileLoss) { locked { $0.losing = what } }
    func failSaves(_ error: any Error, kept: Bool, from n: Int = 1) { locked { $0.saveFails = (error, kept, n) } }
    func failReads(_ error: any Error) { locked { $0.readFails = error } }
    func mend() { locked { ($0.saveFails, $0.readFails, $0.losing) = (nil, nil, nil) } }
    func keepInstead(_ profile: [String: Any]) { locked { $0.keeps = profile } }
    func beforeTheNextSave(_ change: @escaping (inout [String: Any]) -> Void = { $0["clock"] = "24" }) {
        locked { $0.elsewhere.append(change) }
    }
    func whenRead(_ f: (@MainActor @Sendable () -> Void)?) { locked { $0.onRead = f } }
    func holdReads() { locked { $0.holdingReads = true } }

    func changeElsewhere(_ key: String = "clock", _ value: Any = "24") {
        locked {
            $0.profile[key] = value
            $0.version += 1
        }
    }

    func release() {
        let waiting = locked { s in
            s.holding = false
            defer { s.held = [] }
            return s.held
        }
        waiting.forEach { $0.resume() }
    }

    func releaseFirst() { locked { $0.held.removeFirst() }.resume() }

    func releaseReads() {
        let waiting = locked { s in
            s.holdingReads = false
            defer { s.reads = [] }
            return s.reads
        }
        waiting.forEach { $0.resume() }
    }

    var wire: ProfileWire {
        ProfileWire(fetch: { _ in try await self.read() }, save: { _, body, match in try await self.save(body, match) })
    }

    private func read() async throws -> (Data, String?) {
        locked { $0.gets += 1 }
        await withCheckedContinuation { waiting in
            let held = locked { s in
                if s.holdingReads { s.reads.append(waiting) }
                return s.holdingReads
            }
            if !held { waiting.resume() }
        }
        if let seen = locked({ $0.onRead }) { await MainActor.run(body: seen) }
        return try locked { s in
            if let e = s.readFails { throw e }
            if s.losing == .read, !s.puts.isEmpty { throw URLError(.timedOut) }
            return (try JSONSerialization.data(withJSONObject: s.profile), s.tag)
        }
    }

    private func save(_ body: Data, _ match: String?) async throws -> (Data, String?) {
        let sent = try JSONSerialization.jsonObject(with: body) as? [String: Any] ?? [:]
        let n = locked { s in
            s.puts.append((sent, match))
            return s.puts.count
        }
        await withCheckedContinuation { waiting in
            let held = locked { s in
                if s.holding { s.held.append(waiting) }
                return s.holding
            }
            if !held { waiting.resume() }
        }
        return try locked { s in
            if s.refuse.contains(n) { throw ApiError(status: 400, message: "Broken.") }
            if s.breaking.contains(n) { throw ApiError(status: 500, message: "Broken.") }
            if !s.elsewhere.isEmpty {
                s.elsewhere.removeFirst()(&s.profile)
                s.version += 1
            }
            if let match, match != s.tag { throw ApiError(status: 412, message: "changed") }
            if s.losing == .request { throw URLError(.timedOut) }
            if let fails = s.saveFails, n >= fails.from, !fails.kept { throw fails.error }
            if s.losing == .halfAndMissing { return (body.prefix(body.count / 2), nil) }
            s.profile = Self.tidied(s.keeps ?? sent)
            s.version += 1
            if let fails = s.saveFails, n >= fails.from { throw fails.error }
            if s.losing == .half { return (body.prefix(body.count / 2), s.tag) }
            if s.losing != nil { throw URLError(.networkConnectionLost) }
            return (try JSONSerialization.data(withJSONObject: s.profile), s.tag)
        }
    }

    private static func tidied(_ sent: [String: Any]) -> [String: Any] {
        var profile = sent
        if let list = profile["places"] as? [[String: Any]] {
            profile["places"] = list.map { $0.merging(["label": oneLine($0["label"])]) { $1 } }
        }
        guard let list = profile["manual"] as? [[String: Any]] else { return profile }
        let at = { (c: [String: Any]) in (c["day"] as? Int ?? 0) * 1_440 + (c["arriveByMin"] as? Int ?? 0) }
        profile["manual"] = list.sorted { at($0) < at($1) }.map { c in
            let venue = String((c["venue"] as? String ?? "").prefix(40))
            return c.merging(["label": oneLine(c["label"]), "venue": oneLine(venue)]) { $1 }
        }
        return profile
    }
}

private func oneLine(_ text: Any?) -> String {
    let text = (text as? String ?? "").replacingOccurrences(of: #"[\s\uFEFF\x00-\x1f\x7f]+"#, with: " ", options: .regularExpression)
    return text.trimmingCharacters(in: CharacterSet(charactersIn: " "))
}

private func broken(_ status: Int) -> ApiError { ApiError(status: status, message: "Broken.", retryAfter: status == 503 ? 30 : nil) }

private enum Heard: Equatable {
    case slow, saved, settled, classChanged, favouritesFull
    case failed(String)
    case rejected(String)
}

@MainActor private final class Rider {
    let account: ProfileAccount
    let saver: ProfileSaver
    var heard: [Heard] = []
    var token: String? = "t"

    init(
        _ account: ProfileAccount = ProfileAccount(), tag: String? = "\"1\"", shows shown: [String: Any]? = nil,
        wait: Duration = .milliseconds(60),
        slowAfter: Duration = .seconds(600), loaded: Bool = true
    ) {
        self.account = account
        var read: () -> String? = { nil }
        saver = ProfileSaver(wire: account.wire, wait: wait, slowAfter: slowAfter, timing: SaveTiming()) { read() }
        read = { [weak self] in self?.token }
        saver.tell = { [weak self] in
            guard let self else { return }
            switch $0 {
            case .slow: heard.append(.slow)
            case .saved: heard.append(.saved)
            case .settled: heard.append(.settled)
            case .failed(let error): heard.append(.failed((error as? ApiError)?.message ?? "\((error as? URLError)?.code.rawValue ?? 0)"))
            case .turnedAway(let why):
                if why.contains(.classChanged) { heard.append(.classChanged) }
                if why.contains(.favouritesFull) { heard.append(.favouritesFull) }
            case .rejected(let token): heard.append(.rejected(token))
            }
        }
        if loaded { saver.loaded(ProfileDoc(shown ?? account.profile), tag: tag) }
    }

    var doc: ProfileDoc { saver.doc ?? ProfileDoc([:]) }
    var failed: Bool { heard.contains { if case .failed = $0 { true } else { false } } }
    var tags: [String?] { account.puts.map(\.match) }
    var kept: ProfileDoc { ProfileDoc(account.profile) }

    func tap(_ change: @escaping ProfileDoc.Change) { saver.edit(as: .whole, change) }
    func step(_ change: @escaping ProfileDoc.Change) { saver.edit(as: .partOfRun, change) }

    func saved(_ change: @escaping ProfileDoc.Change) async {
        tap(change)
        await saver.flush()
    }
}

private let saved: [Heard] = [.saved, .settled]

private let doubtful: [any Error] = [
    broken(500), broken(502), broken(503), URLError(.timedOut), URLError(.networkConnectionLost), URLError(.cannotParseResponse),
]

private let certain: [any Error] = [
    broken(400), broken(413), broken(429), URLError(.notConnectedToInternet), URLError(.cannotFindHost), URLError(.cannotConnectToHost),
    URLError(.secureConnectionFailed),
]

private func lab(_ to: String = "UTOWN", _ more: [String: Any] = [:]) -> [String: Any] {
    ["day": 2, "arriveByMin": 600, "to": to, "label": "Lab", "venue": ""].merging(more) { $1 }
}

private func favourites(_ n: Int) -> [[String: Any]] {
    (0..<n).map { ["key": "p\($0)", "label": "P\($0)", "to": "STOP\($0)"] }
}

@MainActor @Suite struct ProfileSaverTests {
    @Test func aRefusedSaveKeepsTheTimetableImportedWhileItWasSending() async {
        let account = ProfileAccount(refusing: [1], holding: true)
        let rider = Rider(account)
        rider.tap { $0.walkPace = "fast" }
        await until { account.puts.count == 1 }
        account.changeElsewhere("trips", [lab()])
        rider.saver.adopt(ProfileDoc(account.profile), tag: account.tag)
        account.release()
        await rider.saver.flush()
        #expect(rider.failed && rider.doc.trips.count == 1)
        await rider.saved { $0.walkPace = "slow" }
        #expect(account.gets == 0 && rider.kept.trips.count == 1)
    }

    @Test func aRetryKeepsTheProfileItJustReadWhenTheSaveIsRefused() async {
        let account = ProfileAccount(refusing: [2])
        let rider = Rider(account)
        account.changeElsewhere("places", favourites(1))
        await rider.saved { $0.walkPace = "fast" }
        #expect(rider.failed && rider.doc.walkPace == "normal")
        #expect(rider.doc.places == rider.kept.places)
        await rider.saved { $0.walkPace = "slow" }
        #expect(account.gets == 1 && rider.kept.walkPace == "slow")
    }

    @Test func theSameFavouriteAddedElsewhereSurvivesOnce() async {
        let account = ProfileAccount()
        let rider = Rider(account)
        account.changeElsewhere("places", [["key": "food", "label": "Frontier", "to": "FRONTIER-FOOD"]])
        await rider.saved { $0.addPlace(label: "Frontier", to: "FRONTIER-FOOD") }
        #expect(rider.kept.places.map(\.key) == ["food"] && rider.heard == saved)
    }

    @Test func aTapIsShownAtOnceAndSentInOneRequest() async {
        let rider = Rider()
        rider.tap { $0.walkPace = "fast" }
        #expect(rider.doc.walkPace == "fast" && rider.heard.isEmpty && rider.saver.saving)
        await rider.saver.flush()
        #expect(rider.tags == ["\"1\""] && rider.account.gets == 0)
        #expect(rider.heard == saved && !rider.saver.saving)
    }

    @Test func tenQuickTapsMakeTwoSavesAndTheLastOneWins() async {
        let rider = Rider(ProfileAccount(holding: true))
        for i in 1...10 {
            rider.tap { $0.homeWalkMin = i }
            await Task.yield()
        }
        rider.account.release()
        await rider.saver.flush()
        #expect(rider.account.puts.compactMap { $0.body["homeWalkMin"] as? Int } == [1, 10])
        #expect(rider.doc.homeWalkMin == 10 && rider.kept.homeWalkMin == 10)
        #expect(rider.heard == [.saved, .saved, .settled], "settled once, after the last")
    }

    @Test func aRunOfStepsIsHeldAndMakesOneSave() async throws {
        let rider = Rider(wait: .milliseconds(150))
        for min in 6...9 { rider.step { $0.homeWalkMin = min } }
        #expect(rider.doc.homeWalkMin == 9)
        try await Task.sleep(for: .milliseconds(50))
        #expect(rider.account.puts.isEmpty)
        await until { !rider.saver.saving }
        #expect(rider.account.puts.count == 1 && rider.kept.homeWalkMin == 9)
    }

    @Test func aTapTakesTheStepsThatWereWaitingWithIt() async {
        let rider = Rider(wait: .seconds(30))
        rider.step { $0.homeWalkMin = 6 }
        rider.step { $0.homeWalkMin = 7 }
        rider.tap { $0.walkPace = "fast" }
        await rider.saver.flush()
        #expect(rider.account.puts.count == 1)
        #expect(rider.kept.homeWalkMin == 7 && rider.kept.walkPace == "fast")
    }

    @Test func leavingThePageSendsAStepAtOnce() async {
        let rider = Rider(wait: .seconds(30))
        rider.step { $0.homeWalkMin = 9 }
        rider.saver.sendNow()
        await until { rider.account.puts.count == 1 }
        await rider.saver.flush()
        #expect(rider.kept.homeWalkMin == 9)
    }

    @Test func aChangeDuringASaveIsSentAfterItOnWhatWasSaved() async {
        let rider = Rider(ProfileAccount(holding: true))
        rider.tap { $0.walkPace = "fast" }
        await until { rider.account.puts.count == 1 }
        rider.tap { $0.preferBus = true }
        #expect(rider.doc.walkPace == "fast" && rider.doc.preferBus)
        await Task.yield()
        #expect(rider.account.puts.count == 1 && rider.heard.isEmpty)
        rider.account.release()
        await rider.saver.flush()
        #expect(rider.tags == ["\"1\"", "\"2\""])
        #expect(rider.kept.walkPace == "fast" && rider.kept.preferBus)
        #expect(rider.heard == [.saved, .saved, .settled])
    }

    @Test func aFailureGivesBackOnlyWhatFailedAndSendsTheRest() async {
        let rider = Rider(ProfileAccount(refusing: [1], holding: true))
        rider.tap { $0.walkPace = "fast" }
        await until { rider.account.puts.count == 1 }
        rider.tap { $0.preferBus = true }
        rider.account.release()
        await until { rider.failed }
        #expect(rider.doc.walkPace == "normal" && rider.doc.preferBus)
        await rider.saver.flush()
        #expect(rider.heard == [.failed("Broken."), .saved, .settled])
        #expect(rider.kept.walkPace == "normal" && rider.kept.preferBus)
    }

    @Test func aLostChoiceIsRememberedUntilItIsMadeAgainAndSaved() async {
        let rider = Rider(ProfileAccount(refusing: [1], holding: true))
        rider.tap { $0.walkPace = "fast" }
        await until { rider.account.puts.count == 1 }
        rider.tap { $0.preferBus = true }
        rider.account.release()
        await rider.saver.flush()
        #expect(rider.saver.hasLost, "the other choice saving does not hide it")
        await rider.saved { $0.publicBuses = true }
        #expect(rider.saver.hasLost)
        await rider.saved { $0.walkPace = "slow" }
        #expect(!rider.saver.hasLost, "the pace is chosen again and saved")
    }

    @Test func aLostChoiceIsForgottenWhenTheAppSaysSo() async {
        let rider = Rider(ProfileAccount(refusing: [1]))
        await rider.saved { $0.walkPace = "fast" }
        #expect(rider.saver.hasLost)
        rider.saver.forgetLost()
        #expect(!rider.saver.hasLost)
    }

    @Test func aChoiceMadeAgainWhileTheFirstIsFailingIsNotLost() async {
        let rider = Rider(ProfileAccount(refusing: [1], holding: true))
        rider.tap { $0.addManual(ProfileTrip(lab())) }
        await until { rider.account.puts.count == 1 }
        rider.tap { $0.addManual(ProfileTrip(lab())) }
        rider.account.release()
        await rider.saver.flush()
        #expect(rider.failed && !rider.saver.hasLost)
        #expect(rider.doc.classes.count == 1)
    }

    @Test func anotherFavouriteSavedDoesNotStandInForTheOneThatWasLost() async {
        let rider = Rider(ProfileAccount(refusing: [1]))
        await rider.saved { $0.addPlace(label: "Gym", to: "COM3") }
        await rider.saved { $0.addPlace(label: "Pool", to: "UTOWN") }
        #expect(rider.doc.places.map(\.label) == ["Pool"] && rider.saver.hasLost)
    }

    @Test func aSlowSaveSaysSoOnceAndTheAppsOwnEditsSayNothing() async {
        let rider = Rider(ProfileAccount(holding: true), slowAfter: .milliseconds(40))
        rider.tap { $0.walkPace = "fast" }
        #expect(rider.heard.isEmpty)
        await until { !rider.heard.isEmpty }
        rider.tap { $0.preferBus = true }
        rider.account.release()
        await rider.saver.flush()
        #expect(rider.heard == [.slow, .saved, .saved, .settled])
        rider.saver.edit(by: .app, as: .whole) { $0.walkPace = "slow" }
        await rider.saver.flush()
        #expect(rider.heard == [.slow, .saved, .saved, .settled, .saved])
    }

    @Test func aQuickSaveNeverSaysItIsSlow() async throws {
        let rider = Rider(slowAfter: .milliseconds(40))
        await rider.saved { $0.walkPace = "fast" }
        try await Task.sleep(for: .milliseconds(120))
        #expect(rider.heard == saved)
    }

    @Test func anotherDevicesChangeIsReadOnceAndKept() async {
        let rider = Rider()
        rider.account.changeElsewhere()
        await rider.saved { $0.walkPace = "fast" }
        #expect(rider.tags == ["\"1\"", "\"2\""] && rider.account.gets == 1)
        #expect(rider.doc.clock == "24" && rider.doc.walkPace == "fast" && rider.heard == saved)
    }

    @Test func twoChangesElsewhereInARowStillSave() async {
        let rider = Rider()
        rider.account.beforeTheNextSave()
        rider.account.beforeTheNextSave { $0["dayStartMin"] = 420 }
        await rider.saved { $0.walkPace = "slow" }
        #expect(rider.account.puts.count == 3 && rider.account.gets == 2)
        #expect(rider.doc.walkPace == "slow" && rider.doc.clock == "24" && rider.doc.dayStartMin == 420 && rider.heard == saved)
    }

    @Test func aProfileThatKeepsChangingIsGivenUpAfterThreeTries() async {
        let rider = Rider()
        for _ in 1...5 { rider.account.beforeTheNextSave() }
        await rider.saved { $0.walkPace = "fast" }
        #expect(rider.account.puts.count == 3 && rider.account.gets == 2 && rider.heard == [.failed("changed")])
        #expect(rider.doc.walkPace == "normal" && rider.kept.walkPace == "normal")
    }

    @Test func aProfileWithNoVersionIsReadBeforeItIsSaved() async {
        let rider = Rider(tag: nil)
        rider.account.changeElsewhere()
        await rider.saved { $0.walkPace = "fast" }
        #expect(rider.tags == ["\"2\""] && rider.account.gets == 1)
        #expect(rider.kept.clock == "24" && rider.kept.walkPace == "fast")
    }

    @Test func aSaveTheServerKeptThoughTheReplyWasLostIsSaved() async {
        for error in doubtful {
            let rider = Rider()
            rider.account.failSaves(error, kept: true)
            rider.step { $0.homeWalkMin += 1 }
            await rider.saver.flush()
            #expect(rider.heard == saved && rider.doc.homeWalkMin == 6, "\(error)")
            #expect(rider.account.puts.count == 1 && rider.account.gets == 1, "\(error)")
        }
    }

    @Test func aSaveWhoseReplyIsCutPartwayIsSavedOnce() async {
        let account = ProfileAccount(ProfileAccount.start.merging(["manual": [lab("UTOWN", ["day": 3, "label": "GEA1000"])]]) { $1 })
        account.lose(.half)
        let rider = Rider(account, tag: nil)
        await rider.saved { $0.addManual(ProfileTrip(lab())) }
        #expect(rider.heard == saved)
        #expect(rider.doc.classes.map(\.trip.label) == ["Lab", "GEA1000"])
        #expect(account.puts.count == 1 && account.gets == 2)
    }

    @Test(arguments: [ProfileLoss.request, .read, .halfAndMissing]) func aSaveTheServerDoesNotShowIsNotSaved(_ loss: ProfileLoss) async {
        let rider = Rider()
        rider.account.lose(loss)
        await rider.saved { $0.walkPace = "fast" }
        #expect(rider.doc.walkPace == "normal" && rider.failed && rider.saver.hasLost)
        #expect(rider.account.puts.count == 1 && rider.account.gets == 1)
    }

    @Test func aSaveTheServerDroppedShowsWhatItHasAndTheNextChangeStartsThere() async {
        for error in doubtful {
            let rider = Rider()
            rider.account.failSaves(error, kept: false)
            rider.account.whenRead { [account = rider.account] in
                account.whenRead(nil)
                account.changeElsewhere()
            }
            rider.step { $0.homeWalkMin += 1 }
            await rider.saver.flush()
            #expect(rider.heard.count == 1 && rider.failed, "\(error)")
            #expect(rider.doc.homeWalkMin == 5 && rider.doc.clock == "24", "the other device's change shows: \(error)")
            #expect(rider.account.puts.count == 1 && rider.account.gets == 1, "\(error)")
            rider.account.mend()
            rider.step { $0.homeWalkMin += 1 }
            await rider.saver.flush()
            #expect(rider.tags == ["\"1\"", "\"2\""] && rider.account.gets == 1, "\(error)")
            #expect(rider.doc.homeWalkMin == 6 && rider.kept.clock == "24", "\(error)")
        }
    }

    @Test func aReadThatFailsLeavesTheSavesOwnReasonAndTheNextTapCountsOnce() async {
        for read in [URLError(.notConnectedToInternet), ApiError(status: 500, message: "The read broke.")] as [any Error] {
            let rider = Rider()
            rider.account.failSaves(broken(502), kept: true)
            rider.account.failReads(read)
            rider.step { $0.homeWalkMin += 1 }
            await rider.saver.flush()
            #expect(rider.heard == [.failed("Broken.")] && rider.doc.homeWalkMin == 5)
            #expect(rider.account.puts.count == 1 && rider.account.gets == 1)
            rider.account.mend()
            rider.step { $0.homeWalkMin += 1 }
            await rider.saver.flush()
            #expect(rider.doc.homeWalkMin == 6 && rider.kept.homeWalkMin == 6, "not 7: the first tap had been kept")
            #expect(rider.account.gets == 2)
            await rider.saved { $0.walkPace = "fast" }
            #expect(rider.kept.homeWalkMin == 6 && rider.kept.walkPace == "fast")
        }
    }

    @Test func aSaveRefusedOrNeverSentIsNotReadAfter() async {
        for error in certain {
            let rider = Rider()
            rider.account.failSaves(error, kept: false)
            rider.step { $0.homeWalkMin += 1 }
            await rider.saver.flush()
            #expect(rider.heard.count == 1 && rider.failed && rider.doc.homeWalkMin == 5, "\(error)")
            #expect(rider.account.puts.count == 1 && rider.account.gets == 0, "\(error)")
        }
    }

    @Test func aSaveMadeAgainAfterAnotherDevicesAndThenBrokenIsReadOnceMore() async {
        let rider = Rider()
        rider.account.changeElsewhere()
        rider.account.failSaves(broken(502), kept: true, from: 2)
        await rider.saved { $0.homeWalkMin = 6 }
        #expect(rider.doc.homeWalkMin == 6 && rider.doc.clock == "24" && rider.heard == saved)
        #expect(rider.account.puts.count == 2 && rider.account.gets == 2)
    }

    @Test func aChangeMadeDuringTheReadIsKeptAndSentOnceAfterIt() async {
        let rider = Rider(wait: .seconds(30))
        rider.account.failSaves(broken(502), kept: true)
        rider.account.holdReads()
        rider.step { $0.homeWalkMin = 6 }
        rider.saver.sendNow()
        await until { rider.account.readsWaiting == 1 }
        rider.account.mend()
        rider.tap { $0.walkPace = "fast" }
        rider.account.releaseReads()
        await rider.saver.flush()
        #expect(rider.doc.homeWalkMin == 6 && rider.doc.walkPace == "fast" && !rider.failed)
        #expect(rider.tags == ["\"1\"", "\"2\""] && rider.account.gets == 1)
    }

    @Test(arguments: [true, false]) func nothingIsKeptOrSaidOnceTheAccountHasChanged(_ readFails: Bool) async throws {
        let rider = Rider()
        rider.account.failSaves(broken(502), kept: false)
        rider.account.holdReads()
        rider.tap { $0.homeWalkMin = 6 }
        await until { rider.account.readsWaiting == 1 }
        rider.account.changeElsewhere()
        if readFails { rider.account.failReads(URLError(.timedOut)) }
        rider.token = "someone-else"
        rider.account.releaseReads()
        try await Task.sleep(for: .milliseconds(100))
        #expect(rider.doc.clock != "24" && rider.heard.isEmpty)
        #expect(rider.account.puts.count == 1)
    }

    @Test(arguments: [true, false]) func aReplyForAnAccountThatWasResetIsToldNothing(_ kept: Bool) async throws {
        let rider = Rider()
        rider.account.failSaves(broken(500), kept: kept)
        rider.account.holdReads()
        rider.tap { $0.homeWalkMin = 6 }
        await until { rider.account.readsWaiting == 1 }
        rider.saver.reset()
        rider.token = "someone-else"
        rider.saver.loaded(ProfileDoc(["walkPace": "slow", "homeWalkMin": 9]), tag: "b1")
        rider.account.releaseReads()
        try await Task.sleep(for: .milliseconds(100))
        #expect(rider.heard.isEmpty && rider.doc.homeWalkMin == 9 && rider.doc.walkPace == "slow")
    }

    @Test func changesWaitingAreNotSentWithAnotherToken() async {
        let rider = Rider(wait: .seconds(30))
        rider.step { $0.walkPace = "fast" }
        rider.token = "someone-else"
        await rider.saver.flush()
        #expect(rider.account.puts.isEmpty && rider.doc.walkPace == "normal" && !rider.saver.saving)
    }

    @Test func aSlowSaveSaysNothingOnceTheAccountHasGone() async throws {
        let rider = Rider(ProfileAccount(holding: true), slowAfter: .milliseconds(40))
        rider.tap { $0.walkPace = "fast" }
        rider.token = nil
        try await Task.sleep(for: .milliseconds(120))
        rider.account.release()
        try await Task.sleep(for: .milliseconds(50))
        #expect(rider.heard.isEmpty)
    }

    @Test func nothingCanBeChangedWithoutAnAccountOrAProfile() async {
        let signedOut = Rider()
        signedOut.token = nil
        await signedOut.saved { $0.walkPace = "fast" }
        #expect(signedOut.doc.walkPace == "normal" && signedOut.account.puts.isEmpty)
        let unloaded = Rider(loaded: false)
        await unloaded.saved { $0.walkPace = "fast" }
        #expect(unloaded.saver.doc == nil && unloaded.account.puts.isEmpty)
    }

    @Test func aRefusedTokenDropsWhatWasWaitingAndTellsTheApp() async {
        let rider = Rider(ProfileAccount(holding: true))
        rider.account.failSaves(ApiError(status: 401, message: "Signed out."), kept: false)
        rider.tap { $0.walkPace = "fast" }
        await until { rider.account.puts.count == 1 }
        rider.tap { $0.preferBus = true }
        rider.account.release()
        await rider.saver.flush()
        #expect(rider.heard == [.rejected("t")] && rider.account.puts.count == 1 && !rider.saver.saving)
    }

    @Test func aProfileAskedForBeforeAnEditDoesNotUndoIt() async {
        let rider = Rider()
        let old = ProfileDoc(ProfileAccount.start)
        let beforeTheEdit = rider.saver.revision
        rider.tap { $0.walkPace = "fast" }
        let beforeTheReply = rider.saver.revision
        #expect(!rider.saver.loaded(old, tag: "\"1\""), "while it is saving")
        await rider.saver.flush()
        #expect(!rider.saver.loaded(old, tag: "\"1\"", askedAt: beforeTheEdit))
        #expect(!rider.saver.loaded(old, tag: "\"1\"", askedAt: beforeTheReply))
        #expect(rider.doc.walkPace == "fast")
        let beforeTheImport = rider.saver.revision
        rider.saver.adopt(ProfileDoc(["walkPace": "slow"]), tag: "\"9\"")
        #expect(!rider.saver.loaded(old, tag: "\"1\"", askedAt: beforeTheImport))
        #expect(rider.doc.walkPace == "slow")
        #expect(rider.saver.loaded(old, tag: "\"10\"", askedAt: rider.saver.revision))
    }

    @Test func aProfileAskedForBeforeAFailedSaveDoesNotUndoWhatWasReadAfterIt() async {
        let rider = Rider()
        rider.account.failSaves(broken(502), kept: false)
        rider.account.changeElsewhere()
        rider.tap { $0.walkPace = "fast" }
        let asked = rider.saver.revision
        await rider.saver.flush()
        #expect(!rider.saver.loaded(ProfileDoc(ProfileAccount.start), tag: "\"1\"", askedAt: asked))
        #expect(rider.doc.clock == "24")
    }

    @Test func aProfileOpenedBeforeItsAccountKeepsEditsUntilTheAccountComes() async {
        let rider = Rider(loaded: false)
        rider.token = nil
        rider.saver.open(on: ProfileDoc(["walkPace": "normal"]))
        rider.tap { $0.walkPace = "fast" }
        await rider.saver.flush()
        #expect(rider.saver.awaitsAccount && rider.doc.walkPace == "fast" && rider.account.puts.isEmpty)
        rider.token = "t"
        rider.saver.adopt(ProfileDoc(rider.account.profile), tag: rider.account.tag)
        await rider.saver.flush()
        #expect(!rider.saver.awaitsAccount && rider.kept.walkPace == "fast" && rider.kept.homeWalkMin == 5)
        #expect(rider.heard == saved)
    }

    @Test func savesAreHeldWhileTheAppSaysSo() async {
        let rider = Rider()
        var importing = true
        rider.saver.held = { importing }
        await rider.saved { $0.walkPace = "fast" }
        #expect(rider.account.puts.isEmpty && rider.doc.walkPace == "fast" && rider.saver.saving)
        importing = false
        rider.saver.adopt(ProfileDoc(["walkPace": "normal", "trips": [lab()]]), tag: "\"1\"")
        await rider.saver.flush()
        #expect(rider.kept.walkPace == "fast" && rider.kept.trips.count == 1)
    }

    @Test func aFailedEditTheAppKeepsStaysShownAndIsSentAgain() async {
        let rider = Rider(ProfileAccount(refusing: [1]))
        rider.saver.keeps = { .everything }
        await rider.saved { $0.walkPace = "fast" }
        #expect(rider.heard == [.failed("Broken.")] && rider.doc.walkPace == "fast" && rider.saver.saving && !rider.saver.hasLost)
        rider.saver.resume()
        await rider.saver.flush()
        #expect(rider.kept.walkPace == "fast" && !rider.saver.saving)
    }

    private func choosing(
        breaking: Set<Int>, keeps: ProfileSaver.Keeps = .whatMayWorkLater, _ during: (Rider) -> Void
    ) async -> Rider {
        let rider = Rider(ProfileAccount(breaking: breaking, holding: true), wait: .seconds(600))
        rider.saver.keeps = { keeps }
        rider.tap { $0.setHomeStops(["KR-MRT"]) }
        await until { rider.account.waiting == 1 }
        during(rider)
        rider.account.release()
        await rider.saver.flush()
        return rider
    }

    private func homes(_ rider: Rider) -> [[String]] { rider.account.puts.map { ProfileDoc($0.body).homeStops } }

    private static let another: [String: Any] = ["stops": ["COM3"], "residence": NSNull()]
    private static let choices: [(ProfileDoc.Change, [String])] = [
        ({ $0.setHomeStops(["KR-MRT"]) }, ["KR-MRT"]),
        ({ $0.json["home"] = ["stops": ["PGPR", "PGP"], "residence": "PGP"] }, ["PGPR", "PGP"]),
    ]

    @Test(arguments: [0, 1]) func onceAHomeIsSavedAPressOrTheSameChoiceLeavesAnotherDevicesNewerOne(_ i: Int) async {
        let (choose, _) = Self.choices[i]
        let rider = Rider(ProfileAccount())
        rider.saver.keeps = { .whatMayWorkLater }
        await rider.saved(choose)
        rider.account.changeElsewhere("home", Self.another)
        rider.account.changeElsewhere("homeWalkMin", 11)
        rider.saver.sendNow()
        await rider.saver.flush()
        await rider.saved(choose)
        #expect(rider.account.puts.count == 1 && rider.kept.homeStops == ["COM3"] && !rider.saver.saving)
        await rider.saved { $0.walkPace = "fast" }
        #expect(rider.kept.homeStops == ["COM3"] && rider.kept.homeWalkMin == 11 && rider.kept.walkPace == "fast")
    }

    @Test(arguments: [0, 1]) func aNewWalkAndANewHomeDoNotCarryEachOther(_ i: Int) async {
        let (choose, stops) = Self.choices[i]
        let walk = Rider(ProfileAccount())
        await walk.saved(choose)
        walk.account.changeElsewhere("home", Self.another)
        await walk.saved { $0.homeWalkMin = 9 }
        #expect(walk.kept.homeStops == ["COM3"] && walk.kept.homeWalkMin == 9)
        let home = Rider(ProfileAccount())
        await home.saved { $0.homeWalkMin = 9 }
        home.account.changeElsewhere("homeWalkMin", 11)
        await home.saved(choose)
        #expect(home.kept.homeStops == stops && home.kept.homeWalkMin == 11)
    }

    @Test(arguments: [0, 1]) func aHomeThatFailedToSaveOrOnePickedAfterItWinsOverAnotherDevices(_ i: Int) async {
        let (choose, stops) = Self.choices[i]
        let rider = await choosing(breaking: [1]) { _ in }
        rider.account.changeElsewhere("home", Self.another)
        await rider.saved(choose)
        #expect(rider.kept.homeStops == stops && rider.account.puts.count == 3 && !rider.saver.saving)
    }

    @Test func aResidencePickedAgainAfterANewWalkCarriesTheHomeOnlyWhileItIsNotSaved() async throws {
        let pgp = try JSONDecoder().decode(
            Campus.Residence.self, from: Data(#"{"code":"PGP","name":"PGP","stops":["PGPR","PGP"],"walkMin":3}"#.utf8))
        let rider = Rider(ProfileAccount())
        await rider.saved(rider.saver.residence(pgp))
        await rider.saved { $0.homeWalkMin = 9 }
        rider.account.changeElsewhere("home", Self.another)
        await rider.saved(rider.saver.residence(pgp))
        #expect(rider.kept.homeStops == ["COM3"] && rider.kept.homeWalkMin == 3)
        let waits = Rider(ProfileAccount(refusing: [1], holding: true))
        waits.tap(waits.saver.residence(pgp))
        await until { waits.account.waiting == 1 }
        waits.tap { $0.homeWalkMin = 9 }
        waits.tap(waits.saver.residence(pgp))
        waits.account.release()
        await waits.saver.flush()
        #expect(waits.kept.homeStops == ["PGPR", "PGP"] && waits.kept.homeWalkMin == 3)
    }

    private func twoResidences() throws -> [Campus.Residence] {
        let json =
            #"[{"code":"PGP","name":"PGP","stops":["PGPR","PGP"],"walkMin":3},{"code":"UTR","name":"UTR","stops":["UTOWN"],"walkMin":3}]"#
        return try JSONDecoder().decode([Campus.Residence].self, from: Data(json.utf8))
    }

    @Test func theSavedResidencePickedAgainRightAfterAnotherIsTheOneKept() async throws {
        let residences = try twoResidences()
        let rider = Rider(ProfileAccount())
        await rider.saved(rider.saver.residence(residences[0]))
        rider.tap(rider.saver.residence(residences[1]))
        rider.tap(rider.saver.residence(residences[0]))
        #expect(rider.doc.homeStops == ["PGPR", "PGP"])
        await rider.saver.flush()
        #expect(rider.kept.homeStops == ["PGPR", "PGP"] && !rider.saver.saving)
    }

    @Test func anotherResidenceWithTheSameUsualWalkIsSavedWithItOverOneSetOnAnotherDevice() async throws {
        let residences = try twoResidences()
        let rider = Rider(ProfileAccount())
        await rider.saved(rider.saver.residence(residences[0]))
        rider.account.changeElsewhere("home", Self.another)
        rider.account.changeElsewhere("homeWalkMin", 8)
        await rider.saved(rider.saver.residence(residences[1]))
        #expect(rider.kept.homeStops == ["UTOWN"] && rider.kept.homeWalkMin == 3)
    }

    @Test func aPressBeforeTheSaveFailsSendsItOnceMoreAndSaysNothing() async {
        let rider = await choosing(breaking: [1]) { $0.saver.sendNow() }
        #expect(homes(rider) == [["KR-MRT"], ["KR-MRT"]])
        #expect(rider.heard == saved && rider.kept.homeStops == ["KR-MRT"] && !rider.saver.saving)
    }

    @Test func theSecondFailureIsSaidAndWaitsForTheNextPress() async {
        let rider = await choosing(breaking: [1, 2, 3]) {
            $0.saver.sendNow()
            $0.saver.sendNow()
        }
        #expect(rider.account.puts.count == 2 && rider.heard == [.failed("Broken.")])
        #expect(rider.doc.homeStops == ["KR-MRT"] && rider.saver.saving && !rider.saver.hasLost)
        rider.saver.sendNow()
        await rider.saver.flush()
        #expect(rider.account.puts.count == 3, "a press that starts the save is not one made during it")
        rider.saver.sendNow()
        await rider.saver.flush()
        #expect(rider.account.puts.count == 4 && rider.kept.homeStops == ["KR-MRT"] && !rider.saver.saving)
    }

    @Test(arguments: [ProfileSaver.Change.whole, .partOfRun]) func aNewerStopIsSentWhenTheFirstFails(_ kind: ProfileSaver.Change) async {
        let rider = await choosing(breaking: [1]) { $0.saver.edit(as: kind) { $0.setHomeStops(["PGP"]) } }
        #expect(homes(rider) == [["KR-MRT"], ["PGP"]])
        #expect(rider.heard == saved && rider.kept.homeStops == ["PGP"] && !rider.saver.saving)
    }

    @Test(arguments: [false, true]) func aPressInSetupCountsThoughSetupIsOverWhenTheSaveFails(_ failsAgain: Bool) async {
        let rider = await choosing(breaking: failsAgain ? [1, 2] : [1]) {
            $0.saver.sendNow()
            $0.saver.keeps = { .nothing }
        }
        #expect(homes(rider) == [["KR-MRT"], ["KR-MRT"]] && !rider.saver.saving)
        #expect(rider.heard == (failsAgain ? [.failed("Broken.")] : saved))
        #expect(rider.doc.homeStops == (failsAgain ? [] : ["KR-MRT"]) && rider.saver.hasLost == failsAgain)
    }

    @Test func aPressNeverRepeatsWhatTheServerWillNotTake() async {
        for keeps in [ProfileSaver.Keeps.whatMayWorkLater, .everything] {
            let rider = await choosing(breaking: [], keeps: keeps) {
                $0.account.failSaves(broken(400), kept: false)
                $0.saver.sendNow()
            }
            #expect(rider.account.puts.count == 1 && rider.heard == [.failed("Broken.")])
            #expect(rider.doc.homeStops == (keeps == .everything ? ["KR-MRT"] : []))
        }
    }

    @Test func aPressSendsNothingAgainOnceSignedOutOrForAnotherAccount() async throws {
        for token in [nil, "another"] {
            let rider = await choosing(breaking: [1]) {
                $0.saver.sendNow()
                $0.token = token
            }
            try await Task.sleep(for: .milliseconds(50))
            #expect(rider.account.puts.count == 1 && rider.heard.isEmpty)
        }
    }

    @Test func aClassTheServerSortedAndTidiedIsSavedThoughTheReplyWasLost() async {
        let cases = [
            ("  Lab \n two ", ""), ("  CS2030  Lab ", " LT  15 "), ("CS2030\tLab\r\n", "LT\u{a0}\u{a0}15"),
            ("CS2030", String(repeating: "LT  1 ", count: 9)), ("CS2030", String(repeating: "x", count: 39) + " LT 15"),
        ]
        for (label, venue) in cases {
            let account = ProfileAccount(ProfileAccount.start.merging(["manual": [lab("UTOWN", ["day": 3, "label": "GEA1000"])]]) { $1 })
            account.lose(.reply)
            let rider = Rider(account)
            await rider.saved { $0.addManual(ProfileTrip(lab("UTOWN", ["label": label, "venue": venue]))) }
            #expect(rider.heard == saved && account.puts.count == 1, "\(label) \(venue)")
            #expect(rider.doc.classes.map(\.trip.label) == [oneLine(label), "GEA1000"])
        }
    }

    @Test(arguments: ["Kent Ridge  MRT", " Hall 4 ", "Kent Ridge Vale Library Annexe", "Block\u{a0}\u{3000}E4"])
    func aFavouriteNamedWithSpacesToSpareIsSavedThoughTheReplyWasLost(_ name: String) async {
        let rider = Rider()
        rider.account.lose(.reply)
        await rider.saved { $0.addPlace(label: name, to: "UTOWN") }
        #expect(rider.heard == saved)
        #expect(rider.doc.places.map(\.label) == [oneLine(String(name.trimmingCharacters(in: .whitespaces).prefix(24)))])
    }

    @Test func aFavouriteTooManyIsTurnedAwayBeforeItIsSent() async {
        let rider = Rider(ProfileAccount(["places": favourites(12)]))
        await rider.saved { $0.addPlace(label: "Gym", to: "COM3") }
        #expect(rider.heard == [.favouritesFull] && rider.account.puts.isEmpty && rider.doc.places.count == 12)
        rider.tap { _ = $0.removePlace(key: "p0") }
        await rider.saved { $0.addPlace(label: "Gym", to: "COM3") }
        #expect(!rider.heard.dropFirst().contains(.favouritesFull), "there is room again")
        #expect(rider.kept.places.last?.to == "COM3")
    }

    @Test func aFavouriteAddedToAListThatFilledUpElsewhereIsTurnedAwayOnceSaved() async {
        let rider = Rider(ProfileAccount(["places": favourites(11)]))
        rider.account.changeElsewhere("places", favourites(12))
        await rider.saved { $0.addPlace(label: "Gym", to: "COM3") }
        #expect(rider.heard == [.saved, .settled, .favouritesFull])
        #expect(rider.doc.places.map(\.key) == (0..<12).map { "p\($0)" } && rider.kept.places.count == 12)
    }

    @Test func aFavouritePutBackIntoAListThatFilledUpElsewhereIsTurnedAway() async throws {
        let rider = Rider(ProfileAccount(["places": favourites(1)]))
        var removed: RemovedPlace?
        await rider.saved { removed = $0.removePlace(key: "p0") }
        let gone = try #require(removed)
        rider.account.changeElsewhere("places", Array(favourites(13).dropFirst()))
        await rider.saved { $0.restorePlace(gone) }
        #expect(rider.doc.places.count == 12 && !rider.doc.places.contains { $0.key == "p0" })
        #expect(rider.heard.last == .favouritesFull)
    }

    @Test func aFavouriteThatFillsTheListIsSaved() async {
        let rider = Rider(ProfileAccount(["places": favourites(11)]), tag: nil)
        await rider.saved { $0.addPlace(label: "UTown", to: "UTOWN") }
        #expect(rider.doc.places.count == 12 && rider.doc.places.last?.to == "UTOWN" && rider.heard == saved)
    }

    private func seeing(_ classes: [[String: Any]], then elsewhere: [[String: Any]]) throws -> (Rider, ClassEntry) {
        let rider = Rider(ProfileAccount(["manual": classes]))
        rider.account.changeElsewhere("manual", elsewhere)
        return (rider, try #require(rider.doc.classes.first { $0.trip == ProfileTrip(classes[0]) }))
    }

    @Test func aStopChosenForAClassMovedElsewhereIsSaved() async throws {
        let (rider, seen) = try seeing([lab()], then: [lab("COM3", ["room": "B1"])])
        await rider.saved { $0.setClassStop(seen, to: "PGP") }
        #expect(rider.doc.classes.map(\.trip.to) == ["PGP"] && rider.heard == saved)
        #expect((rider.account.profile["manual"] as? [[String: Any]])?.first?["room"] as? String == "B1", "a field this app does not know")
    }

    @Test func aStopChosenGoesToTheClassAtTheSameStopBeforeOneThatMoved() async throws {
        let twin = lab("COM3")
        let (rider, seen) = try seeing([lab(), twin], then: [twin, lab()])
        await rider.saved { $0.setClassStop(seen, to: "PGP") }
        #expect(rider.kept.manual.map(\.to).sorted() == ["COM3", "PGP"] && rider.heard == saved)
    }

    @Test func aStopChosenForAClassRemovedElsewhereIsSaidToBeLost() async throws {
        let (rider, seen) = try seeing([lab()], then: [])
        await rider.saved { $0.setClassStop(seen, to: "PGP") }
        #expect(rider.doc.classes.isEmpty && rider.heard == [.saved, .settled, .classChanged])
    }

    @Test func removingAClassMovedElsewhereKeepsItAndSaysSo() async throws {
        let (rider, seen) = try seeing([lab()], then: [lab("COM3")])
        await rider.saved { [shown = rider.doc.classes] in $0.removeClass(seen, among: shown) }
        #expect(rider.doc.classes.map(\.trip.to) == ["COM3"] && rider.heard == [.saved, .settled, .classChanged])
    }

    @Test(arguments: ["endMin", "weeks", "venue"])
    func removingAClassWhoseEndWeeksOrVenueChangedElsewhereKeepsItAndSaysSo(_ field: String) async throws {
        let changes: [String: Any] = ["endMin": 720, "weeks": [1, 3, 5], "venue": "LT15"]
        let (rider, seen) = try seeing([lab()], then: [lab("UTOWN", [field: changes[field]!])])
        await rider.saved { [shown = rider.doc.classes] in $0.removeClass(seen, among: shown) }
        #expect(rider.doc.classes.count == 1 && rider.heard == [.saved, .settled, .classChanged])
    }

    @Test(arguments: ["endMin", "weeks", "to"])
    func removingAClassAlreadyRemovedElsewhereIsNotConfusedWithItsTwin(_ field: String) async throws {
        let apart: [String: Any] = ["endMin": 720, "weeks": [1, 3, 5], "to": "COM3"]
        let twin = lab("UTOWN", [field: apart[field]!])
        for removed in [true, false] {
            let (rider, seen) = try seeing([lab(), twin], then: removed ? [twin] : [lab("UTOWN", ["endMin": 730]), twin])
            await rider.saved { [shown = rider.doc.classes] in $0.removeClass(seen, among: shown) }
            #expect(rider.doc.classes.count == (removed ? 1 : 2))
            #expect(rider.heard == (removed ? saved : [.saved, .settled, .classChanged]))
        }
    }

    @Test func removingAClassAlreadyRemovedElsewhereSaysNothing() async throws {
        let (rider, seen) = try seeing([lab()], then: [lab("UTOWN", ["day": 3, "label": "Gym"])])
        await rider.saved { [shown = rider.doc.classes] in $0.removeClass(seen, among: shown) }
        #expect(rider.doc.classes.map(\.trip.label) == ["Gym"] && rider.heard == saved)
        #expect(rider.account.puts.count == 2, "made again on the newer profile")
    }

    @Test func aClassInOtherWeeksIsAnotherClass() async throws {
        let odd = lab("UTOWN", ["weeks": [1, 3]])
        let (rider, seen) = try seeing([lab()], then: [odd])
        #expect(seen.trip.weeks == nil)
        await rider.saved { $0.setClassStop(seen, to: "PGP") }
        #expect(rider.kept.manual.map(\.to) == ["UTOWN"] && rider.kept.manual.first?.weeks == [1, 3])
        #expect(rider.heard == [.saved, .settled, .classChanged])
    }

    @Test func aClassIsFoundByWhatItIsWhereAnotherDeviceMovedIt() async throws {
        let gym = lab("UTOWN", ["day": 3, "arriveByMin": 480, "label": "Gym"])
        let (rider, seen) = try seeing([lab("COM3"), gym], then: [gym, gym, lab("COM3")])
        await rider.saved { [shown = rider.doc.classes] in $0.removeClass(seen, among: shown) }
        #expect(rider.kept.manual.map(\.label) == ["Gym", "Gym"] && rider.heard == saved)
    }

    @Test func homeStopsAreCappedByTheServersLimitOrThree() async {
        let stops = ["A", "B", "A", "C", "D", "E"]
        let rider = Rider()
        await rider.saved { $0.setHomeStops(stops) }
        #expect(rider.kept.homeStops == ["A", "B", "C"])
        let roomy = Rider(ProfileAccount(["limits": ["homeStops": 4]]))
        await roomy.saved { $0.setHomeStops(stops) }
        #expect(roomy.kept.homeStops == ["A", "B", "C", "D"])
        roomy.account.changeElsewhere("limits", ["homeStops": 2])
        await roomy.saved { $0.setHomeStops(stops.reversed()) }
        #expect(roomy.kept.homeStops == ["E", "D"], "the limit read with the newer profile")
    }

    private func heldAsSaved(_ sent: [String: Any], _ held: [String: Any]) async -> Bool {
        let account = ProfileAccount([:])
        account.keepInstead(held)
        account.lose(.reply)
        let rider = Rider(account)
        await rider.saved { $0.json = sent }
        #expect(account.puts.count == 1 && account.gets == 1)
        return rider.heard == saved
    }

    private func listHeldAsSaved(_ key: String, _ sent: [[String: Any]], _ held: [[String: Any]]) async -> Bool {
        await heldAsSaved([key: sent], [key: held])
    }

    @Test func namesAreComparedAsTheServerTidiesThem() async {
        let place = { (key: String, label: String) in ["key": key, "label": label, "to": "COM3"] as [String: Any] }
        #expect(await listHeldAsSaved("places", [place("a", "Kent  Ridge\u{feff} ")], [place("a", "Kent Ridge")]))
        #expect(await !listHeldAsSaved("places", [place("a", "Kent Ridge")], [place("a", "KentRidge")]))
        #expect(await !listHeldAsSaved("places", [place("a", "A"), place("b", "B")], [place("b", "B"), place("a", "A")]))
        let long = String(repeating: "a", count: 40)
        #expect(await listHeldAsSaved("manual", [["label": "Lab", "venue": long + "b"]], [["label": "Lab", "venue": long]]))
        #expect(await listHeldAsSaved("manual", [["label": "Lab"]], [["label": "Lab", "venue": ""]]))
        let (cut, tram) = (String(long.dropLast()), "\u{1f68b}")
        let shorter = String(cut.dropLast())
        #expect(await listHeldAsSaved("manual", [["label": "Lab", "venue": cut + tram]], [["label": "Lab", "venue": cut]]))
        #expect(
            await listHeldAsSaved(
                "manual", [["label": "Lab", "venue": shorter + tram + "Y"]], [["label": "Lab", "venue": shorter + tram]]))
        #expect(
            await !listHeldAsSaved(
                "manual", [["label": "Lab", "venue": shorter + tram]], [["label": "Lab", "venue": shorter]]))
        #expect(await !listHeldAsSaved("manual", [["label": "Lab", "venue": "LT1"]], [["label": "Lab", "venue": ""]]))
        #expect(await !listHeldAsSaved("once", [["label": "Lab", "venue": long + "b"]], [["label": "Lab", "venue": long]]))
    }

    @Test func aProfileThatIsNotQuiteWhatWasSentIsNotSaved() async {
        let a = lab("UTOWN", ["day": 1])
        let b = lab("UTOWN", ["day": 2])
        let same = { (sent: [[String: Any]], held: [[String: Any]]) in await self.listHeldAsSaved("manual", sent, held) }
        #expect(await same([a, b], [b, a]))
        #expect(await !same([a, a], [a]))
        #expect(await !same([a], [a, a]))
        #expect(await !same([a, a, b], [a, b, b]))
        #expect(await !same([a], []))
        #expect(await !same([a], [b]))
        for (key, value) in [("arriveByMin", 601), ("to", "COM3"), ("label", "lab"), ("venue", "LT1"), ("endMin", 700)] as [(String, Any)] {
            #expect(await !same([a], [a.merging([key: value]) { $1 }]), "\(key)")
        }
        #expect(await !heldAsSaved(["walkPace": "fast"], ["walkPace": "normal"]))
        #expect(await !heldAsSaved(["home": ["stops": ["PGP", "UTOWN"]]], ["home": ["stops": ["UTOWN", "PGP"]]]))
        #expect(await !heldAsSaved(["pinnedStops": ["COM3", "PGP"]], ["pinnedStops": ["PGP", "COM3"]]), "their order is the rider's")
    }

    @Test func whatTheServerAddsOfItsOwnDoesNotMakeASaveLookLost() async {
        #expect(await heldAsSaved(["walkPace": "fast"], ["walkPace": "fast", "limits": ["once": 10]]))
        #expect(await !heldAsSaved(["walkPace": "fast"], ["walkPace": "normal", "limits": ["once": 10]]))
        #expect(await heldAsSaved(["walkPace": "fast", "limits": ["label": 60]], ["walkPace": "fast"]))
        #expect(await heldAsSaved(["walkPace": "fast"], ["walkPace": "fast", "gapHours": 2]))
    }

    @Test func aTripThatIsOverDoesNotMakeASaveLookLost() async {
        let trip = { (date: String) in ["date": date, "arriveByMin": 600, "to": "UTOWN", "label": "Talk"] as [String: Any] }
        let (past, today, later) = (trip("2000-01-01"), trip(OfflineDay.sgtDate(ServerClock.now)), trip("2999-01-01"))
        let same = { (sent: [[String: Any]], held: [[String: Any]]) in await self.listHeldAsSaved("once", sent, held) }
        #expect(await same([past, today, later], [later, today]))
        #expect(await same([], [past]))
        #expect(await !same([today], []))
        #expect(await !same([today, later], [today]))
        #expect(await !same([today], [today, today]))
    }

    @Test func aHomeIsSavedWhenItsStopsAreAndTheResidenceAskedForIs() async {
        let utown = ["UTOWN"]
        let same = { (sent: [String: Any], held: [String: Any]) in await self.heldAsSaved(["home": sent], ["home": held]) }
        #expect(await same(["stops": utown, "residence": "TEMBUSU"], ["stops": utown, "residence": "TEMBUSU"]))
        #expect(await same(["stops": utown, "residence": NSNull()], ["stops": utown, "residence": "UTR"]))
        #expect(await same(["stops": utown, "residence": NSNull()], ["stops": utown, "residence": NSNull()]))
        #expect(await !same(["stops": utown, "residence": "TEMBUSU"], ["stops": utown, "residence": "UTR"]))
        #expect(await !same(["stops": utown, "residence": "TEMBUSU"], ["stops": utown, "residence": NSNull()]))
        #expect(await !same(["stops": ["PGP"], "residence": NSNull()], ["stops": utown, "residence": "UTR"]))
        #expect(await !heldAsSaved(["home": ["stops": utown, "residence": NSNull()]], ["home": NSNull()]))
        #expect(await heldAsSaved(["home": NSNull(), "walkPace": "fast"], ["home": NSNull(), "walkPace": "fast"]))
    }
}

@MainActor @Suite struct ProfileChangeTests {
    private func change(_ account: ProfileAccount, _ change: @escaping ProfileDoc.Change) async throws -> ProfileDoc {
        try await account.wire.change(for: "t", change)
    }

    @Test func aChangeIsReadThenSavedWithTheVersionItWasMadeOn() async throws {
        let account = ProfileAccount(["walkPace": "normal", "clock": "24"])
        let kept = try await change(account) { $0.walkPace = "fast" }
        #expect(account.puts.map(\.match) == ["\"1\""] && account.gets == 1)
        #expect(kept.walkPace == "fast" && ProfileDoc(account.profile).clock == "24")
    }

    @Test func anotherDevicesSaveMeanwhileStaysAndTheChangeIsMadeAgain() async throws {
        let account = ProfileAccount(["walkPace": "normal", "places": [] as [Any]])
        account.beforeTheNextSave { $0["places"] = favourites(1) }
        let kept = try await change(account) { $0.walkPace = "slow" }
        #expect(account.puts.map(\.match) == ["\"1\"", "\"2\""])
        #expect(kept.walkPace == "slow" && kept.places.map(\.key) == ["p0"] && ProfileDoc(account.profile).places.count == 1)
    }

    @Test func aProfileThatKeepsChangingGivesUpAfterThreeTries() async {
        let account = ProfileAccount(["walkPace": "normal"])
        for _ in 1...5 { account.beforeTheNextSave() }
        await #expect(throws: ApiError.self) { _ = try await change(account) { $0.walkPace = "fast" } }
        #expect(account.puts.count == 3 && ProfileDoc(account.profile).walkPace == "normal")
    }

    @Test func aChangeTheServerKeptThoughTheReplyWasLostIsKept() async throws {
        for error in doubtful {
            let account = ProfileAccount(["pinnedStops": [] as [String]])
            account.failSaves(error, kept: true)
            let kept = try await change(account) { $0.json["pinnedStops"] = ["COM3"] }
            #expect(kept.json["pinnedStops"] as? [String] == ["COM3"] && account.puts.count == 1 && account.gets == 2, "\(error)")
        }
    }

    @Test func aChangeTheServerDidNotKeepFailsWithTheSavesOwnReason() async {
        let account = ProfileAccount(["pinnedStops": [] as [String]])
        account.failSaves(broken(502), kept: false)
        await #expect {
            _ = try await change(account) { $0.json["pinnedStops"] = ["COM3"] }
        } throws: {
            ($0 as? ApiError)?.status == 502
        }
        #expect(account.puts.count == 1 && account.gets == 2)
        let refusing = ProfileAccount(["pinnedStops": [] as [String]])
        refusing.failSaves(broken(400), kept: false)
        await #expect(throws: ApiError.self) { _ = try await change(refusing) { $0.json["pinnedStops"] = ["COM3"] } }
        #expect(refusing.gets == 1, "a refusal is not looked into")
    }

    @Test func aProfileThatCannotBeReadIsNotReplaced() async {
        let wire = ProfileWire(fetch: { _ in (Data("[]".utf8), "\"1\"") }, save: { _, body, _ in (body, "\"2\"") })
        await #expect(throws: URLError.self) { _ = try await wire.change(for: "t") { $0.lang = "zh" } }
    }
}
