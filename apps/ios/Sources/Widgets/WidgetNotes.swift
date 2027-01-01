import SwiftUI

struct PillView: View {
    let pill: WidgetPill
    let inks: Inks

    var body: some View {
        Text(verbatim: pill.good ? "● \(pill.text)" : pill.text)
            .font(.system(size: 11, weight: .medium))
            .foregroundStyle(pill.good ? inks.good : inks.muted)
            .lineLimit(1)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(inks.chip ?? inks.raised, in: Capsule())
    }
}

struct LabelledNote: View {
    let from: String?
    let note: String
    let ink: Color
    let inks: Inks
    var size: CGFloat = 12
    var bold = false

    var body: some View {
        HStack(spacing: 0) {
            if let from { small("\(from) · ", inks.muted, size, bold: bold) }
            small(note, ink, size, bold: bold)
        }
        .fixedSize()
    }
}

struct NoteLine: View {
    let face: WidgetFace
    let inks: Inks

    var body: some View {
        let ink = face.isUpdating ? inks.muted : inks.late
        ViewThatFits(in: .horizontal) {
            ForEach(face.notes, id: \.self) { small($0, ink, 12).fixedSize() }
            small(face.notes.last ?? "", ink, 12).minimumScaleFactor(0.7)
        }
    }
}

struct HeadNote: View {
    let face: WidgetFace
    let head: String?
    let inks: Inks

    var body: some View {
        let ink = face.isUpdating ? inks.muted : inks.late
        let tries = head == nil ? [] : [false, true].flatMap { stacked in face.notes.map { (stacked: stacked, note: $0) } }
        ViewThatFits(in: .horizontal) {
            ForEach(Array(tries.enumerated()), id: \.offset) { _, t in
                if t.stacked {
                    VStack(alignment: .leading, spacing: 0) {
                        small(head ?? "", inks.muted, 10, bold: true).frame(idealWidth: 0, maxWidth: .infinity, alignment: .leading)
                        small(t.note, ink, 10, bold: true)
                    }
                } else {
                    LabelledNote(from: head, note: t.note, ink: ink, inks: inks, bold: true)
                }
            }
            NoteLine(face: face, inks: inks)
        }
    }
}

struct AccessoryNote: View {
    let face: WidgetFace

    var body: some View {
        ViewThatFits(in: .horizontal) {
            ForEach(Array(face.notedLine.enumerated()), id: \.offset) { _, t in
                Text(verbatim: [t.head, t.note].compactMap { $0 }.joined(separator: " · ")).fixedSize()
            }
            Text(verbatim: face.notes.last ?? "").minimumScaleFactor(0.7)
        }
        .font(.system(size: 13)).lineLimit(1)
    }
}

struct TwoLines: View {
    let text: String
    let ink: Color

    var body: some View {
        Text(verbatim: text).font(.system(size: 10)).foregroundStyle(ink).lineLimit(2).minimumScaleFactor(0.7)
    }
}

func small(_ text: String, _ color: Color, _ size: CGFloat = 12, bold: Bool = false, lines: Int = 1) -> some View {
    Text(verbatim: text).font(.system(size: size, weight: bold ? .medium : .regular)).foregroundStyle(color).lineLimit(lines)
}
