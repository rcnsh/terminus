import AppKit
import SwiftUI

struct Main: View {
    @Bindable var model: AppModel
    @Environment(\.openWindow) private var openWindow
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var answer: NextAnswer? { model.shown }

    private var locationNotice: String {
        model.showNearby ? L("Use your location to see stops near you.") : L("Start from my nearest stop")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Header(model: model)

            if model.updateRequired {
                Banner(icon: "exclamationmark.arrow.circlepath", tint: Color.bad, text: L("Update terminus to keep using it.")) {
                    if Updater.shared.running {
                        Button(L("Update")) { Updater.shared.checkNow() }
                    } else {
                        Button(L("Download")) { NSWorkspace.shared.open(URL(string: "\(Api.linkBase)/download/mac")!) }
                    }
                }
            } else if let v = model.update {
                Banner(icon: "arrow.down.circle.fill", tint: .orange, text: L("terminus %@ is out", v)) {
                    if Updater.shared.running {
                        Button(L("Update")) { Updater.shared.checkNow() }
                    } else {
                        Button(L("Download")) { NSWorkspace.shared.open(URL(string: "\(Api.linkBase)/download/mac")!) }
                    }
                }
            }

            if let notSaved = model.notSaved {
                Banner(icon: "exclamationmark.triangle.fill", tint: Color.bad, text: notSaved) {
                    Button(L("Settings")) {
                        openWindow(id: "settings")
                        NSApp.activate()
                    }
                }
                .announced(notSaved)
            }

            if let placeFailed = model.placeFailed {
                Banner(icon: "exclamationmark.triangle.fill", tint: Color.bad, text: placeFailed) { EmptyView() }
                    .announced(placeFailed)
            }

            if model.wantsSetup {
                Banner(icon: "house.fill", tint: Color.brand, text: L("Add where you live and your timetable")) {
                    Button(L("Set up")) {
                        openWindow(id: "setup")
                        NSApp.activate()
                    }
                }
            }

            if model.needsLocation || (model.locationDenied && model.showNearby), !model.startIsChosen {
                Banner(icon: model.needsLocation ? "location.fill" : "location.slash", tint: .secondary, text: locationNotice) {
                    if model.needsLocation {
                        Button(L("Continue")) { model.askLocation() }
                    } else {
                        Button(L("Open Settings")) { model.openLocationSettings() }
                    }
                }
            }

            let start = model.startRow(at: model.clock)
            if start != .none { OriginRow(row: start) { model.picking = model.picking == .newFrom ? nil : .newFrom } }

            Tabs(model: model)

            if !model.showNearby, let trip = model.changedTrip { TripBar(model: model, trip: trip, namesStart: start != .none) }

            ZStack(alignment: .top) {
                if model.showNearby {
                    NearbyList(stops: model.nearby, home: model.nearHome).transition(.opacity.combined(with: .offset(y: 6)))
                } else if model.target == .plan, let p = model.offlinePick(at: model.clock) {
                    OfflineDetail(pick: p).transition(.opacity.combined(with: .offset(y: 6)))
                } else {
                    AnswerDetail(
                        answer: answer, now: model.clock, busy: model.signalling,
                        failed: model.searchError ?? model.answerProblem ?? model.problem,
                        undoShownFor: model.removed?.key,
                        old: model.isOld(answer, at: model.clock),
                        onAction: model.signal, choice: model.choice, saved: model.savedTimes,
                        onChoose: { model.choose($0, trip: $1) }, onForget: model.forgetChoice
                    ).transition(.opacity.combined(with: .offset(y: 6)))
                }
            }
            .frame(maxWidth: .infinity, minHeight: 120, alignment: .top)
            .animation(reduceMotion ? nil : .snappy(duration: 0.22), value: model.showNearby)
            .animation(reduceMotion ? nil : .snappy(duration: 0.22), value: model.target)

            if let lost = model.lostChoice {
                ChoiceNote(text: lost).padding(.horizontal, 4).announced(lost)
                    .task {
                        try? await Task.sleep(for: .seconds(6))
                        if model.lostChoice == lost { _ = model.lostChoiceSaid() }
                    }
            }

            if !model.showNearby, model.target == .plan {
                switch model.todayShows {
                case .rows(let day):
                    TodayList(
                        day: day, old: model.listIsOld(at: model.clock), removed: model.removed, removedAt: model.removedAt,
                        removedBefore: model.removedBefore,
                        failed: model.removeFailed, onRemove: model.removeFromToday, onUndo: model.undoRemove
                    ).padding(.horizontal, 4)
                case .skeleton: TodaySkeleton().padding(.horizontal, 4)
                case .nothing: EmptyView()
                }
            }

            if model.reporting {
                ReportForm(model: model)
            } else if model.showReported {
                Text("✓ " + L("Reported, thanks")).font(.caption).foregroundStyle(Color.good).padding(.horizontal, 4)
                    .announced(L("Reported, thanks"))
            } else if !model.showNearby, answer?.card != nil {
                Button(L("Is this wrong?")) { model.startReport() }
                    .buttonStyle(.link)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 4)
            }

            Search(model: model)
        }
        .environment(model)
    }
}

private struct Banner<Tint: ShapeStyle, Action: View>: View {
    let icon: String
    let tint: Tint
    let text: String
    @ViewBuilder let action: Action

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: icon).foregroundStyle(tint).accessibilityHidden(true)
            Text(text).font(.callout)
            Spacer()
            action.controlSize(.small)
        }
        .card(padding: 10)
    }
}

private struct OriginRow: View {
    let row: AppModel.StartRow
    let change: () -> Void

    private var text: String { if case .named(let text) = row { text } else { " " } }

    var body: some View {
        Banner(icon: "mappin", tint: .secondary, text: text) {
            Button(L("Change"), action: change).accessibilityLabel("\(text), \(L("Change"))")
        }
        .opacity(row == .awaited ? 0 : 1)
        .disabled(row == .awaited)
        .accessibilityHidden(row == .awaited)
    }
}

struct ReportForm: View {
    @Bindable var model: AppModel
    @FocusState private var focused: Bool

    static var reasons: [(id: String, label: String)] {
        [
            ("never-came", L("Bus never came")),
            ("times-off", L("Times were off")),
            ("wrong-stop", L("Wrong stop")),
            ("walk-longer", L("Walk is longer")),
            ("wrong-class", L("Wrong class")),
        ]
    }

    static func offered(_ fitting: [String]?) -> [(id: String, label: String)] {
        guard let fitting else { return reasons }
        return reasons.filter { fitting.contains($0.id) }
    }

    private static let nusReasons: Set<String> = ["never-came", "times-off"]
    private var aboutNus: Bool { model.reportFromNus && (model.reportReason.map(Self.nusReasons.contains) ?? false) }

    private var ready: Bool {
        model.reportReason != nil || !model.reportNote.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(L("What was wrong?")).font(.callout.weight(.semibold))
            let offered = Self.offered(model.reportReasons)
            if !offered.isEmpty {
                FlowLayout(spacing: 6, alignment: .top) {
                    ForEach(offered, id: \.id) { r in
                        let on = model.reportReason == r.id
                        Button(r.label) { model.reportReason = on ? nil : r.id }
                            .buttonStyle(.bordered)
                            .tint(on ? Color.brand : nil)
                            .controlSize(.small)
                            .accessibilityAddTraits(on ? .isSelected : [])
                    }
                }
            }
            if aboutNus {
                VStack(alignment: .leading, spacing: 2) {
                    Text(L("Bus times come from NUS")).font(.caption.weight(.semibold))
                    Text(
                        L(
                            "We can't fix late or missing buses."
                        )
                    )
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                }
                .padding(8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.brand.opacity(0.1), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .accessibilityElement(children: .combine)
                .announced(L("Bus times come from NUS"))
            }
            TextField(L("What happened?"), text: $model.reportNote, axis: .vertical)
                .lineLimit(2...4)
                .textFieldStyle(.roundedBorder)
                .focused($focused)
                .onSubmit { model.sendReport() }
            ContactField(contact: $model.reportContact)
                .textFieldStyle(.roundedBorder)
                .onSubmit { model.sendReport() }
            if let r = model.reportResult { Text(r).font(.caption).foregroundStyle(Color.bad).announced(r) }
            HStack {
                Spacer()
                Button(L("Cancel")) { model.cancelReport() }.controlSize(.small).keyboardShortcut(.cancelAction)
                Button(aboutNus ? L("Send anyway") : L("Send")) { model.sendReport() }
                    .controlSize(.small)
                    .keyboardShortcut(.defaultAction)
                    .disabled(model.reportSending || !ready)
            }
        }
        .card(padding: 10)
        .onAppear { focused = true }
    }
}
