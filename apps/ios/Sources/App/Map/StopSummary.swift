struct StopSummary: Equatable {
    let svc: String?
    let row: BoardRow?
    let servedHere: Bool
    let services: Int

    static func of(_ stop: MapStop, board: Board?, selected: String?, following: Bool) -> StopSummary {
        let rows = BusWords.runningFirst(board?.rows ?? [])
        let here = selected.map(stop.services.contains) ?? false
        let svc = following || here ? selected : nil
        let row = svc == nil ? rows.first : rows.first { $0.svc == svc }
        let services = Set(rows.isEmpty ? stop.services : rows.map(\.svc)).count
        return StopSummary(svc: svc, row: row, servedHere: svc == nil || here, services: services)
    }
}
