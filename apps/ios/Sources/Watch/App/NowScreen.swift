import MapKit
import SwiftUI

struct NowScreen: View {
    var isCovered = false
    @Environment(WatchModel.self) private var model
    @Environment(\.isLuminanceReduced) private var dimmed
    @Environment(\.speak) private var speak
    @State private var band: CGFloat = 160
    @State private var down: CGFloat = 0
    @State private var clock: CGFloat = 0
    @State private var comparing: String?
    @State private var lost: String?

    private var locationNotice: String {
        guard model.view == .nearby else { return L("Use your location to find your nearest stop.") }
        return model.nearbyFromHome
            ? L("Showing stops near home. Use your location to see stops near you.") : L("Use your location to see stops near you.")
    }

    private var notice: String? {
        guard let one = model.choice, one.target == model.view.target, let a = model.answer, one.isToBeConfirmed(under: a) else {
            return lost
        }
        return one.said(over: nil)
    }

    private func sayLostChoice() {
        guard comparing == nil, !isCovered, let said = model.lostChoiceSaid() ?? model.lostElsewhere() else { return }
        lost = said
        speak(said)
    }

    var body: some View {
        TimelineView(.periodic(from: .now, by: dimmed ? 60 : 1)) { _ in
            let now = ServerClock.now
            let shows = model.shows
            ScrollViewReader { scroller in
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        if case .nearby = shows {
                            if let lost { ChoiceNote(text: lost).padding(.bottom, 6).id("notice") }
                            NearbyList(now: now)
                        } else {
                            SkyBand(road: shows.road(now: now)) { inks in
                                CardHead(shows: shows, now: now).environment(\.inks, inks)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                            .accessibilityIdentifier("now.head")
                            .onGeometryChange(for: CGFloat.self) {
                                $0.size.height
                            } action: {
                                band = $0
                            }
                            if let e = model.error {
                                Text(e).font(.footnote).foregroundStyle(Color.warn).padding(.top, 6)
                            }
                            if let notice { ChoiceNote(text: notice).padding(.top, 6).id("notice") }
                            Color.clear.frame(height: 1).id("ground")
                            CardGround(shows: shows, now: now) { comparing = $0 }.padding(.top, 4)
                        }
                        if Locator.shared.undecided {
                            Text(locationNotice).font(.footnote).foregroundStyle(.secondary).padding(.top, 14)
                            Button(L("Continue")) { Locator.shared.ask() }.accessibilityIdentifier("location.continue")
                        }
                        Color.clear.frame(height: 1).id("foot")
                    }
                    .padding(.horizontal, 6)
                    .padding(.top, 10)
                }
                .onChange(of: notice) { if notice != nil { scroller.scrollTo("notice", anchor: .center) } }
                .onChange(of: model.choice) { _, choice in
                    if choice != nil { lost = nil }
                    sayLostChoice()
                    guard let choice, choice.isLost, comparing == nil, choice.target == model.view.target else { return }
                    scroller.scrollTo("compare", anchor: .bottom)
                    speak(choice.said(over: model.answer?.card?.compare))
                }
                .clearUnderClock()
                .mask {
                    VStack(spacing: 0) {
                        LinearGradient(
                            stops: [
                                .init(color: .clear, location: 0), .init(color: .clear, location: clock / (clock + 12)),
                                .init(color: .black, location: 1),
                            ],
                            startPoint: .top, endPoint: .bottom
                        )
                        .frame(height: clock + 12)
                        Color.black
                    }
                    .ignoresSafeArea()
                }
                .onScrollGeometryChange(for: CGFloat.self) {
                    $0.contentInsets.top
                } action: { _, top in
                    clock = max(clock, top)
                }
                .onScrollGeometryChange(for: CGFloat.self) {
                    $0.contentOffset.y + $0.contentInsets.top
                } action: { _, d in
                    down = d
                }
                .containerBackground(for: .navigation) {
                    if case .nearby = shows { Color.black } else { SkyBackdrop().opacity(skyLeft).background(.black) }
                }
                #if DEBUG
                    .task {
                        guard let to = ProcessInfo.processInfo.environment["TERMINUS_SCROLL"], ["ground", "foot"].contains(to) else {
                            return
                        }
                        try? await Task.sleep(for: .seconds(3))
                        scroller.scrollTo(to, anchor: to == "foot" ? .bottom : .top)
                    }
                #endif
            }
        }
        .compareSheet($comparing, onDismiss: sayLostChoice) {
            CompareSheet(key: $0, answer: model.answer, busy: model.signalling, choice: model.choice, saved: model.savedTimes) {
                model.choose($0, trip: $1)
            }
        }
        .onChange(of: comparing == nil) { _, isClosed in if isClosed { model.forgetChoice() } }
        .onChange(of: model.lostChoice) { sayLostChoice() }
        .onChange(of: isCovered) { sayLostChoice() }
        .task(id: lost) {
            guard lost != nil else { return }
            try? await Task.sleep(for: .seconds(6))
            if !Task.isCancelled { lost = nil }
        }
    }

    private var skyLeft: Double {
        let gone = max(band - SkyBand<EmptyView>.strip, 1)
        let start = gone * 0.5
        return min(1, max(0, 1 - Double((down - start) / (gone - start))))
    }
}

struct CardHead: View {
    let shows: NowShows
    let now: Date
    @Environment(\.inks) private var inks
    @Environment(WatchModel.self) private var model

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            switch shows {
            case .nearby:
                EmptyView()
            case .checking:
                HStack(spacing: 8) {
                    ProgressView().frame(width: 20, height: 20)
                    Text(L("Checking…")).foregroundStyle(inks.muted)
                }
                .padding(.vertical, 8)
            case .waiting(let text):
                Text(text).font(.title3.weight(.semibold)).accessibilityIdentifier("now.waiting")
            case .offline(let lines):
                Text("\(L("Offline")) · \(lines.head)").font(.footnote.weight(.semibold)).foregroundStyle(inks.muted)
                Text(lines.big).font(.title3.weight(.bold))
                if let how = lines.how { Text(how).font(.footnote) }
            case .dayDone(let a):
                if a.card?.choose != nil, let head = a.card?.heading { Text(head).font(.footnote).foregroundStyle(inks.muted) }
                Text(a.label).font(.title2.weight(.heavy)).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("now.label")
                if let sub = a.card?.choose == nil ? a.doneSub : L("Choose a stop on your iPhone.") {
                    Text(sub).font(.footnote).foregroundStyle(inks.muted)
                }
            case .journey(let a, let j):
                Lead(answer: a, now: now)
                Text(j.title).font(.footnote).foregroundStyle(inks.muted)
                LeaveHead(answer: a, journey: j, now: now)
                let under = [JourneyText.by(a, j, now: now), j.slack].compactMap { $0 }.joined(separator: " · ")
                if !under.isEmpty { Text(under).font(.footnote).foregroundStyle(a.leaveLate ? inks.late : inks.muted) }
                let live = a.saysLive(at: now)
                if live || (!a.isClassPlan && a.card?.crowd != nil) {
                    HStack(spacing: 6) {
                        if live {
                            HStack(spacing: 3) {
                                Circle().fill(inks.good).frame(width: 5, height: 5)
                                SkyPill(text: L("Live"), color: inks.good)
                            }
                        }
                        if !a.isClassPlan, let crowd = a.card?.crowd { SkyPill(text: crowd, color: inks.muted) }
                    }
                    .padding(.top, 2)
                }
            case .classPlan(let a):
                Lead(answer: a, now: now)
                Text([a.dest?.label, a.classAt.map(a.startsAt)].compactMap { $0 }.joined(separator: " · "))
                    .font(.footnote).foregroundStyle(inks.muted)
                Text(a.leaveHeadline(now: now) ?? "").font(.title3.weight(.bold)).foregroundStyle(a.leaveLate ? inks.late : inks.ink)
                    .accessibilityIdentifier("now.leave")
                if let at = a.leaveAt, a.phase != "waiting", at > now {
                    Text(JourneyText.inTime(Int(at.timeIntervalSince(now)))).font(.footnote.weight(.semibold))
                        .foregroundStyle(inks.smallAccent).monospacedDigit()
                }
            case .plain(let a, let old):
                let words = a.words(old: old)
                if !old { Lead(answer: a, now: now) }
                if let head = words.heading { Text(head).font(.footnote).foregroundStyle(inks.muted) }
                Text(words.title).font(.title3.weight(.bold)).foregroundStyle(old ? inks.muted : inks.ink)
                if old {
                    Text(model.oldWords).font(.footnote).foregroundStyle(inks.muted)
                } else if let at = a.departure {
                    let left = Int(at.timeIntervalSince(now))
                    Text(JourneyText.leaves(left: left)).font(.footnote.weight(.semibold))
                        .foregroundStyle(left > 0 ? inks.smallAccent : inks.muted).monospacedDigit()
                }
            }
        }
        .padding(.top, 2)
        .accessibilityElement(children: .combine)
    }
}

private struct Lead: View {
    let answer: NextAnswer
    let now: Date
    @Environment(\.inks) private var inks

    var body: some View {
        if let notice = answer.card?.notice { Text(notice).font(.footnote).foregroundStyle(inks.warn) }
        if let phase = answer.card?.phaseText { SkyPill(text: phase, color: inks.smallAccent) }
        if answer.phase == "riding", let ride = answer.card?.ride {
            ProgressView(value: ride.progress(at: now)).tint(inks.accent).padding(.vertical, 2)
            Text(ride.nextText(at: now, withChange: false)).font(.footnote)
            if let change = ride.change { Text(change.text).font(.footnote).foregroundStyle(inks.muted) }
        }
        if let warning = answer.card?.warning { Text(warning).font(.footnote.weight(.semibold)).foregroundStyle(inks.warn) }
    }
}

private struct LeaveHead: View {
    let answer: NextAnswer
    let journey: Journey
    let now: Date
    @Environment(\.inks) private var inks

    var body: some View {
        Text(JourneyText.leaveHead(answer, journey, now: now, inks: inks))
            .font(.system(.title3, weight: .heavy))
            .monospacedDigit()
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("now.leave")
    }
}

struct SkyPill: View {
    let text: String
    let color: Color

    var body: some View {
        Text(text)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(color)
    }
}

struct CardGround: View {
    let shows: NowShows
    let now: Date
    let compare: (String) -> Void
    @Environment(WatchModel.self) private var model

    @ViewBuilder private func comparison(_ a: NextAnswer) -> some View {
        if let list = a.card?.compare?.open(at: now) {
            CompareButton(compare: list, busy: model.signalling, choice: model.choice) { compare(a.comparisonKey) }.id("compare")
        } else if let lost = a.leftUnsaid(model.choice, at: now) {
            ChoiceNote(text: lost).id("compare")
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            switch shows {
            case .nearby, .checking, .waiting, .offline:
                EmptyView()
            case .dayDone(let a):
                if let u = a.card?.upcoming { UpcomingCard(upcoming: u) }
                if !a.places.isEmpty {
                    Text(L("Going somewhere anyway?")).font(.footnote.weight(.semibold)).foregroundStyle(Color.muted).padding(.top, 6)
                    ForEach(a.places, id: \.key) { p in
                        Button(p.label) { model.choose(.place(key: p.key, label: p.label)) }
                    }
                }
            case .journey(let a, let j):
                Steps(answer: a, journey: j, now: now).padding(.top, 4)
                if j.bus == nil, let backup = j.backupText {
                    Label(backup, systemImage: "bus").font(.footnote).foregroundStyle(Color.muted)
                }
                Small(answer: a, quality: j.bus != nil && !j.live)
                comparison(a)
                Directions(answer: a)
            case .classPlan(let a):
                if let how = a.card?.catch {
                    Text(how).font(.body.weight(.semibold)).foregroundStyle(a.leaveLate ? Color.bad : Color.ink)
                }
                if let arrive = a.card?.arrive { Text(arrive).font(.footnote).foregroundStyle(a.leaveLate ? Color.bad : Color.muted) }
                Small(answer: a, quality: false)
                if let q = a.qualityText { Text(q).font(.caption2).foregroundStyle(Color.muted) }
                comparison(a)
                Directions(answer: a)
            case .plain(let a, let old):
                if !old {
                    if !a.detail.isEmpty { Text(a.detail).font(.footnote) }
                    if let leave = a.leaveText(now: now) { Text(leave).font(.body.weight(.semibold)) }
                    let pills = [
                        (a.card?.ride == nil ? a.timing?.text : nil).map { ($0, timingColor(a.timing?.status)) },
                        a.crowdText.map { ($0, Color.muted) },
                    ].compactMap { $0 }
                    if !pills.isEmpty {
                        HStack(spacing: 4) { ForEach(pills, id: \.0) { SkyPill(text: $0.0, color: $0.1) } }
                    }
                    if let q = a.qualityText { Text(q).font(.caption2).foregroundStyle(Color.muted) }
                    comparison(a)
                }
                if a.card?.onFoot == nil || a.walkIsAhead(at: now) { Directions(answer: a) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func timingColor(_ status: String?) -> Color {
        switch status {
        case "late": .bad
        case "tight": .warn
        default: .good
        }
    }
}

private struct Small: View {
    let answer: NextAnswer
    let quality: Bool

    var body: some View {
        if let e = answer.card?.estimate { Text(e).font(.caption2).foregroundStyle(Color.muted) }
        if quality, let q = answer.qualityText { Text(q).font(.caption2).foregroundStyle(Color.muted) }
    }
}

private struct UpcomingCard: View {
    let upcoming: Upcoming

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(upcoming.when).font(.caption2.weight(.semibold)).textCase(.uppercase).foregroundStyle(Color.brand)
            Text(upcoming.title).font(.headline)
            if !upcoming.where.isEmpty { Text(upcoming.where).font(.footnote).foregroundStyle(Color.muted) }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

private struct Steps: View {
    let answer: NextAnswer
    let journey: Journey
    let now: Date

    var body: some View {
        let a = answer
        let j = journey
        VStack(alignment: .leading, spacing: 0) {
            if j.walk != nil {
                Point(time: j.leave ?? L("now"), dot: .start, line: .walk, below: j.walkText) {
                    Text(L("Leave")).font(.headline)
                }
            }
            if let bus = j.bus {
                Point(
                    time: bus.board, dot: j.walk == nil ? .start : .stop, line: .ride(serviceColor(bus.color)),
                    below: j.change?.firstRideText ?? j.rideText
                ) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(bus.stop).font(.headline)
                        HStack(spacing: 4) {
                            BusBadge(svc: bus.svc, color: bus.color, size: 12, paid: bus.paid)
                            if let busIn = JourneyText.busIn(j, now: now) {
                                Text(busIn).font(.caption2).foregroundStyle(Color.muted).lineLimit(1).monospacedDigit()
                            }
                        }
                    }
                }
            }
            if let c = j.change {
                Point(
                    time: c.bus.board, dot: .stop, line: .ride(serviceColor(c.bus.color)),
                    below: [c.changeText, c.rideText].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
                ) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(c.stop).font(.headline)
                        BusBadge(svc: c.bus.svc, color: c.bus.color, size: 12, paid: c.bus.paid)
                    }
                }
            }
            if j.walkEnd != nil {
                Point(time: j.arriveStop ?? "", dot: .stop, line: .walk, below: j.walkEndText) {
                    Text(j.toStop).font(.headline)
                }
            }
            Point(time: j.arrive ?? "", dot: .end, line: nil, below: j.slack, late: a.leaveLate) {
                Text(j.bus == nil || j.walkEnd != nil ? j.place : j.toStop).font(.headline)
            }
        }
        .accessibilityElement(children: .combine)
    }

    enum Dot { case start, stop, end }
    enum Kind {
        case walk
        case ride(Color)
    }

    struct Point<Title: View>: View {
        let time: String
        let dot: Dot
        let line: Kind?
        let below: String?
        var late = false
        @ViewBuilder var title: Title

        var body: some View {
            HStack(alignment: .top, spacing: 6) {
                VStack(spacing: 0) {
                    Canvas { g, size in
                        let c = CGPoint(x: size.width / 2, y: size.height / 2)
                        func circle(_ r: CGFloat) -> Path { Path(ellipseIn: CGRect(x: c.x - r, y: c.y - r, width: 2 * r, height: 2 * r)) }
                        switch dot {
                        case .start: g.fill(circle(5), with: .color(.brand))
                        case .stop: g.stroke(circle(4), with: .color(.ink), lineWidth: 2.5)
                        case .end: g.stroke(circle(5), with: .color(.brand), lineWidth: 4)
                        }
                    }
                    .frame(width: 14, height: 14)
                    .padding(.top, 2)
                    if let line {
                        Canvas { g, size in
                            var p = Path()
                            p.move(to: CGPoint(x: size.width / 2, y: 0))
                            p.addLine(to: CGPoint(x: size.width / 2, y: size.height))
                            switch line {
                            case .walk:
                                g.stroke(p, with: .color(.muted), style: StrokeStyle(lineWidth: 2.5, lineCap: .round, dash: [1.5, 5]))
                            case .ride(let c): g.stroke(p, with: .color(c), style: StrokeStyle(lineWidth: 5, lineCap: .round))
                            }
                        }
                        .frame(width: 14)
                        .frame(maxHeight: .infinity)
                        .padding(.vertical, 2)
                    }
                }
                .frame(maxHeight: .infinity, alignment: .top)
                VStack(alignment: .leading, spacing: 1) {
                    Text(time).font(.caption.weight(.semibold)).foregroundStyle(Color.muted).monospacedDigit()
                    title
                    if let below {
                        Text(below).font(.caption2).foregroundStyle(late ? Color.bad : Color.muted).padding(.top, 2)
                    }
                }
                .padding(.bottom, line == nil ? 0 : 8)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .fixedSize(horizontal: false, vertical: true)
        }
    }
}

private struct Directions: View {
    let answer: NextAnswer

    var body: some View {
        let onFoot = answer.card?.onFoot
        if let w = answer.card?.walkTo {
            button(onFoot?.button ?? L("Directions to %@", w.name)) {
                open(w.name, w.lat, w.lon, [MKLaunchOptionsDirectionsModeKey: MKLaunchOptionsDirectionsModeWalking])
            }
        } else if let onFoot {
            button(onFoot.button) { open(onFoot.stop.name, onFoot.stop.lat, onFoot.stop.lon) }
        }
    }

    private func button(_ words: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(words).multilineTextAlignment(.center)
        }
        .tint(.brand)
        .padding(.top, 4)
        .accessibilityIdentifier("directions")
    }

    private func open(_ name: String, _ lat: Double, _ lon: Double, _ options: [String: Any]? = nil) {
        let item = MKMapItem(placemark: MKPlacemark(coordinate: CLLocationCoordinate2D(latitude: lat, longitude: lon)))
        item.name = name
        item.openInMaps(launchOptions: options)
    }
}

extension View {
    @ViewBuilder fileprivate func clearUnderClock() -> some View {
        if #available(watchOS 26, *) {
            scrollEdgeEffectHidden(true, for: .top)
        } else {
            self
        }
    }
}
