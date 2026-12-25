import AppKit

extension Servers {
    @MainActor static func choose(_ base: String, failed: @escaping @MainActor () -> Void = {}) {
        guard choices.contains(base), base != Api.base else { return }
        keep(base)
        let app = Bundle.main.bundleURL
        guard app.pathExtension == "app" else {
            NSApp.terminate(nil)
            return
        }
        let config = NSWorkspace.OpenConfiguration()
        config.createsNewApplicationInstance = true
        let running = Api.base
        NSWorkspace.shared.openApplication(at: app, configuration: config) { launched, error in
            let started = launched != nil && error == nil
            DispatchQueue.main.async {
                if started {
                    NSApp.terminate(nil)
                    return
                }
                keep(running)
                failed()
            }
        }
    }
}
