package sh.rcn.terminus

data class StopSummary(val svc: String?, val row: BoardRow?, val servedHere: Boolean, val services: Int) {
    companion object {
        fun of(stop: MapStop, board: Board?, selected: String?, following: Boolean, isLost: Boolean = false): StopSummary {
            val rows = board?.rows.orEmpty()
            val here = selected != null && selected in stop.services
            val svc = selected?.takeIf { following || here }
            val row = rows.firstOrNull { if (svc == null) it.next else it.svc == svc }?.takeUnless { isLost && it.running }
            val services = rows.map { it.svc }.ifEmpty { stop.services }.toSet().size
            return StopSummary(svc, row, svc == null || here, services)
        }
    }
}
