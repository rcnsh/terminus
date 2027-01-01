import SwiftUI

struct Toast: View {
    let text: String
    let undo: (() -> Void)?
    let name: String
    let onClose: () -> Void
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let layout =
            typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .trailing, spacing: 4)) : AnyLayout(HStackLayout(spacing: 12))
        layout {
            Text(text).font(.subheadline).foregroundStyle(Color.page).frame(maxWidth: .infinity, alignment: .leading)
            if let undo {
                Button(action: undo) {
                    Text(L("Undo"))
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(Color.brand)
                        .environment(\.colorScheme, scheme == .dark ? .light : .dark)
                        .frame(minWidth: 44, minHeight: 44)
                        .padding(.horizontal, 8)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.vertical, -12)
                .padding(.trailing, -8)
                .accessibilityIdentifier("\(name).undo")
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .frame(maxWidth: 560)
        .background(Color.ink, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
        .transition(.move(edge: .bottom).combined(with: .opacity))
        .onTapGesture(perform: onClose)
        .accessibilityElement(children: .contain)
        .accessibilityAction(.escape, onClose)
        .accessibilityIdentifier("\(name).toast")
    }
}
