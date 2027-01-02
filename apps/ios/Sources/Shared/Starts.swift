import SwiftUI

struct Starts: Decodable, Hashable, Sendable {
    struct Day: Decodable, Hashable, Sendable {
        let label: String
        let until: Date?

        private enum CodingKeys: String, CodingKey { case label, until }

        init(label: String, until: Date?) {
            self.label = label
            self.until = until
        }

        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            label = try c.decode(String.self, forKey: .label)
            until = try c.decodeIfPresent(String.self, forKey: .until).flatMap(parseISODate)
        }
    }

    struct Words: Decodable, Hashable, Sendable {
        let from: Date
        let title: String
        let days: [Day]

        private enum CodingKeys: String, CodingKey { case from, title, days }

        init(from: Date, title: String, days: [Day]) {
            self.from = from
            self.title = title
            self.days = days
        }

        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            guard let from = parseISODate(try c.decode(String.self, forKey: .from)) else {
                throw DecodingError.dataCorruptedError(forKey: .from, in: c, debugDescription: "no time")
            }
            self.from = from
            title = try c.decode(String.self, forKey: .title)
            days = try c.decode([Day].self, forKey: .days)
        }

        func day(of row: some StoppableRow) -> Day? {
            days.first { day in
                guard let until = day.until else { return true }
                return row.resumes.map { $0 < until } ?? false
            }
        }
    }

    let heading: String
    let words: [Words]
    var note: String? = nil

    func at(_ now: Date) -> Words? { words.last { $0.from <= now } ?? words.first }
}

struct OffHours: Decodable, Hashable, Sendable {
    let from: String
    let until: String?

    var starts: Date? { until.flatMap(parseISODate) }

    func began(by now: Date) -> Bool { parseISODate(from).map { $0 <= now } ?? false }
}

protocol StoppableRow {
    var running: Bool { get set }
    var quality: String { get set }
    var resumesAt: String? { get }
    var offHours: [OffHours] { get }

    mutating func close(until: String?)
    mutating func run(until: String?)
}

extension StoppableRow {
    var resumes: Date? { resumesAt.flatMap(parseISODate) }

    mutating func run(until: String?) {}

    func byHours(_ now: Date) -> Self {
        guard let i = offHours.lastIndex(where: { $0.began(by: now) }), i > 0 || running else { return self }
        var row = self
        if let starts = offHours[i].starts, starts <= now {
            row.run(until: i + 1 < offHours.count ? offHours[i + 1].from : nil)
        } else {
            row.close(until: offHours[i].until)
        }
        return row
    }
}

extension Array where Element: StoppableRow {
    func split(at now: Date) -> (running: [Element], stopped: [Element]) {
        var running: [Element] = []
        var stopped: [(at: Date, row: Element)] = []
        for row in lazy.map({ $0.byHours(now) }) {
            if row.running {
                running.append(row)
            } else if let at = row.resumes, at <= now {
                var due = row
                due.running = true
                due.quality = "scheduled"
                running.append(due)
            } else {
                stopped.append((row.resumes ?? .distantFuture, row))
            }
        }
        let sorted = stopped.enumerated().sorted { ($0.element.at, $0.offset) < ($1.element.at, $1.offset) }
        return (running, sorted.map(\.element.row))
    }
}

struct Turning<Content: View>: View {
    let starts: [Starts?]
    var fixed: Date?
    @ViewBuilder let content: (Date) -> Content

    var body: some View {
        let turns = Set(starts.flatMap { $0?.words.map(\.from) ?? [] }).sorted().map { $0.addingTimeInterval(0.5 - ServerClock.skew) }
        TimelineView(.explicit(turns)) { _ in content(fixed ?? ServerClock.now) }
    }
}
