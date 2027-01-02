import Foundation

struct StopSummary: Equatable {
    let svc: String?
    let row: BoardRow?
    let servedHere: Bool
    let services: Int

    static func of(_ stop: MapStop, board: Board?, selected: String?, following: Bool, lost: Bool = false) -> StopSummary {
        let rows = board?.rows ?? []
        let here = selected.map(stop.services.contains) ?? false
        let svc = following || here ? selected : nil
        let row = rows.first { svc == nil ? $0.next : $0.svc == svc }.flatMap { lost && $0.running ? nil : $0 }
        let services = Set(rows.isEmpty ? stop.services : rows.map(\.svc)).count
        return StopSummary(svc: svc, row: row, servedHere: svc == nil || here, services: services)
    }
}

extension StopSummary {
    func words(note: String?, now: Date) -> (shown: String, said: String) {
        let time = time(note: note, now: now)
        let to = row.flatMap(BusWords.destination)
        return ([to, time.shown].compactMap { $0 }.joined(separator: " · "), [to, time.said].compactMap { $0 }.joined(separator: ", "))
    }

    private func time(note: String?, now: Date) -> (shown: String, said: String) {
        func both(_ words: String) -> (shown: String, said: String) { (words, words) }
        guard servedHere else { return both(L("Doesn't stop here")) }
        guard let row else { return both(note ?? (svc == nil ? L("Buses here") : L("No times right now"))) }
        if row.quality != "unknown",
            let stopped = Stopped.of(running: row.running, why: row.stopped, resumesAt: row.resumesAt, now: now)
        {
            return both(stopped.lines.0)
        }
        guard let eta = row.etaText else { return both(NearbyCells.noTime(row)) }
        return (eta, BusWords.spoken(row.etaS, quality: row.quality) ?? eta)
    }
}
