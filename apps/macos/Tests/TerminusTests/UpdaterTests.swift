import AppKit
import Sparkle
import Testing

@testable import Terminus

@Test func anOpenWindowHoldsBackAnUpdate() {
    for id in ["map", "map-AppWindow-1", "settings", "setup", "", "SUUpdateAlert"] {
        #expect(Updater.blocksInstall(id: id, shown: true, level: .normal), "\(id)")
        #expect(!Updater.blocksInstall(id: id, shown: false, level: .normal), "\(id)")
    }
    #expect(!Updater.blocksInstall(id: "", shown: true, level: .statusBar))
    #expect(!Updater.blocksInstall(id: "", shown: true, level: .popUpMenu))
    #expect(!Updater.blocksInstall(id: "popover", shown: true, level: .normal))
}

@MainActor @Test func theUpdateSettingsFollowSparkle() async throws {
    let id = "sh.rcn.terminus.tests.\(UUID().uuidString)"
    let app = FileManager.default.temporaryDirectory.appendingPathComponent("\(id).app")
    let contents = app.appendingPathComponent("Contents")
    try FileManager.default.createDirectory(at: contents, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: app) }
    let info: [String: Any] = [
        "CFBundleIdentifier": id, "CFBundleVersion": "1", "CFBundlePackageType": "APPL", "SUEnableAutomaticChecks": false,
        "SUAutomaticallyUpdate": true, "SUDefaultsDomain": app.appendingPathComponent("settings").path,
    ]
    try PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0)
        .write(to: contents.appendingPathComponent("Info.plist"))
    let bundle = try #require(Bundle(url: app))
    let sparkle = SPUUpdater(
        hostBundle: bundle, applicationBundle: bundle, userDriver: SPUStandardUserDriver(hostBundle: bundle, delegate: nil), delegate: nil)
    let updater = Updater()
    updater.follow(sparkle)
    #expect(!updater.checksAutomatically && !updater.installsAutomatically)

    sparkle.automaticallyChecksForUpdates = true
    await until(within: 5) { updater.checksAutomatically && updater.installsAutomatically }
    sparkle.automaticallyDownloadsUpdates = false
    await until(within: 5) { !updater.installsAutomatically }
    #expect(updater.checksAutomatically)
}
