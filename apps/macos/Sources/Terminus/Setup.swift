import AppKit
import CoreImage.CIFilterBuiltins
import CoreLocation
import Observation
import SwiftUI
import UniformTypeIdentifiers

@MainActor
@Observable
final class SetupModel {
    var profile: [String: Any]? { saver.doc?.json }
    private var doc: ProfileDoc { saver.doc ?? ProfileDoc([:]) }
    private(set) var campus: Campus?
    @ObservationIgnored private var campusChanges = 0
    var message: String?
    var importing: Bool { importer.isImporting }
    private(set) var finishing = false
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
    var unplaced: [Unplaced] { doc.unplaced }
    var skippedClasses: [Unplaced] { doc.skippedClasses }
    private(set) var me: Me?
    @ObservationIgnored private var meAsked = 0
    @ObservationIgnored private var meShown = 0

    private let token: @MainActor () -> String?
    private let session: @MainActor () -> Int
    private let rejected: @MainActor (String) -> Void
    private var owner: Int?
    var stale: Bool { owner != nil && owner != session() }
    private func current(_ s: Int) -> Bool { s == session() }

    var onSaved: @MainActor (_ isUnplacedChanged: Bool) -> Void = { _ in }
    var saysOutside: @MainActor (String) -> Bool = { _ in false }
    var onImported: @MainActor () -> Void = {}
    private(set) var importFailed: String?
    @ObservationIgnored private var importFailedTask: Task<Void, Never>?

    private let announces: Bool
    @ObservationIgnored private var keepsFailedEdits: Bool
    private var failureShows: Duration = .seconds(4)
    @ObservationIgnored private var standIn: String?
    @ObservationIgnored private let wire: ProfileWire
    @ObservationIgnored private lazy var saver: ProfileSaver = {
        let s = ProfileSaver(wire: wire) { [weak self] in self?.accountToken() }
        s.held = { [weak self] in self?.importer.isSaving ?? false }
        s.tell = { [weak self] in self?.heard($0) }
        s.keeps = { [weak self] in self?.keepsFailedEdits == true ? .whatMayWorkLater : .nothing }
        return s
    }()

    @ObservationIgnored private(set) lazy var importer = Importer(host: self, saver: saver)

    private func accountToken() -> String? {
        guard owner == session() else { return nil }
        let held = standIn ?? token()
        return owner == session() ? held : nil
    }

    init(app: @autoclosure @escaping @MainActor () -> AppModel = .shared, announces: Bool = false) {
        token = { app().currentToken() }
        session = { app().session }
        rejected = { app().rejected($0) }
        self.announces = announces
        keepsFailedEdits = !announces
        wire = .api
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
            wire: ProfileWire = .api
        ) {
            token = { TokenStore.read() }
            self.session = session
            rejected = { _ in }
            self.announces = announces
            keepsFailedEdits = !announces
            said = saveState
            self.failureShows = failureShows
            self.wire = wire
            standIn = "none"
            owner = session()
            saver.loaded(ProfileDoc(profile), tag: version)
            self.campus = campus
            self.devices = devices
            self.pairCode = pairCode
        }
    #endif

    func reset() {
        dropLookup()
        owner = nil
        saver.reset()
        slow?.cancel()
        slow = nil
        stateTask?.cancel()
        said = nil
        importSeen()
        message = nil
        importer.reset()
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
        forgetImportError()
        if let new, let base = new.profile {
            owner = s
            saver.loaded(ProfileDoc(base), tag: new.version)
            me = new.me
            deviceCount = new.me?.devices
            await loadCampus(s)
            return
        }
        let api = Api(token: token)
        let asked = saver.revision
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
            saver.loaded(ProfileDoc(loaded), tag: tag, askedAt: asked)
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

    var homeStops: [String] { doc.homeStops }
    var homeWalkMin: Int { doc.homeWalkMin }
    var walkPace: String { doc.walkPace }
    var clock: String { doc.clock }
    var publicBuses: Bool { doc.publicBuses }
    var preferBus: Bool { doc.preferBus }
    var dayStartMin: Int { doc.dayStartMin }
    var dayEndMin: Int { doc.dayEndMin }
    var share: String? { profile?["share"] as? String }
    var importedClasses: Int { doc.trips.count }
    var residence: Campus.Residence? { campus.flatMap { doc.residence(in: $0) } }
    var limits: ProfileDoc.Limits { doc.limits }

    private(set) var nearestNote: String?
    private(set) var nearestIsStuck = false
    @ObservationIgnored private var lookups = 0
    @ObservationIgnored private var lookingForStop = false

    private func dropLookup() {
        lookups += 1
        lookingForStop = false
        nearestNote = nil
        nearestIsStuck = false
    }

    func leftHome() {
        guard !lookingForStop else { return }
        nearestNote = nil
        nearestIsStuck = false
    }

    func setHomeStops(_ stops: [String]) {
        dropLookup()
        edit { $0.setHomeStops(stops) }
    }

    func setFirstHomeStop(_ code: String) {
        dropLookup()
        edit { $0.setFirstHomeStop(code) }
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
            nearestIsStuck = true
            return
        }
        guard !Here(loc).rough else {
            nearestNote = L("Your location is too rough to tell which stop is nearest.")
            nearestIsStuck = true
            return
        }
        setFirstHomeStop(near.code)
        guard homeStops.first == near.code else { return }
        nearestNote = L("Picked %@. Change it if you use a different stop.", near.name)
    }

    func setResidence(_ r: Campus.Residence) {
        dropLookup()
        edit { $0.setResidence(r) }
    }

    var places: [(key: String, label: String, to: String)] { doc.places.map { ($0.key, $0.label, $0.to) } }

    var maxPlaces: Int { limits.places }

    @discardableResult
    func addPlace(_ d: Destination) -> String? {
        let to = d.goesTo
        if let same = doc.place(at: to) { return L("Already a favourite: %@", same.label) }
        guard places.count < maxPlaces else { return Self.placesFull }
        let label = d.kind == "building" || d.kind == "room" ? d.code : d.label
        edit { $0.addPlace(label: label, to: to) }
        return nil
    }

    private static var placesFull: String { L("Favourites are full. Remove one first.") }

    @discardableResult
    func removePlace(_ key: String) -> RemovedPlace? {
        importer.isSaving ? nil : saver.removePlace(key)
    }

    func restorePlace(_ r: RemovedPlace) {
        guard places.count < maxPlaces else { return }
        edit { $0.restorePlace(r) }
    }

    func setHomeWalk(_ min: Int) { edit(as: .partOfRun) { $0.homeWalkMin = min } }
    func setPace(_ pace: String) { edit { $0.walkPace = pace } }
    func setPublicBuses(_ on: Bool) { edit { $0.publicBuses = on } }
    func setPreferBus(_ on: Bool) { edit { $0.preferBus = on } }
    func setDayStart(_ min: Int) { if min < dayEndMin { edit(as: .partOfRun) { $0.dayStartMin = min } } }
    func setDayEnd(_ min: Int) { if min > dayStartMin { edit(as: .partOfRun) { $0.dayEndMin = min } } }
    func setClock(_ pref: String) {
        Clock.pref = pref
        edit { $0.clock = pref }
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

    var saveState: SaveState? { stale ? nil : said }
    private var said: SaveState?
    @ObservationIgnored private var stateTask: Task<Void, Never>?
    @ObservationIgnored private var slow: Task<Void, Never>?
    var saving: Bool { saver.saving }

    private func edit(as kind: ProfileSaver.Change = .whole, _ change: @escaping ProfileDoc.Change) {
        if !importer.isSaving { saver.edit(as: kind, change) }
    }

    private func heard(_ event: ProfileSaver.Event) {
        switch event {
        case .slow: saySaving()
        case .saved(let saved, let before):
            message = nil
            forgetImportError()
            onSaved(saved.unplaced != before?.unplaced)
        case .settled:
            slow?.cancel()
            slow = nil
            guard !saver.hasLost || said?.failed != true else { return }
            stateTask?.cancel()
            said = nil
        case .failed(let error):
            Clock.pref = clock
            say(.failed(failureMessage(error)), for: failureShows)
        case .turnedAway(let why):
            if why.contains(.classChanged) {
                say(.failed(L("A class was changed on another device. Check it and try again.")), for: failureShows)
            }
            if why.contains(.favouritesFull) { say(.failed(Self.placesFull), for: failureShows) }
        case .rejected(let token): rejected(token)
        }
    }

    private func saySaving() {
        guard announces else { return }
        slow?.cancel()
        slow = Task {
            if said?.failed == true { await stateTask?.value }
            guard !Task.isCancelled, saver.saving else { return }
            say(.saving)
        }
    }

    private func say(_ state: SaveState, for time: Duration? = nil) {
        if state != .saving {
            slow?.cancel()
            slow = nil
        }
        stateTask?.cancel()
        said = state
        guard let time else { return }
        stateTask = Task {
            try? await Task.sleep(for: time)
            guard !Task.isCancelled else { return }
            said = nil
            saver.forgetLost()
        }
    }

    func sendNow() { saver.sendNow() }

    func flush() async { await saver.flush() }

    var classes: [ClassEntry] { doc.classes }

    func setClassStop(_ c: ClassEntry, to: String) { edit { $0.setClassStop(c, to: to) } }

    func removeClass(_ c: ClassEntry) {
        let shown = classes
        edit { $0.removeClass(c, among: shown) }
    }

    func addManual(day: Int, at: Int, end: Int?, to: String, label: String, venue: String = "") {
        let trip = ProfileTrip(day: day, arriveByMin: at, endMin: end.flatMap { $0 > at ? $0 : nil }, to: to, label: label, venue: venue)
        edit { $0.addManual(trip) }
    }

    var usual: [(place: String, day: Int, atMin: Int, label: String, to: String)] {
        let places = doc.places
        return doc.usual.compactMap { u in
            places.first { $0.key == u.place }.map { (u.place, u.day, u.atMin, $0.label, $0.to) }
        }
    }

    func removeUsual(place: String, day: Int, atMin: Int) {
        edit { $0.removeUsual(UsualTime(place: place, day: day, atMin: atMin)) }
    }

    func place(_ u: Unplaced, to: String) { edit { $0.resolve(u, to: to) } }

    func restore(_ u: Unplaced) { edit { $0.restore(u) } }

    func skip(_ u: Unplaced) { edit { $0.resolve(u, to: nil) } }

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

    func leave(_ app: AppModel) async -> Bool {
        guard !finishing else { return false }
        finishing = true
        defer { finishing = false }
        guard await importer.settled() else { return false }
        app.needsSetup = false
        Task { await finish(with: app) }
        return true
    }

    func finish(with app: AppModel) async {
        let mine = session()
        importer.cancel()
        sendNow()
        keepsFailedEdits = false
        var notSaved = saveState?.failure
        if saving {
            await flush()
            notSaved = saver.hasLost ? saveState?.failure ?? notSaved : nil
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
            var seen = $0.json["seen"] as? [String] ?? []
            if !seen.contains("onboarding") { seen.append("onboarding") }
            $0.json["seen"] = seen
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

extension SetupModel: ImportHost {
    var importSession: Int { session() }

    func apiForImport() async -> Api? {
        message = nil
        guard owner == session() else { return nil }
        await flush()
        return mine()?.api
    }

    func importLanded(_ applied: AppliedImport) async {
        onImported()
        let s = session()
        meShown = meAsked
        let asked = askForMe()
        guard let (api, _) = mine() else { return }
        let who = try? await api.me()
        guard current(s) else { return }
        show(who, asked: asked)
    }

    func importFailed(_ error: any Error, _ api: Api) -> String? {
        if refused(error, api.token) { return nil }
        let why = failureMessage(error)
        if !saysOutside(why), importer.isAway {
            importFailed = why
            importFailedTask = Task {
                try? await Task.sleep(for: failureShows)
                if !Task.isCancelled { importFailed = nil }
            }
        }
        return why
    }

    private func forgetImportError() { if importer.link == nil { importer.forgetError() } }

    func importSeen() {
        importer.seen()
        importFailedTask?.cancel()
        importFailed = nil
    }

    func readAfterImport() { Task { await load() } }
}

struct SetupView: View {
    @Bindable var app: AppModel
    @State private var setup: SetupModel
    @State private var step: Int
    @State private var link = ""
    @Environment(\.dismissWindow) private var dismissWindow
    private let steps = 3

    init(app: AppModel, setup: SetupModel = SetupModel(), step: Int = 0) {
        self.app = app
        _setup = State(initialValue: setup)
        _step = State(initialValue: step)
    }

    private var pending: Bool {
        let text = link.trimmingCharacters(in: .whitespacesAndNewlines)
        return step == 1 && !text.isEmpty && text != setup.share
    }

    private func advance() {
        guard !setup.importing else { return }
        if pending {
            Task { await setup.importer.start(link) }
        } else if step + 1 >= steps {
            finish()
        } else {
            step += 1
        }
    }

    private var offersSkip: Bool { step + 1 < steps || setup.profile == nil }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(L("Step %@ of %@", "\(step + 1)", "\(steps)")).font(.callout.weight(.medium)).foregroundStyle(.secondary)
                Spacer()
                let skip = Button(L("Skip setup")) { finish() }.buttonStyle(.link).disabled(setup.finishing)
                if offersSkip { skip } else { skip.hidden() }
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
                            case 1: TimetableStep(setup: setup, link: $link, advance: advance)
                            default:
                                PermissionsStep(app: app)
                                if let result = setup.importer.imported {
                                    Label(L("Timetable saved"), systemImage: "checkmark.circle.fill").foregroundStyle(Color.good)
                                    if !setup.unplaced.isEmpty {
                                        Hint(unplacedCount(setup.unplaced.count))
                                        Hint(L("You can choose stops later in Settings → Timetable."))
                                    }
                                    ForEach(result.leftOut, id: \.self) { Hint($0.said) }
                                }
                            }
                            if step == 1, let e = setup.importer.error {
                                Text(e).font(.callout).foregroundStyle(Color.bad).announced(e)
                                if pending { Button(L("I'll do this later")) { step += 1 }.buttonStyle(.link) }
                            }
                            if let m = setup.message {
                                Text(m).font(.callout).foregroundStyle(Color.bad).announced(m)
                            }
                            SaveLine(state: setup.saveState)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.vertical, 4)
                        .disabled(setup.importer.isSaving)
                    }
                }
            }
            .frame(maxHeight: .infinity, alignment: .top)

            HStack {
                if step > 0 { Button(L("Back")) { step -= 1 }.disabled(setup.importer.isSaving) }
                Spacer()
                let label = pending ? (setup.importing ? L("Importing…") : L("Import")) : step + 1 >= steps ? L("Done") : L("Continue")
                Button(label, action: advance)
                    .keyboardShortcut(.defaultAction)
                    .disabled(setup.profile == nil || setup.importing)
            }
            .padding(.top, 12)
        }
        .padding(20)
        .frame(width: 460, height: 540)
        .task(id: app.session) { if setup.profile == nil || setup.stale { await setup.load(new: app.takeNewAccount()) } }
        .onChange(of: app.session) {
            step = 0
            link = ""
        }
        .onChange(of: step) {
            setup.importer.cancel()
            setup.sendNow()
        }
        .onChange(of: link) { _, l in setup.importer.linkChanged(to: l) }
        .importReview(setup.importer)
    }

    private func finish() {
        Task { if await setup.leave(app) { dismissWindow(id: "setup") } }
    }
}

struct SaveLine: View {
    let state: SetupModel.SaveState?
    var importFailed: String?

    var body: some View {
        if let state { line(state.text, failed: state.failed) }
        if let importFailed { line(importFailed, failed: true) }
    }

    private func line(_ text: String, failed: Bool) -> some View {
        Text(text)
            .font(.callout)
            .foregroundStyle(failed ? Color.bad : .secondary)
            .fixedSize(horizontal: false, vertical: true)
            .announced(text)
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
    @State private var searching = false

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
                LabeledContent(L("Home stop")) { HomeStopButton(campus: campus, setup: setup, searching: $searching) }
                NearestStopRow(campus: campus, setup: setup, app: app, searching: $searching)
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
    @Binding var link: String
    let advance: () -> Void

    var body: some View {
        Group { content }.onAppear { if link.isEmpty { link = setup.share ?? "" } }
    }

    @ViewBuilder private var content: some View {
        StepTitle(title: L("Your timetable"), sub: L("Paste your NUSMods share link."))
        TextField(L("NUSMods share link"), text: $link, prompt: Text(verbatim: "https://nusmods.com/timetable/sem-1/share?…"))
            .textFieldStyle(.roundedBorder)
            .onSubmit(advance)
        Hint(L("In NUSMods: Timetable, then Share/Sync. Copy the link and paste it here."))
        Button {
            NSWorkspace.shared.open(URL(string: "https://nusmods.com/timetable")!)
        } label: {
            HStack(spacing: 4) {
                Text(L("Open NUSMods"))
                Image(systemName: "arrow.up.right").imageScale(.small).accessibilityHidden(true)
            }
        }
        if setup.importedClasses > 0 {
            Hint(setup.importedClasses == 1 ? L("1 class imported.") : L("%@ classes imported.", "\(setup.importedClasses)"))
        }
        ForEach(setup.importer.imported?.leftOut ?? [], id: \.self) { Hint($0.said) }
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
            title: L("Departure reminders"), hint: L("5 min before you leave"), done: app.reminders.works,
            ask: app.reminders.blocked ? L("Open Settings") : L("Turn on")
        ) {
            if app.reminders.blocked { app.reminders.openSettings() } else { Task { await app.reminders.turn(true) } }
        }
        .onDisappear { app.reminders.left() }
        Divider()
        PermissionRow(
            title: L("Your location"), hint: L("Finds your nearest stop"), done: !app.needsLocation && !app.locationDenied,
            ask: app.needsLocation ? L("Continue") : L("Open Settings")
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
