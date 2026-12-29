func settingsCounted(_ devices: [Device]) -> Int { devices.filter { $0.watch != true && $0.installing != true }.count }

func settingsInOrder(_ devices: [Device]) -> [Device] {
    let phones = devices.filter { $0.watch != true }
    let watches = devices.filter { $0.watch == true }
    let lost = watches.filter { w in !phones.contains { $0.id == w.phone } }
    return phones.flatMap { d in [d] + watches.filter { $0.phone == d.id } } + lost
}

func isIPad(_ d: Device) -> Bool { d.platform == "ios" && d.name?.hasPrefix("iPad") == true }

func settingsPlatformName(_ d: Device) -> String? {
    if d.watch == true { return "Apple Watch" }
    return switch d.platform {
    case "android": "Android"
    case "mac": "Mac"
    case "ios": isIPad(d) ? "iPad" : "iPhone"
    default: nil
    }
}
