import Foundation

struct StopSummary: Equatable {
    let svc: String?
    let row: BoardRow?
    let servedHere: Bool
    let services: Int

    static func of(_ stop: MapStop, board: Board?, selected: String?, following: Bool) -> StopSummary {
        let rows = board?.rows ?? []
        let here = selected.map(stop.services.contains) ?? false
        let svc = following || here ? selected : nil
        let row = rows.first { svc == nil ? $0.next : $0.svc == svc }
        let services = Set(rows.isEmpty ? stop.services : rows.map(\.svc)).count
        return StopSummary(svc: svc, row: row, servedHere: svc == nil || here, services: services)
    }
}

extension StopSummary {
    func words(note: String?, now: Date) -> (shown: String, said: String) {
        let time = time(note: note, now: now)
        let to = row.flatMap { $0.ends ? L("Ends here") : BusWords.destination($0) }
        return ([to, time.shown].compactMap { $0 }.joined(separator: " · "), [to, time.said].compactMap { $0 }.joined(separator: ", "))
    }

    private func time(note: String?, now: Date) -> (shown: String, said: String) {
        func both(_ words: String) -> (shown: String, said: String) { (words, words) }
        guard servedHere else { return both(L("Doesn't stop here")) }
        guard let row else { return both(note ?? (svc == nil ? L("Buses here") : L("No times right now"))) }
        if let stopped = Stopped.of(running: row.running, why: row.stopped, resumesAt: row.resumesAt, now: now) {
            return both(stopped.lines.0)
        }
        guard let eta = row.etaText else { return both(row.quality == "unknown" ? L("No live times") : L("No time yet")) }
        return (eta, BusWords.spoken(row.etaS, quality: row.quality) ?? eta)
    }
}
