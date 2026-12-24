import SwiftUI

struct JourneyView: View {
    let answer: NextAnswer
    let journey: Journey
    let inks: Inks
    let page: Color
    let now: Date

    static let step: CGFloat = 36

    static func height(_ j: Journey) -> CGFloat {
        step * CGFloat((j.bus != nil ? 3 : 2) + (j.change != nil ? 1 : 0)) - (lastUnder(j) == nil ? 12 : 0)
    }

    static func lastUnder(_ j: Journey) -> String? { j.walkEnd != nil ? JourneyText.arriveWhere(j) : j.slack }

    private enum Dot { case you, stop, there }

    var body: some View {
        let j = journey
        let there = j.bus != nil ? (j.toStop.isEmpty ? j.place : j.toStop) : j.place
        return VStack(alignment: .leading, spacing: 0) {
            if j.walk != nil {
                stepRow(time: j.leave ?? L("Now"), dot: .you, rail: .walk, name: L("Leave"), under: JourneyText.walk(j), bus: nil)
            }
            if let bus = j.bus {
                stepRow(
                    time: bus.board, dot: .stop, rail: .ride(bus.color), name: bus.stop,
                    under: j.change?.firstRideText ?? JourneyText.ride(j), bus: bus)
            }
            if let c = j.change {
                stepRow(
                    time: c.bus.board, dot: .stop, rail: .ride(c.bus.color), name: c.stop, under: c.changeText, bus: c.bus, countdown: false
                )
            }
            stepRow(time: j.arriveStop ?? j.arrive ?? "", dot: .there, rail: nil, name: there, under: Self.lastUnder(j), bus: nil)
        }
    }

    private enum Rail {
        case walk
        case ride(String?)
    }

    private func stepRow(time: String, dot: Dot, rail: Rail?, name: String, under: String?, bus: Journey.Bus?, countdown: Bool = true)
        -> some View
    {
        HStack(alignment: .top, spacing: 6) {
            Text(verbatim: time).font(.system(size: 13, weight: .medium)).foregroundStyle(inks.ink).lineLimit(1).frame(
                width: 64, alignment: .leading)
            VStack(spacing: 2) {
                switch dot {
                case .you: Circle().fill(inks.accent).frame(width: 11, height: 11)
                case .stop, .there:
                    Circle().strokeBorder(dot == .there ? inks.accent : inks.ink, lineWidth: 3).background(Circle().fill(page)).frame(
                        width: 11, height: 11)
                }
                switch rail {
                case .walk:
                    VStack(spacing: 2.5) { ForEach(0..<4, id: \.self) { _ in Circle().fill(inks.muted).frame(width: 2.5, height: 2.5) } }
                case .ride(let color):
                    Capsule().fill(serviceColor(color)).frame(width: 3, height: Self.step - 15)
                case nil: EmptyView()
                }
            }
            .frame(width: 14)
            .padding(.top, 3)
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 6) {
                    Text(verbatim: name).font(.system(size: 13, weight: .bold)).foregroundStyle(inks.ink).lineLimit(1)
                    if let bus {
                        BusBadge(svc: bus.svc, color: bus.color, size: 11, paid: bus.paid)
                        if countdown, let inAt = JourneyText.busIn(journey, now: now) { small(inAt, inks.muted, 11) }
                    }
                }
                if let under { small(under, inks.muted, 11.5) }
            }
            Spacer(minLength: 0)
        }
        .frame(height: dot == .there && under == nil ? Self.step - 12 : Self.step, alignment: .top)
    }
}
