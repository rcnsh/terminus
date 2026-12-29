import Foundation
import Observation
import UIKit

@MainActor @Observable
final class WelcomeModel {
    static let shared = WelcomeModel()

    struct Question: Equatable {
        let code: String
        let name: String
        let visit: Int
    }

    var pairing: Bool { joining || checking != nil }
    private var checking: String?
    private var checks = 0
    private(set) var joining = false
    private var pageOpen = false
    private var leftPage = false
    var pairError: String?
    var told: String?
    private var asked: Question?

    var question: Question? {
        get { asked.flatMap { $0.visit == AppModel.shared.visit ? $0 : nil } }
        set { asked = newValue }
    }

    private var inUse: Bool { AppModel.shared.paired && !AppModel.shared.inSetup }

    var replaces: Bool { inUse || AppModel.shared.hasSetupAnswers }

    static var alreadyPaired: String { L("Already paired") }

    static var cannotPair: String {
        onIPad
            ? L("This iPad is already being set up, so that code can't pair it.")
            : L("This phone is already being set up, so that code can't pair it.")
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
        (pageOpen, leftPage) = (true, false)
        pairError = nil
    }

    func leavePairing() {
        (pageOpen, leftPage) = (false, true)
        pairError = nil
        checks += 1
        checking = nil
    }

    func check(_ code: String) {
        guard !joining, code.count == PairCode.length, code != checking, code != question?.code else { return }
        question = nil
        told = nil
        pairError = nil
        checking = code
        checks += 1
        let mine = checks
        let app = AppModel.shared
        let visit = app.visit
        Task {
            let maker: Result<PairMaker, any Error>
            do {
                maker = .success(try await Api(token: app.token).pairCheck(code: code))
                await alertClosed()
            } catch {
                maker = .failure(error)
            }
            guard mine == checks else { return }
            checking = nil
            guard visit == app.visit else { return }
            switch maker {
            case .success(let m) where m.paired: told = Self.alreadyPaired
            case .success(let m): question = Question(code: code, name: m.name, visit: visit)
            case .failure(let error): say(failureMessage(error))
            }
        }
    }

    func pair(_ q: Question) {
        let app = AppModel.shared
        guard !pairing, q.visit == app.visit else { return }
        leftPage = false
        joining = true
        pairError = nil
        question = nil
        Task {
            defer { joining = false }
            do {
                let (token, activate) = try await Api(token: nil).pair(code: q.code, name: deviceName())
                guard q.visit == app.visit else { return overtaken(token) }
                if !activate {
                    guard !app.paired, TokenStore.gone else { throw URLError(.cannotParseResponse) }
                    if !app.pairedWith(token, account: nil) { say(AppModel.notKept) }
                    return
                }
                guard SignOuts.stage(token, replaced: false) else {
                    app.giveUp(token)
                    return say(AppModel.notKept)
                }
                var adopted = false
                defer { app.finishStaging(token, retiring: !adopted) }
                let account = try await Api(token: token).activatePairing()
                guard q.visit == app.visit else { return }
                adopted = app.pairedWith(token, account: account)
                if !adopted { say(AppModel.notKept) }
            } catch {
                if !leftPage, q.visit == app.visit { say(failureMessage(error)) }
            }
        }
    }

    private func overtaken(_ token: String) {
        AppModel.shared.giveUp(token)
        if AppModel.shared.paired { say(Self.cannotPair) }
    }

    private func say(_ text: String) {
        let app = AppModel.shared
        let noPage = app.restoring != nil || (inUse && !(pageOpen && app.tab == .settings))
        if noPage { told = text } else { pairError = text }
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
