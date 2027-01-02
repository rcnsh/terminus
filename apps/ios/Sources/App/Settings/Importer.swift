import Foundation
import Observation

struct ImportReview: Identifiable {
    let id: UUID
    let preview: ImportPreview
    let isSaving: Bool
    let error: String?
}

struct Imported {
    let classes: Int
    let term: String
    let leftOut: [ImportGroup]

    init(_ preview: ImportPreview, _ applied: AppliedImport) {
        classes = preview.needsConfirmation ? (applied.profile["trips"] as? [Any])?.count ?? 0 : preview.adds
        term = applied.term ?? ""
        leftOut = preview.groups.filter(\.isLeftOut)
    }

    var summary: String {
        if classes == 0 { return L("Timetable saved") }
        return classes == 1 ? L("Imported 1 class for %@.", term) : L("Imported %@ classes for %@.", "\(classes)", term)
    }
}

@MainActor protocol ImportHost: AnyObject {
    var importSession: Int { get }
    func apiForImport() async -> Api?
    func importLanded(_ applied: AppliedImport) async
    func importFailed(_ error: any Error, _ api: Api) -> String?
    func readAfterImport()
}

@MainActor @Observable
final class Importer {
    private enum Stage { case idle, reading, asking, saving }

    private struct Run {
        let id = UUID()
        let link: String
        var api: Api?
        var session: Int?
        var preview: ImportPreview?
        var asks = false
        var refusal: String?
        var isStale = false
        var isAway = false
    }

    private var run: Run?
    private var stage = Stage.idle
    private(set) var imported: Imported?
    private(set) var error: String?

    @ObservationIgnored private weak var host: (any ImportHost)?
    @ObservationIgnored private let saver: ProfileSaver
    @ObservationIgnored private var saving: Task<AppliedImport?, Never>?

    init(host: any ImportHost, saver: ProfileSaver) {
        self.host = host
        self.saver = saver
    }

    private var isOurs: Bool { run?.session.map { $0 == host?.importSession } ?? true }
    private func isStill(_ mine: Run) -> Bool { run?.id == mine.id && isOurs }

    var link: String? { isOurs ? run?.link : nil }
    var isAway: Bool { run?.isAway == true }
    var isSaving: Bool { stage == .saving && isOurs }
    var isImporting: Bool { (stage == .reading || stage == .saving) && isOurs }

    var review: ImportReview? {
        guard let run, run.asks, let preview = run.preview, stage == .asking || stage == .saving, isOurs else { return nil }
        return ImportReview(id: run.id, preview: preview, isSaving: stage == .saving, error: run.refusal)
    }

    func start(_ text: String) async {
        let link = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !isOurs { reset() }
        guard !link.isEmpty, stage == .idle, let host else { return }
        if let run, run.preview != nil, run.link == link { return await apply() }
        let mine = Run(link: link)
        (run, stage, imported, error) = (mine, .reading, nil, nil)
        saver.sendNow()
        let api = await host.apiForImport()
        guard isStill(mine) else { return }
        guard let api else { return drop() }
        run?.api = api
        run?.session = host.importSession
        do {
            let preview = try await api.previewImport(link)
            guard isStill(mine) else { return }
            run?.preview = preview
            run?.asks = preview.needsConfirmation
            if preview.needsConfirmation { stage = .asking } else { await apply() }
        } catch {
            guard isStill(mine) else { return }
            drop()
            self.error = host.importFailed(error, api)
        }
    }

    func confirm() async {
        guard stage == .asking else { return }
        await apply()
    }

    func cancel() {
        guard let run, !isSaving else { return }
        let isStale = run.isStale && isOurs
        drop()
        if isStale { host?.readAfterImport() }
    }

    func leave() {
        if isSaving { run?.isAway = true } else if !isAway { cancel() }
    }

    func seen() {
        if isAway { run?.isAway = false }
    }

    func settled() async -> Bool {
        guard isSaving, let saving else { return true }
        return await saving.value != nil
    }

    func linkChanged(to text: String) {
        if let run, run.link == text.trimmingCharacters(in: .whitespacesAndNewlines) { return }
        cancel()
        error = nil
    }

    func forgetError() { error = nil }

    func reset() {
        drop()
        (imported, error) = (nil, nil)
    }

    private func drop() { (run, stage) = (nil, .idle) }

    private func apply() async {
        guard let mine = run, let api = mine.api, let preview = mine.preview, let host else { return }
        saver.sendNow()
        (stage, imported, error) = (.saving, nil, nil)
        run?.refusal = nil
        let work = Task { await save(mine, preview, api, host) }
        saving = work
        guard let applied = await work.value, mine.session == host.importSession else { return }
        await host.importLanded(applied)
    }

    private func save(_ mine: Run, _ preview: ImportPreview, _ api: Api, _ host: any ImportHost) async -> AppliedImport? {
        await saver.flush()
        guard isStill(mine) else { return nil }
        do {
            let applied = try await api.applyImport(mine.link, review: preview.review)
            guard isStill(mine) else { return nil }
            drop()
            imported = Imported(preview, applied)
            saver.adopt(ProfileDoc(applied.profile), tag: applied.tag)
            return applied
        } catch {
            guard isStill(mine) else { return nil }
            let refused = error as? ApiError
            if let next = refused?.preview {
                run?.preview = next
                run?.asks = true
            }
            run?.isStale = mine.isStale || refused.map { $0.status == 409 || $0.status >= 500 } ?? true
            guard let why = host.importFailed(error, api) else {
                drop()
                return nil
            }
            if run?.asks == true {
                run?.refusal = why
                stage = .asking
            } else {
                self.error = why
                stage = .idle
            }
            saver.resume()
            return nil
        }
    }
}
