import Foundation

@testable import Terminus

enum TodayOrders {
    static let arrived = "Arrived at UTown"
    static let leaves = "Leave by ~09:36 · R2 from PGP"
    static let key = CardOrders.here
    static let today = "2026-08-27"

    static func list(_ how: String, on date: String = today) throws -> Data {
        var row: [String: Any] = [
            "kind": "class", "key": key, "label": "GEA1000 @ UTown", "title": "GEA1000 @ UTown", "line": leaves, "status": "next",
            "startsAt": "2026-08-27T02:00:00Z", "removable": true, "leave": ["at": "2026-08-27T01:36:00Z", "svc": "R2", "stop": "PGP"],
        ]
        if how == "arrived" { (row["line"], row["arrived"], row["leave"]) = (arrived, true, nil) }
        return try JSONSerialization.data(withJSONObject: ["date": how == "tomorrow" ? "2026-08-28" : date, "items": [row]])
    }

    static func card(_ how: String, on date: String = today) throws -> NextAnswer {
        try JSONDecoder().decode(NextAnswer.self, from: reply(how, on: date))
    }

    static func reply(_ how: String, on date: String) throws -> Data {
        let trips = ["later class": "\(date)/4:720:COM3", "twin": "\(date)/4:720:UTOWN", "yesterday": "2026-08-20/\(key)"]
        let isArrival = ["arrived", "twin", "yesterday"].contains(how)
        var card: [String: Any] = ["kind": isArrival ? "arrived" : "class", "tripId": trips[how] ?? "\(date)/\(key)", "line": leaves]
        card[isArrival ? "arrivedText" : "leaveBy"] = isArrival ? arrived : "Leave by ~09:36"
        let answer: [String: Any] = [
            "label": "R2", "detail": "", "stop": ["code": "PGP", "name": "PGP"], "quality": "live",
            "asOf": date == today ? "2026-08-27T01:00:00Z" : ISO8601DateFormatter().string(from: Date()),
            "arrivals": [], "places": [], "card": card,
        ]
        return try JSONSerialization.data(withJSONObject: answer)
    }

    @MainActor static func wrong(
        list takes: (Data, Int, CardOrder.Place) throws -> Void, card hears: (NextAnswer, CardOrder.Place) -> Void,
        row: () -> DayPlan.Item?,
        begin: () throws -> Void
    ) throws -> [String] {
        var wrong: [String] = []
        for order in try CardOrders.lists() {
            try begin()
            var asked: [String: (number: Int, place: CardOrder.Place)] = [:]
            for line in order {
                let parts = line.components(separatedBy: ": ")
                if parts[0].hasSuffix(" asked") {
                    asked[String(parts[0].dropLast(" asked".count))] = (asked.count + 2, CardOrder.next())
                    continue
                }
                guard let (name, its) = asked.first(where: { parts[0].hasPrefix("\($0.key) ") }) else { continue }
                let how = String(parts[0].dropFirst(name.count + 1))
                if how != "fails" {
                    if name == "today list" { try takes(list(how), its.number, its.place) } else { hears(try card(how), its.place) }
                }
                let isArrived = parts[1] == "arrived"
                let now = row()
                if now?.line != (isArrived ? arrived : leaves) || now?.arrived != isArrived || (isArrived && now?.leave != nil) {
                    wrong.append("\(order.joined(separator: ", ")) | \(line) => \(now?.line ?? "nothing")")
                }
            }
        }
        return wrong
    }
}
