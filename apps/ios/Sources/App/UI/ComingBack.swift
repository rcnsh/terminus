import SwiftUI
import UIKit

extension View {
    func onComingBack(_ look: @escaping () -> Void) -> some View { modifier(ComingBack(look: look)) }
}

private struct ComingBack: ViewModifier {
    let look: () -> Void
    @Environment(\.scenePhase) private var phase

    func body(content: Content) -> some View {
        content
            .onChange(of: phase) { _, p in if p == .active { look() } }
            .background(WindowInUse(used: look))
    }
}

private struct WindowInUse: UIViewRepresentable {
    let used: () -> Void

    func makeUIView(context: Context) -> Watcher { Watcher() }
    func updateUIView(_ view: Watcher, context: Context) { view.used = used }

    final class Watcher: UIView {
        var used: () -> Void = {}

        init() {
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            registerForTraitChanges([UITraitActiveAppearance.self]) { (view: Watcher, _: UITraitCollection) in
                if view.traitCollection.activeAppearance == .active { view.used() }
            }
        }

        required init?(coder: NSCoder) { nil }
    }
}
