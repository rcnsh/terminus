import SwiftUI

struct TargetsList: View {
    @Environment(WatchModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var confirmUnpair = false

    var body: some View {
        List {
            Section {
                row(.plan)
                row(.nearby)
                ForEach(model.places, id: \.key) { p in row(.place(key: p.key, label: p.label)) }
            }
            Section {
                Button(L("Unpair this watch"), role: .destructive) { confirmUnpair = true }
                    .accessibilityIdentifier("unpair")
            } footer: {
                Text(L("Your timetable stays on your iPhone.")).font(.footnote)
            }
        }
        .confirmationDialog(L("Unpair this watch?"), isPresented: $confirmUnpair, titleVisibility: .visible) {
            Button(L("Unpair"), role: .destructive) {
                model.signOut()
                dismiss()
            }
            Button(L("Cancel"), role: .cancel) {}
        }
    }

    private func row(_ v: WatchModel.View) -> some View {
        Button {
            model.choose(v)
            dismiss()
        } label: {
            HStack {
                Text(v.label).lineLimit(2)
                Spacer(minLength: 4)
                if model.view == v { Image(systemName: "checkmark").foregroundStyle(Color.brand) }
            }
        }
        .accessibilityAddTraits(model.view == v ? .isSelected : [])
        .accessibilityIdentifier("target.\(v.label)")
    }
}
