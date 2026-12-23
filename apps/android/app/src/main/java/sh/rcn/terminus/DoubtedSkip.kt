package sh.rcn.terminus

internal class DoubtedSkip {
    private var key: String? = null

    fun failed(key: String) {
        this.key = key
    }

    fun clear() {
        key = null
    }

    fun taken(day: DayPlan): Boolean {
        val asked = key ?: return false
        clear()
        return day.items.none { it.key == asked }
    }
}
