import SwiftUI

struct TileRow: View {
    let v: NearbyModel
    let row: [StopBus]
    let shown: [StopBus]
    let cols: Int
    let inks: Inks
    let height: CGFloat

    var body: some View {
        HStack(spacing: 0) {
            ForEach(0..<cols, id: \.self) { i in
                if i > 0 { VRule(inks: inks, inset: 8) }
                Group {
                    if i < row.count { NearbyTile(v: v, b: row[i], shown: shown, inks: inks, big: cols < 3) } else { Color.clear }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }
        }
        .frame(height: height)
    }
}

struct NearbyTile: View {
    let v: NearbyModel
    let b: StopBus
    let shown: [StopBus]
    let inks: Inks
    let big: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ViewThatFits(in: .horizontal) {
                if big { head(time: 24, spacing: 8) }
                head(time: 21, spacing: 8)
                head(time: 18, spacing: 4)
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 4) {
                        Badge(b: b, size: 14)
                        TimeText(v: v, b: b, inks: inks, size: 18)
                    }
                    beside
                }
            }
            Text(verbatim: v.nextLine(b, shown)).font(.system(size: 13, weight: .medium)).foregroundStyle(inks.ink).lineLimit(2)
                .padding(.top, 2)
            if !big && !b.later.isEmpty { small(v.laterLine(b), inks.muted, 11) }
            Spacer(minLength: 0)
            NearbyPills(v: v, b: b, inks: inks)
        }
        .padding(.horizontal, 10)
        .padding(.top, 6)
        .padding(.bottom, 3)
    }

    private func head(time: CGFloat, spacing: CGFloat) -> some View {
        HStack(spacing: spacing) {
            Badge(b: b, size: 14)
            TimeText(v: v, b: b, inks: inks, size: time)
            Spacer(minLength: 0)
            beside
        }
    }

    @ViewBuilder private var beside: some View {
        if let left = v.minutes(b) {
            MinutesChip(b: b, left: left, inks: inks, size: 11)
        } else if big, let next = b.later.first {
            VStack(alignment: .trailing, spacing: 0) {
                small(L("then"), inks.muted, 10)
                small(v.clock(next), inks.muted, 10)
            }
        }
    }
}

struct NearbyPills: View {
    let v: NearbyModel
    let b: StopBus
    let inks: Inks

    var body: some View {
        if b.first {
            ViewThatFits(in: .horizontal) {
                ForEach(v.firstLabels(b), id: \.self) { PillView(pill: WidgetPill(text: $0, good: false), inks: inks).fixedSize() }
            }
        } else {
            HStack(spacing: 4) {
                if b.liveNow {
                    PillView(pill: WidgetPill(text: L("Live"), good: true), inks: inks)
                } else if !b.live {
                    PillView(pill: WidgetPill(text: L("Estimate"), good: false), inks: inks)
                }
                if let crowd = crowdWords(b.crowd, inks) {
                    Text(verbatim: crowd.0).font(.system(size: 11, weight: .medium)).foregroundStyle(crowd.1).lineLimit(1)
                        .padding(.horizontal, 7).padding(.vertical, 2).background(inks.chip ?? inks.raised, in: Capsule())
                }
            }
        }
    }
}

func crowdWords(_ crowd: String?, _ inks: Inks) -> (String, Color)? {
    switch crowd {
    case "low": (L("Seats"), inks.good)
    case "medium": (L("Busy"), inks.muted)
    case "high": (L("Packed"), inks.late)
    default: nil
    }
}

struct TimeText: View {
    let v: NearbyModel
    let b: StopBus
    let inks: Inks
    let size: CGFloat

    var body: some View {
        Text(verbatim: v.timeText(b)).font(.system(size: size, weight: .bold)).monospacedDigit()
            .foregroundStyle(v.old && !b.first ? inks.muted : inks.ink).lineLimit(1).fixedSize()
    }
}

struct MinutesChip: View {
    let b: StopBus
    let left: Int
    let inks: Inks
    let size: CGFloat

    var body: some View {
        Text(verbatim: NearbyBoard.minutesText(left, live: b.live))
            .font(.system(size: size, weight: left == 0 ? .bold : .medium)).monospacedDigit()
            .foregroundStyle(left == 0 ? inks.good : inks.ink).lineLimit(1).fixedSize()
            .padding(.horizontal, 6).padding(.vertical, 1)
            .background(inks.chip ?? inks.raised, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
}

struct Badge: View {
    let b: StopBus
    let size: CGFloat

    var body: some View { BusBadge(svc: b.svc, color: b.color, size: size, paid: b.paid) }
}

struct VRule: View {
    let inks: Inks
    let inset: CGFloat

    var body: some View { Rectangle().fill(inks.line).frame(width: 1).padding(.vertical, inset) }
}

struct HRule: View {
    let inks: Inks

    var body: some View { Rectangle().fill(inks.line).frame(height: 1).padding(.horizontal, 12) }
}
