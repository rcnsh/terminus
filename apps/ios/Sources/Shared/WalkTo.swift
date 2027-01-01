import Foundation

struct WalkTo: Decodable, Sendable {
    let name: String
    let lat: Double
    let lon: Double

    var mapsURL: URL? {
        var u = URLComponents(string: "https://maps.apple.com/")!
        u.queryItems = [
            URLQueryItem(name: "daddr", value: String(format: "%.6f,%.6f", locale: Locale(identifier: "en_US_POSIX"), lat, lon)),
            URLQueryItem(name: "dirflg", value: "w"),
        ]
        return u.url
    }
}

struct OnFoot: Decodable, Sendable {
    struct Stop: Decodable, Sendable {
        let code: String
        let name: String
        let lat: Double
        let lon: Double
    }

    let headline: String?
    let button: String
    let stop: Stop
}

extension NextAnswer {
    func walkIsAhead(at now: Date) -> Bool {
        guard card?.onFoot != nil, !fromEarlierDay(at: now) else { return false }
        return classAt.map { now < $0.addingTimeInterval(OfflineDay.classGrace) } ?? true
    }

    func words(old: Bool) -> (heading: String?, title: String) {
        if old, card?.onFoot != nil, let to = card?.heading { return (nil, to) }
        return (card?.heading, card?.title ?? label)
    }
}
