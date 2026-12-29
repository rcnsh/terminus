@preconcurrency import AVFoundation
import SwiftUI

struct PairView: View {
    let model: WelcomeModel
    @State private var code = ""
    @State private var scanning = false
    @State private var scanned = false
    @FocusState private var focused: Bool
    @Environment(\.accessibilityReduceMotion) private var still

    private static let error = "error"

    var body: some View {
        ScrollViewReader { reader in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    Text((onIPad ? L("Pair this iPad") : L("Pair this phone")))
                        .font(.largeTitle.bold())
                        .accessibilityAddTraits(.isHeader)
                    Text(L("Type the code from a device that already has your timetable."))
                        .font(.body)
                        .foregroundStyle(Color.muted)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, 6)
                    tiles.padding(.top, 28).animation(nil, value: model.pairError)
                    if let e = model.pairError {
                        Text(e)
                            .font(.subheadline)
                            .foregroundStyle(Color.bad)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.top, 12)
                            .accessibilityIdentifier("pair.error")
                            .id(Self.error)
                            .transition(Drift(y: -4).animation(still ? Motion.calm : Motion.out(200)))
                    }
                    HStack(alignment: .top, spacing: 10) {
                        WhereCard(icon: "iphone", title: L("On a phone"), how: L("Settings, Devices, then Add a device"))
                        if let url = URL(string: Api.linkBase + "/account") {
                            Link(destination: url) {
                                WhereCard(
                                    icon: "safari", title: L("On the web"), how: L("%@/account, then Add a device", Api.siteHost),
                                    opens: true)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.top, 24)
                    if Scanner.hasCamera {
                        Button {
                            focused = false
                            scanning = true
                        } label: {
                            Label(L("Scan the QR code"), systemImage: "qrcode.viewfinder")
                        }
                        .buttonStyle(.secondary)
                        .padding(.top, 14)
                        .accessibilityIdentifier("pair.scan")
                    }
                }
                .column(gutter: 20)
                .padding(.bottom, 16)
                .animation(still ? nil : Motion.out(200), value: model.pairError)
            }
            .announced(model.pairError)
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: model.pairError) { _, error in
                guard error != nil else { return }
                withAnimation(still ? nil : Motion.out(200)) { reader.scrollTo(Self.error, anchor: .bottom) }
            }
        }
        .safeAreaInset(edge: .bottom) {
            Button(model.joining ? L("Pairing…") : L("Pair")) { model.check(code) }
                .buttonStyle(.primary)
                .disabled(code.count < PairCode.length || model.pairing)
                .column(gutter: 20)
                .padding(.vertical, 10)
                .background(Color.page)
                .accessibilityIdentifier("pair.pair")
        }
        .background(Color.page.ignoresSafeArea())
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            model.openPairing()
            focused = true
        }
        .onDisappear { model.leavePairing() }
        .sheet(
            isPresented: $scanning,
            onDismiss: {
                guard scanned else { return }
                scanned = false
                model.check(code)
            }
        ) {
            ScanSheet { found in
                (code, scanned) = (found, true)
                scanning = false
            }
        }
    }

    private var tiles: some View {
        ZStack {
            TextField(
                "",
                text: Binding(
                    get: { code },
                    set: { new in
                        let clean = PairCode.edit(old: code, new: new)
                        let full = clean.count == PairCode.length && code.count < PairCode.length
                        code = clean
                        if model.pairError != nil { model.pairError = nil }
                        if full { model.check(clean) }
                    })
            )
            .keyboardType(.asciiCapable)
            .textInputAutocapitalization(.characters)
            .autocorrectionDisabled()
            .submitLabel(.go)
            .onSubmit { model.check(code) }
            .focused($focused)
            .foregroundStyle(.clear)
            .tint(.clear)
            .accessibilityLabel(L("Pairing code"))
            .accessibilityValue(code.map(String.init).joined(separator: " "))
            .accessibilityIdentifier("pair.code")
            HStack(spacing: 7) {
                let chars = Array(code)
                ForEach(0..<PairCode.length, id: \.self) { i in
                    Flap(char: i < chars.count ? chars[i] : nil, current: focused && i == chars.count)
                        .frame(maxWidth: 56)
                }
            }
            .frame(maxWidth: .infinity)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
        .contentShape(Rectangle())
        .onTapGesture { focused = true }
    }
}

private struct Flap: View {
    let char: Character?
    let current: Bool

    private static let top = Color(rgb: 0x24211E)
    private static let bottom = Color(rgb: 0x1C1A17)
    private static let seam = Color(rgb: 0x0A0908)
    private static let empty = Color(rgb: 0x151311)

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 9, style: .continuous)
        ZStack {
            if let char {
                shape.fill(
                    LinearGradient(
                        stops: [
                            .init(color: Self.top, location: 0), .init(color: Self.top, location: 0.49),
                            .init(color: Self.seam, location: 0.49), .init(color: Self.seam, location: 0.51),
                            .init(color: Self.bottom, location: 0.51), .init(color: Self.bottom, location: 1),
                        ], startPoint: .top, endPoint: .bottom))
                Text(String(char))
                    .font(.system(size: 32, weight: .heavy, design: .monospaced))
                    .foregroundStyle(Color(rgb: 0xF2EFEB))
                    .minimumScaleFactor(0.5)
            } else {
                shape.fill(Self.empty)
                if current {
                    Capsule().fill(Color.brand).frame(width: 18, height: 3)
                        .frame(maxHeight: .infinity, alignment: .bottom)
                        .padding(.bottom, 14)
                }
            }
        }
        .aspectRatio(0.72, contentMode: .fit)
        .overlay(shape.strokeBorder(current ? Color.brand : Color(rgb: 0x34302B), lineWidth: current ? 2 : 1))
    }
}

private struct WhereCard: View {
    let icon: String
    let title: String
    let how: String
    var opens = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Image(systemName: icon).font(.title3).foregroundStyle(Color.brand)
                Spacer()
                if opens { Image(systemName: "arrow.up.right").font(.footnote.weight(.semibold)).foregroundStyle(Color.faint) }
            }
            Text(title).font(.subheadline.weight(.bold)).foregroundStyle(Color.ink).padding(.top, 8)
            Text(how).font(.footnote).foregroundStyle(Color.muted).padding(.top, 2)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxHeight: .infinity, alignment: .top)
        .cardStyle(padding: 14)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(opens ? .isLink : [])
    }
}

private struct ScanSheet: View {
    let found: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var access = Scanner.access
    @State private var notOurs = false

    var body: some View {
        NavigationStack {
            ZStack {
                Color.black.ignoresSafeArea()
                switch access {
                case .allowed:
                    Scanner { text in
                        if let code = PairCode.scanned(text) {
                            found(code)
                        } else {
                            notOurs = true
                        }
                    }
                    .ignoresSafeArea()
                    RoundedRectangle(cornerRadius: 24, style: .continuous)
                        .strokeBorder(.white.opacity(0.9), lineWidth: 3)
                        .frame(width: 240, height: 240)
                        .accessibilityHidden(true)
                    VStack {
                        Spacer()
                        Text(notOurs ? L("That isn't a terminus pairing code.") : L("Point the camera at the QR code on the other device."))
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(.white)
                            .multilineTextAlignment(.center)
                            .padding(.horizontal, 16)
                            .padding(.vertical, 10)
                            .background(.black.opacity(0.55), in: Capsule())
                            .padding(.bottom, 40)
                            .announced(notOurs ? L("That isn't a terminus pairing code.") : nil)
                    }
                case .undecided:
                    ProgressView().tint(.white)
                case .refused:
                    VStack(spacing: 14) {
                        Image(systemName: "camera.fill").font(.largeTitle).foregroundStyle(.white.opacity(0.7))
                        Text(L("terminus can't use the camera. Allow it in Settings, or type the code instead."))
                            .foregroundStyle(.white)
                            .multilineTextAlignment(.center)
                        if let url = URL(string: UIApplication.openSettingsURLString) {
                            Link(L("Open Settings"), destination: url).font(.body.weight(.semibold)).foregroundStyle(Color(rgb: 0xFB923C))
                        }
                    }
                    .padding(32)
                }
            }
            .navigationTitle(L("Scan the QR code"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbarColorScheme(.dark, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbarBackground(Color.black, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L("Cancel")) { dismiss() } }
            }
        }
        .task {
            if access == .undecided {
                access = await AVCaptureDevice.requestAccess(for: .video) ? .allowed : .refused
            }
        }
    }
}

private struct Scanner: UIViewRepresentable {
    let read: (String) -> Void

    enum Access { case allowed, undecided, refused }

    static var hasCamera: Bool { AVCaptureDevice.default(for: .video) != nil }

    static var access: Access {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: .allowed
        case .notDetermined: .undecided
        default: .refused
        }
    }

    final class Preview: UIView {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var preview: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
    }

    final class Coordinator: NSObject, AVCaptureMetadataOutputObjectsDelegate, @unchecked Sendable {
        let session = AVCaptureSession()
        var read: (String) -> Void
        private var last: String?

        init(read: @escaping (String) -> Void) { self.read = read }

        func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection)
        {
            guard let text = (objects.first as? AVMetadataMachineReadableCodeObject)?.stringValue, text != last else { return }
            last = text
            MainActor.assumeIsolated {
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                read(text)
            }
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(read: read) }

    func makeUIView(context: Context) -> Preview {
        let view = Preview()
        view.preview.videoGravity = .resizeAspectFill
        let c = context.coordinator
        view.preview.session = c.session
        guard let device = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: device),
            c.session.canAddInput(input)
        else { return view }
        c.session.addInput(input)
        let output = AVCaptureMetadataOutput()
        guard c.session.canAddOutput(output) else { return view }
        c.session.addOutput(output)
        output.setMetadataObjectsDelegate(c, queue: .main)
        output.metadataObjectTypes = [.qr]
        DispatchQueue.global(qos: .userInitiated).async { c.session.startRunning() }
        return view
    }

    func updateUIView(_ view: Preview, context: Context) {
        context.coordinator.read = read
    }

    static func dismantleUIView(_ view: Preview, coordinator: Coordinator) {
        DispatchQueue.global(qos: .userInitiated).async { coordinator.session.stopRunning() }
    }
}
