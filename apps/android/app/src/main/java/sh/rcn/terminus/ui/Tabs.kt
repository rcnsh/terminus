package sh.rcn.terminus.ui

enum class Tab {
    Now,
    Buses,
    Map,
    Settings;

    companion object {
        fun ofLink(host: String?): Tab? =
            when (host) {
                "nearby" -> Buses
                "plan",
                "place",
                "to" -> Now
                else -> null
            }
    }
}

internal data class TabTrail(val tab: Tab = Tab.Now, private val before: List<Tab> = emptyList()) {
    val previous: Tab?
        get() = before.lastOrNull() ?: Tab.Now.takeIf { tab != Tab.Now }

    fun to(next: Tab): TabTrail = if (next == tab) this else TabTrail(next, before - next + tab)

    fun back(): TabTrail = previous?.let { TabTrail(it, before.dropLast(1)) } ?: this

    fun saved(): List<String> = (before + tab).map { it.name }

    companion object {
        fun of(saved: List<String>): TabTrail {
            val tabs =
                saved
                    .mapNotNull { name -> if (name == "Nearby") Tab.Buses else Tab.entries.firstOrNull { it.name == name } }
                    .asReversed()
                    .distinct()
                    .asReversed()
            return TabTrail(tabs.lastOrNull() ?: Tab.Now, tabs.dropLast(1))
        }
    }
}
