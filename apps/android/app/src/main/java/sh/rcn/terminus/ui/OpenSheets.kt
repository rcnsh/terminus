package sh.rcn.terminus.ui

import sh.rcn.terminus.LiveBus

internal fun MapUi.openBus(): LiveBus? = (sheet as? MapSheet.Bus)?.let { s -> buses.firstOrNull { it.id == s.id } }

internal fun MapUi.showsSheet(): Boolean =
    when (val s = sheet) {
        is MapSheet.Stop -> campus?.stop(s.code) != null
        is MapSheet.Bus -> openBus() != null
        null -> false
    }

internal class OpenSheets {
    var open = false
        private set

    var opened = 0
        private set

    var drawn: MapUi? = null
        private set

    fun follow(ui: MapUi): Boolean {
        val shows = ui.showsSheet()
        if (shows && !open) opened++
        if (shows) drawn = ui
        open = shows
        return shows
    }
}
