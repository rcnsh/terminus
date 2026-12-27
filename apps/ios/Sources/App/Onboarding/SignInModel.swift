import Foundation
import Observation
import UIKit

enum SignInCode {
    static let length = 6
    static let alphabet = Set("23456789ABCDEFGHJKMNPQRSTVWXYZ")
    static let digits = Set("0123456789")

    static func edit(old: String, new: String, alphabet: Set<Character> = SignInCode.alphabet) -> String {
        let letters = alphabet.contains { ("A"..."Z").contains($0) }
        let isCode = { (c: Character) in isCodeChar(c) && (letters || c.isNumber) }
        let up = new.uppercased()
        let chars = up.filter(isCode)
        if chars.count - old.count <= 1 { return String(chars.prefix(length)) }
        let words = up.split(whereSeparator: { !isCode($0) })
        if let w = words.last(where: { $0.count == length && $0.allSatisfy { alphabet.contains($0) } }) { return String(w) }
        return String(chars.suffix(length))
    }

    private static func isCodeChar(_ c: Character) -> Bool {
        c.isASCII && (c.isNumber || ("A"..."Z").contains(c))
    }

    static func looksLikeEmail(_ s: String) -> Bool {
        s.trimmingCharacters(in: .whitespacesAndNewlines).range(of: #"^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$"#, options: .regularExpression) != nil
    }

    static var pairHosts: Set<String> {
        var hosts: Set<String> = ["terminus.run", "beta.terminus.run"]
        for s in Servers.choices + [Api.site] { if let h = URL(string: s)?.host?.lowercased() { hosts.insert(h) } }
        return hosts
    }

    static func pairCode(scanned s: String, hosts: Set<String> = pairHosts) -> String? {
        let text = s.trimmingCharacters(in: .whitespacesAndNewlines)
        if let url = URL(string: text), let host = url.host?.lowercased() {
            guard hosts.contains(host), url.path == "/pair" || url.path == "/pair/",
                let code = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "code" })?.value
            else { return nil }
            return valid(code)
        }
        return valid(text)
    }

    private static func valid(_ code: String) -> String? {
        let c = code.uppercased()
        return c.count == length && c.allSatisfy { alphabet.contains($0) } ? c : nil
    }
}

@MainActor @Observable
final class SignInModel {
    enum Step: Equatable {
        case email
        case waiting(email: String, match: Int)
        case choose(email: String)

        var order: Int {
            switch self {
            case .email: 0
            case .waiting: 1
            case .choose: 2
            }
        }
    }

    private(set) var step = Step.email { didSet { forward = step.order >= oldValue.order } }
    private(set) var forward = true
    private(set) var busy = false
    var message: String?
    let adding: Bool

    private var request: SignInRequest?
    private var deadline: Date?
    private var anonToken: String?
    private var approvedToken: String?
    private var pollTask: Task<Void, Never>?
    private var codeOut = false
    private var pollOut = false
    private var cameBack = false
    private var closed = false
    private var sends = 0
    private var sending: Int?
    private var answering = false
    private var answerLost = false
    private var keepingPhone = false
    private var settling: Task<Void, Never>?
    private var visit = AppModel.shared.visit

    static let requestS: TimeInterval = 15 * 60
    static let pollS: TimeInterval = 3
    var pollEvery = SignInModel.pollS

    init(adding: Bool = false) {
        self.adding = adding
    }

    var title: String {
        switch step {
        case .waiting: L("Check your email")
        case .choose: L("Two setups")
        case .email: adding ? L("Add your email") : L("Sign in")
        }
    }

    func send(_ email: String, signedIn: @escaping @MainActor () -> Void) {
        let address = email.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !busy, SignInCode.looksLikeEmail(address) else { return }
        busy = true
        closed = false
        message = nil
        let app = AppModel.shared
        anonToken = app.token
        visit = app.visit
        let setup = app.setupPaused ? app.starting : nil
        sends += 1
        let mine = sends
        sending = mine
        Task {
            do {
                if let setup {
                    let ready = await setup.prepareSignIn()
                    guard sending == mine else { return }
                    guard ready, app.visit == visit, app.setupPaused, !app.paired || app.token != nil else {
                        dropSending()
                        message = setup.accountFailure?.text ?? setup.message ?? AppModel.notKept
                        return
                    }
                    anonToken = app.token
                }
                let r = try await Api(token: anonToken).signInStart(email: address, name: deviceName())
                guard sending == mine else { return }
                (sending, busy) = (nil, false)
                guard visit == AppModel.shared.visit else { return }
                request = r
                deadline = Date().addingTimeInterval(Self.requestS)
                step = .waiting(email: address, match: r.match)
                poll(signedIn: signedIn)
            } catch {
                guard sending == mine else { return }
                (sending, busy) = (nil, false)
                message = failureMessage(error)
            }
        }
    }

    private func dropSending() {
        if sending != nil { (sending, busy) = (nil, false) }
    }

    func enter(_ code: String, signedIn: @escaping @MainActor () -> Void) {
        guard let r = request, !busy, code.count == SignInCode.length else { return }
        busy = true
        codeOut = true
        message = nil
        Task {
            AppModel.shared.signInsOut += 1
            defer { AppModel.shared.signInsOut -= 1 }
            do {
                let p = try await Api(token: nil).signInCode(r, code: code)
                if p.status == "approved", let token = p.token, let email = p.email {
                    stopPolling()
                    await approved(token: token, email: email, outcome: p.outcome, signedIn: signedIn)
                    return
                }
                guard request == r else { return }
                codeOut = false
                if p.status == "expired" { codeExpired() } else { busy = false }
            } catch {
                guard request == r else { return }
                codeOut = false
                switch (error as? ApiError)?.state {
                case "expired": codeExpired()
                case "denied": restart(failureMessage(error))
                default:
                    busy = false
                    message = failureMessage(error)
                }
            }
        }
    }

    private func codeExpired() {
        if !pollOut { expired() }
    }

    private func expired() { restart(L("That request expired. Send a new one.")) }

    func differentEmail() { restart(nil) }

    func cancel() {
        closed = true
        dropSending()
        stopPolling()
        request = nil
        guard let token = approvedToken, !busy, settling == nil else { return }
        if answerLost { settle(token) {} } else { leaveQuestion(token) }
    }

    private func leaveQuestion(_ token: String) {
        approvedToken = nil
        anonToken = nil
        restart(nil)
        AppModel.shared.giveUp(token)
    }

    private func endHeld(for token: String) {
        guard let held = approvedToken, held != token, !answering, settling == nil else { return }
        AppModel.shared.giveUp(held)
    }

    private static weak var lookingUp: SignInModel?

    static func signedOut() { lookingUp?.stopLookingUp() }

    private func stopLookingUp() {
        guard let settling, let token = approvedToken else { return }
        settling.cancel()
        _ = stillWanted(token)
    }

    private func settle(_ token: String, signedIn: @escaping @MainActor () -> Void) {
        guard let anon = anonToken else { return }
        answerLost = true
        Self.lookingUp = self
        settling = Task {
            AppModel.shared.signInsOut += 1
            defer { AppModel.shared.signInsOut -= 1 }
            for wait in SignOuts.waitsS {
                try? await Task.sleep(for: .seconds(wait))
                if Task.isCancelled { return }
                guard stillWanted(token) else { return }
                guard approvedToken == token else {
                    settling = nil
                    return AppModel.shared.giveUp(token)
                }
                let gone = await isGone(anon)
                if Task.isCancelled { return }
                guard let gone else { continue }
                (answerLost, settling) = (false, nil)
                if gone {
                    await finish(token: token, email: emailAsked, keepingSetup: keepingPhone, signedIn: signedIn)
                } else if closed {
                    leaveQuestion(token)
                }
                return
            }
            settling = nil
        }
    }

    private var emailAsked: String { if case .choose(let email) = step { email } else { "" } }

    private func isGone(_ token: String) async -> Bool? {
        do {
            _ = try await Api(token: token).me()
            return false
        } catch let e as ApiError where e.status == 401 {
            return true
        } catch {
            return nil
        }
    }

    private func stopPolling() {
        pollTask?.cancel()
        pollTask = nil
        (pollOut, cameBack) = (false, false)
    }

    func resume(signedIn: @escaping @MainActor () -> Void) {
        guard case .waiting = step, request != nil else { return }
        if pollOut { cameBack = true } else { poll(signedIn: signedIn, now: true) }
    }

    nonisolated static func givesUp(_ status: Int) -> Bool { (400..<500).contains(status) && status != 429 }

    private func restart(_ why: String?) {
        stopPolling()
        request = nil
        deadline = nil
        busy = false
        codeOut = false
        step = .email
        message = why
    }

    private func poll(signedIn: @escaping @MainActor () -> Void, now: Bool = false) {
        stopPolling()
        guard let r = request, let until = deadline else { return }
        let (held, visit) = (anonToken, visit)
        pollTask = Task {
            var first = now
            while Date() < until {
                if !first { try? await Task.sleep(for: .seconds(pollEvery)) }
                first = false
                if Task.isCancelled { return }
                pollOut = true
                AppModel.shared.signInsOut += 1
                defer { AppModel.shared.signInsOut -= 1 }
                let p: SignInPoll?
                do {
                    p = try await Task { try await Api(token: nil).signInPoll(r) }.value
                } catch let e as ApiError where Self.givesUp(e.status) {
                    if !Task.isCancelled { restart(e.message) }
                    return
                } catch {
                    p = nil
                }
                if Task.isCancelled {
                    guard let p else { return }
                    AppModel.shared.signInsOut += 1
                    Task {
                        defer { AppModel.shared.signInsOut -= 1 }
                        await cameLate(p, held: held, visit: visit, signedIn: signedIn)
                    }
                    return
                }
                first = cameBack
                (pollOut, cameBack) = (false, false)
                let codeHasExpired = busy && !codeOut
                switch p?.status {
                case "approved":
                    guard let token = p?.token, let email = p?.email else { return expired() }
                    await approved(token: token, email: email, outcome: p?.outcome, signedIn: signedIn)
                    return
                case "denied":
                    restart(L("The sign-in was cancelled from the email. If that was you, send a new one."))
                    return
                case _ where codeHasExpired:
                    return expired()
                case nil, "pending":
                    continue
                case _ where codeOut:
                    continue
                default:
                    return expired()
                }
            }
            if !Task.isCancelled { expired() }
        }
    }

    private func cameLate(_ p: SignInPoll, held: String?, visit: Int, signedIn: @escaping @MainActor () -> Void) async {
        guard let token = p.token else { return }
        let endedOurs = held != nil && p.outcome != "choose" && p.outcome != "created"
        guard visit == AppModel.shared.visit, endedOurs, let email = p.email else { return giveUp(token) }
        restart(nil)
        await finish(token: token, email: email, keepingSetup: p.outcome == "added-email" || p.outcome == "moved-setup", signedIn: signedIn)
    }

    private func approved(token: String, email: String, outcome: String?, signedIn: @escaping @MainActor () -> Void) async {
        request = nil
        codeOut = false
        dropSending()
        guard stillWanted(token) else { return }
        if closed, anonToken == nil, AppModel.shared.starting != nil, !AppModel.shared.setupPaused {
            restart(nil)
            return AppModel.shared.giveUp(token)
        }
        if outcome == "choose" {
            if answering || answerLost { return AppModel.shared.giveUp(token) }
            if closed { return leaveQuestion(token) }
            endHeld(for: token)
            approvedToken = token
            busy = false
            message = nil
            step = .choose(email: email)
            return
        }
        await finish(token: token, email: email, keepingSetup: outcome == "added-email" || outcome == "moved-setup", signedIn: signedIn)
    }

    func choose(keepPhone: Bool, signedIn: @escaping @MainActor () -> Void) {
        guard let token = approvedToken, case .choose(let email) = step, !busy, stillWanted(token) else { return }
        busy = true
        message = nil
        settling?.cancel()
        settling = nil
        answering = true
        keepingPhone = keepPhone
        let anon = anonToken
        Task {
            AppModel.shared.signInsOut += 1
            defer { AppModel.shared.signInsOut -= 1 }
            do {
                if let anon { try await Api(token: token).merge(anon: anon, keepDevice: keepPhone) }
                answering = false
                await finish(token: token, email: email, keepingSetup: keepPhone, signedIn: signedIn)
            } catch {
                answering = false
                guard stillWanted(token) else { return }
                guard approvedToken == token else { return AppModel.shared.giveUp(token) }
                busy = false
                message = failureMessage(error)
                if answerLost || Api.mayHaveSaved(error) { settle(token, signedIn: signedIn) } else if closed { leaveQuestion(token) }
            }
        }
    }

    private func finish(token: String, email: String, keepingSetup: Bool, signedIn: @escaping @MainActor () -> Void) async {
        busy = true
        endHeld(for: token)
        approvedToken = nil
        anonToken = nil
        answerLost = false
        guard stillWanted(token) else { return }
        let me = try? await Api(token: token).me()
        guard stillWanted(token) else { return }
        let needsSetup = keepingSetup && AppModel.shared.anonymousSetup ? true : me.map { $0.onboarding != nil }
        guard
            AppModel.shared.signedIn(token: token, anonymous: false, email: me?.email ?? email, needsSetup: needsSetup)
        else {
            AppModel.shared.giveUp(token)
            return restart(AppModel.notKept)
        }
        busy = false
        signedIn()
    }

    private static var pairedFirst: String {
        onIPad
            ? L("This iPad was paired instead of signing in with your email, so to use that email, sign out and sign in again.")
            : L("This phone was paired instead of signing in with your email, so to use that email, sign out and sign in again.")
    }

    private func stillWanted(_ token: String) -> Bool {
        let app = AppModel.shared
        if visit == app.visit { return true }
        endHeld(for: token)
        (answerLost, settling) = (false, nil)
        approvedToken = nil
        anonToken = nil
        restart(nil)
        giveUp(token)
        return false
    }

    private func giveUp(_ token: String) {
        let app = AppModel.shared
        app.giveUp(token)
        if WelcomeModel.shared.pairedIn == app.visit { app.tell(Self.pairedFirst, for: AppModel.longNoteS) }
    }
}

@MainActor @Observable
final class WelcomeModel {
    static let shared = WelcomeModel()

    var pairing: Bool { signingIn || checking != nil }
    private var checking: String?
    private var checks = 0
    private(set) var signingIn = false
    private var leftPairing = false
    private(set) var pairedIn: Int?
    var pairError: String?
    private var question: (code: String, account: String?, visit: Int)?

    var pendingPair: (code: String, account: String?)? {
        get {
            guard let q = question, q.visit == AppModel.shared.visit, phone == .open else { return nil }
            return (q.code, q.account)
        }
        set { question = newValue.map { ($0.code, $0.account, AppModel.shared.visit) } }
    }

    private enum Phone { case open, beingSetUp, inUse }

    private var phone: Phone {
        let app = AppModel.shared
        guard app.paired else { return .open }
        guard app.inSetup else { return .inUse }
        return app.anonymous ? .open : .beingSetUp
    }

    static var cannotPair: String {
        onIPad
            ? L("This iPad is already being set up, so that link can't pair it.")
            : L("This phone is already being set up, so that link can't pair it.")
    }

    private static var emailFirst: String {
        onIPad
            ? L("This iPad signed in with your email instead of pairing, so to pair it, sign out and use a new link or code.")
            : L("This phone signed in with your email instead of pairing, so to pair it, sign out and use a new link or code.")
    }

    private func mayPair() -> Bool {
        if phone == .beingSetUp { AppModel.shared.tell(Self.cannotPair) }
        return phone == .open
    }

    func start() {
        let app = AppModel.shared
        guard app.setupPaused || (!app.paired && app.starting == nil) else { return }
        pairError = nil
        let step = app.setupPaused ? app.starting?.step ?? app.savedStep : 0
        if step == 0 {
            Timings.begin(.setupQuestion)
            Timings.begin(.getStarted)
        }
        if !app.setupPaused { Timings.begin(.accountReady) }
        app.startSetup()
    }

    func openPairing() {
        leftPairing = false
        pairError = nil
    }

    func leavePairing() {
        leftPairing = true
        pairError = nil
    }

    func pair(_ code: String, confirmed: Bool = false) {
        guard !pairing, code.count == SignInCode.length, mayPair() else { return }
        if AppModel.shared.hasSetupAnswers, !confirmed {
            pendingPair = (code, nil)
            return
        }
        leftPairing = false
        signingIn = true
        pairError = nil
        pendingPair = nil
        let app = AppModel.shared
        let visit = app.visit
        Task {
            defer { signingIn = false }
            do {
                let token = try await Api(token: nil).pair(code: code, name: deviceName())
                guard visit == app.visit else { return overtaken(token) }
                let me = try? await Api(token: token).me()
                guard visit == app.visit else { return overtaken(token) }
                let kept = app.pairedWith(token, email: me?.email, needsSetup: me.map { $0.onboarding != nil })
                if kept {
                    pairedIn = app.visit
                } else {
                    app.giveUp(token)
                    app.tell(AppModel.notKept)
                }
            } catch {
                if !leftPairing { app.tell(failureMessage(error)) }
            }
        }
    }

    private func overtaken(_ token: String) {
        let app = AppModel.shared
        app.giveUp(token)
        guard app.paired else { return }
        if app.anonymous { app.tell(Self.cannotPair) } else { app.tell(Self.emailFirst, for: AppModel.longNoteS) }
    }

    func checkPairLink(_ code: String) {
        guard !signingIn, code != checking, code != pendingPair?.code, mayPair() else { return }
        pendingPair = nil
        pairError = nil
        checking = code
        checks += 1
        let mine = checks
        let visit = AppModel.shared.visit
        Task {
            let account: Result<String, any Error>
            do {
                account = .success(try await Api(token: nil).pairCheck(code: code))
                await alertClosed()
            } catch {
                account = .failure(error)
            }
            guard mine == checks else { return }
            checking = nil
            guard mayPair(), visit == AppModel.shared.visit else { return }
            switch account {
            case .success(let account): pendingPair = (code, account)
            case .failure(let error): AppModel.shared.tell(failureMessage(error))
            }
        }
    }

    private func alertClosed() async {
        for _ in 0..<40 where Self.alertIsUp { try? await Task.sleep(for: .milliseconds(50)) }
    }

    private static var alertIsUp: Bool {
        UIApplication.shared.connectedScenes.contains {
            ($0 as? UIWindowScene)?.keyWindow?.rootViewController?.presentedViewController is UIAlertController
        }
    }
}
