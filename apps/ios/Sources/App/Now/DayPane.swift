import SwiftUI

enum DayPane: Equatable {
    case rows, skeleton, blank, oneColumn
    case oneColumnWithTheCard

    static func of(kept: DayPlan?, now: Date) -> DayPane {
        guard let kept else { return .skeleton }
        if kept.items.isEmpty { return .oneColumn }
        return kept.isFor(now) ? .rows : .skeleton
    }

    var isPlaceholder: Bool { self == .skeleton || self == .blank || self == .oneColumnWithTheCard }

    mutating func dayAnswered(rows: Bool, cardToCome: Bool) {
        if rows { self = .rows } else { self = cardToCome && isPlaceholder ? .oneColumnWithTheCard : .oneColumn }
    }

    mutating func dayFailed() { if self == .skeleton { self = .blank } }

    mutating func cardAnswered() { if self == .oneColumnWithTheCard { self = .oneColumn } }
}

struct DaySkeleton: View {
    let blank: Bool
    @ScaledMetric(relativeTo: .subheadline) private var timeWidth: CGFloat = 72

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            SectionLabel(L("Today")).padding(.bottom, 6)
            VStack(alignment: .leading, spacing: 0) {
                ForEach(0..<3, id: \.self) { i in
                    HStack(alignment: .top, spacing: 8) {
                        SkeletonLine(font: .subheadline, points: timeWidth * 0.62).frame(width: timeWidth, alignment: .leading)
                        VStack(alignment: .leading, spacing: 2) {
                            SkeletonLine(fraction: SkeletonWidths.name(i))
                            SkeletonLine(font: .footnote, fraction: SkeletonWidths.sub(i))
                        }
                    }
                    .padding(.vertical, 6)
                    .frame(minHeight: 48)
                }
            }
            .shimmering(!blank)
            .skeletonSpoken()
        }
        .opacity(blank ? 0 : 1)
        .accessibilityHidden(blank)
        .accessibilityIdentifier("day.skeleton")
    }
}
