import SwiftUI

enum OriginRowState: Equatable {
    case none, awaited
    case named(String)

    static func of(denied: Bool, shows: NowShows, failed: Bool, leaving: NextAnswer?) -> OriginRowState {
        guard denied else { return .none }
        if let origin = shows.startsFrom { return .named(origin.text) }
        guard shows.awaitsAnswer, !failed, leaving.map({ $0.origin != nil }) ?? true else { return .none }
        return .awaited
    }
}

struct OriginRow: View {
    let state: OriginRowState
    let action: () -> Void
    @Environment(\.inks) private var inks

    private var text: String { if case .named(let text) = state { text } else { " " } }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Image(systemName: "mappin.and.ellipse")
                    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                    .foregroundStyle(inks.muted)
                    .accessibilityHidden(true)
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) {
                        start.lineLimit(1)
                        Spacer(minLength: 0)
                        change
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        start.fixedSize(horizontal: false, vertical: true)
                        change
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .opacity(state == .awaited ? 0 : 1)
        .background(inks.pane, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(inks.line))
        .disabled(state == .awaited)
        .accessibilityHidden(state == .awaited)
        .accessibilityIdentifier("origin")
    }

    private var start: some View { Text(text).font(.subheadline) }
    private var change: some View { Text(L("Change")).font(.subheadline.weight(.semibold)).foregroundStyle(inks.accent) }
}

struct LocationLine: View {
    @Environment(\.inks) private var inks

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
                name
                Spacer(minLength: 0)
                open
            }
            VStack(alignment: .leading, spacing: 0) {
                name
                open
            }
        }
        .font(.subheadline)
        .frame(minHeight: 44)
    }

    private var name: some View { Text(L("Your location")) }
    private var open: some View {
        Button(L("Open Settings")) { openAppSettings() }
            .fontWeight(.semibold)
            .foregroundStyle(inks.accent)
            .frame(minHeight: 44)
            .accessibilityLabel(L("Open Settings") + ", " + L("Your location"))
            .accessibilityIdentifier("origin.settings")
    }
}
