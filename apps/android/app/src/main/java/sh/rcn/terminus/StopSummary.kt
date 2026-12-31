package sh.rcn.terminus

data class StopSummary(val svc: String?, val row: BoardRow?, val servedHere: Boolean, val services: Int) {
    companion object {
        fun of(stop: MapStop, board: Board?, selected: String?, following: Boolean): StopSummary {
            val rows = runningFirst(board?.rows.orEmpty())
            val here = selected != null && selected in stop.services
            val svc = selected?.takeIf { following || here }
            val row = if (svc == null) rows.firstOrNull() else rows.firstOrNull { it.svc == svc }
            val services = rows.map { it.svc }.ifEmpty { stop.services }.toSet().size
            return StopSummary(svc, row, svc == null || here, services)
        }
    }
}
