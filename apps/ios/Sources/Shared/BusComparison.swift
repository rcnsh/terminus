import SwiftUI

struct BusAlternative: Decodable, Sendable {
    let leaveAt: String
    let leave: String
    let route: String
    let arrive: String
    let late: Bool

    var deadline: Date? { parseISODate(leaveAt) }
}

extension Array where Element == BusAlternative {
    func available(at now: Date) -> [BusAlternative] {
        filter { ($0.deadline ?? .distantPast) > now }
    }
}

struct BusComparison: View {
    let answer: NextAnswer
    let now: Date
    @Binding var comparing: Trip?

    struct Trip: Equatable {
        let destination: String?
        let classAt: String?
    }

    var body: some View {
        if let rows = answer.card?.alternatives.available(at: now), !rows.isEmpty {
            let trip = Trip(destination: answer.dest?.label, classAt: answer.timing?.classAt)
            let expanded = comparing == trip
            VStack(alignment: .leading, spacing: 10) {
                Button {
                    comparing = expanded ? nil : trip
                } label: {
                    HStack {
                        Text(L("Compare buses"))
                        Spacer()
                        Image(systemName: expanded ? "chevron.up" : "chevron.down").accessibilityHidden(true)
                    }
                    .frame(maxWidth: .infinity)
                    #if os(iOS)
                        .frame(minHeight: 32)
                    #endif
                }
                .buttonStyle(.bordered)
                .accessibilityIdentifier("compareBuses")
                if expanded {
                    ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
                        if index > 0 { Divider() }
                        VStack(alignment: .leading, spacing: 3) {
                            Text(row.leave).fontWeight(.semibold)
                            Text(row.route).foregroundStyle(.secondary)
                            Text(row.arrive).foregroundStyle(row.late ? Color.red : Color.primary)
                        }
                        .font(.callout)
                        .monospacedDigit()
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("busAlternative")
                    }
                }
            }
            .padding(.top, 8)
        }
    }
}
