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

        var mapsURL: URL? {
            var u = URLComponents(string: "https://maps.apple.com/")!
            u.queryItems = [
                URLQueryItem(name: "ll", value: String(format: "%.6f,%.6f", locale: Locale(identifier: "en_US_POSIX"), lat, lon)),
                URLQueryItem(name: "q", value: name),
            ]
            return u.url
        }
    }

    let headline: String?
    let button: String
    let stop: Stop
}
