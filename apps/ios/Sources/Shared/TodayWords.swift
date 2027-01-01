import Foundation

struct TodayWords: Codable, Equatable {
    private struct Word: Codable, Equatable {
        let tripId: String
        let asked: CardOrder.Place
        let from: CardOrder.Place
        let arrived: String?
        let line: String?

        var date: Substring { tripId.prefix { $0 != "/" } }
    }

    private var said: [Word] = []
    private var listAsked = CardOrder.Place.start

    mutating func hear(_ a: NextAnswer, asked: CardOrder.Place, landed: CardOrder.Place = CardOrder.next()) {
        guard let card = a.card, let trip = card.tripId else { return }
        guard !said.contains(where: { $0.tripId == trip && $0.asked.thisBoot >= asked }) else { return }
        let word = Word(
            tripId: trip, asked: asked, from: card.arrivedText == nil ? asked : landed, arrived: card.arrivedText,
            line: card.leaveBy == nil ? nil : card.line)
        said.removeAll { $0.tripId == trip || $0.date < word.date }
        if word.from > listAsked.thisBoot { said.append(word) }
    }

    mutating func listed(asked: CardOrder.Place) {
        listAsked = asked
        said.removeAll { $0.from.thisBoot <= asked }
    }

    func on(_ rows: [DayPlan.Item], date: String?) -> [DayPlan.Item] {
        rows.map { row in
            guard let word = said.first(where: { $0.tripId == "\(date ?? "")/\(row.key)" }) else { return row }
            var row = row
            if let arrived = word.arrived {
                (row.line, row.arrived, row.leave, row.onBus) = (arrived, true, nil, nil)
            } else if row.arrived {
                (row.line, row.arrived) = (word.line, false)
            }
            return row
        }
    }
}
