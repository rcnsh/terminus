package sh.rcn.terminus.ui

import java.io.File
import java.time.Instant
import org.json.JSONArray
import org.json.JSONObject
import sh.rcn.terminus.DayItem
import sh.rcn.terminus.DayPlan
import sh.rcn.terminus.FakePrefs
import sh.rcn.terminus.KeptDay
import sh.rcn.terminus.Store
import sh.rcn.terminus.failed
import sh.rcn.terminus.isNewest
import sh.rcn.terminus.keepDay
import sh.rcn.terminus.keptDay
import sh.rcn.terminus.keptList
import sh.rcn.terminus.nextDay
import sh.rcn.terminus.numberNextDay
import sh.rcn.terminus.press
import sh.rcn.terminus.taken

internal class Phone(list: DayPlan = whole) {
    val prefs = FakePrefs().apply { keepDay(json(list), numberNextDay(), 1_000, "en") }
    var state = UiState(day = prefs.keptDay())
        private set

    var said = false
        private set

    val shown
        get() = state.day?.let { keys(it.items) }

    val kept
        get() = prefs.keptDay()?.let { keys(it.items) }

    val listed
        get() = keys(DayPlan.parse(JSONObject(prefs.values["day"] as String)).items)

    val nextList
        get() = prefs.nextDay

    fun ask() = prefs.numberNextDay()

    fun widgetLands(list: DayPlan, number: Int): KeptDay = prefs.keepDay(json(list), number, 1_000L * number, "en")

    fun lands(list: DayPlan, number: Int) {
        val kept = widgetLands(list, number)
        state = state.listed(kept)
    }

    fun remove(item: DayItem) = state.toRemove(item) { prefs.press(it, item.key, off = true) }!!.also { state = state.removing(it) }

    fun undo(note: TodayNote = state.removed.maxBy { n -> state.presses.lastOrNull { it.item.key == n.item.key }?.place ?: 0 }): Press {
        return state
            .toUndo(note) { prefs.press(it, note.item.key, off = false, countsAtOnce = true) }!!
            .also {
                state = state.undoing(it)
                show()
            }
    }

    fun taken(press: Press): Int {
        state = state.taken(press)
        prefs.taken(press.place)
        if (!press.off) show()
        return ask()
    }

    fun fails(press: Press): Int {
        val newest = prefs.isNewest(press.place)
        prefs.failed(press.place)
        state = state.failed(press)
        show()
        return ask().also { said = newest }
    }

    fun onTheCard(key: String, off: Boolean) = prefs.press(whole.date, key, off)

    fun takenOnTheCard(place: Int) {
        prefs.taken(place)
        show()
    }

    fun everyTripSkipped() = takenOnTheCard(onTheCard(Store.EVERY_TRIP, off = true))

    fun backOnCampus() = takenOnTheCard(onTheCard(Store.EVERY_TRIP, off = false))

    fun skippedOnTheCard(key: String) = takenOnTheCard(onTheCard(key, off = true))

    fun undoneOnTheCard(key: String) = takenOnTheCard(onTheCard(key, off = false))

    private fun show() {
        prefs.keptList()?.let { state = state.listed(it) }
    }

    fun reopened() {
        state = UiState(day = prefs.keptDay())
    }

    fun noList() {
        state = UiState()
        prefs.values.remove("day")
    }

    fun leaveAccount() {
        state = state.withoutAccount()
        prefs.values.clear()
    }

    companion object {
        private val raw = JSONObject(File("../../../fixtures/kept-3.12/day.json").readText())
        val whole = DayPlan.parse(raw)

        fun keys(items: List<DayItem>) = items.map { it.key }

        private fun json(list: DayPlan): JSONObject {
            val rows = raw.getJSONArray("items").let { a -> (0 until a.length()).map(a::getJSONObject) }
            val listed =
                list.items.map { item ->
                    JSONObject(rows.first { it.getString("key") == item.key }.toString())
                        .put("label", item.label)
                        .put("status", item.status)
                }
            return JSONObject(raw.toString())
                .put("items", JSONArray(listed))
                .put("date", list.date)
                .put(
                    "removed",
                    JSONArray(
                        list.removed.map { gone ->
                            JSONObject(rows.first { it.getString("key") == gone.item.key }.toString())
                                .put("until", Instant.ofEpochMilli(minOf(gone.untilMs, 4_000_000_000_000)).toString())
                        }
                    ),
                )
        }
    }
}

internal fun <T> orders(of: List<T>): List<List<T>> =
    if (of.size < 2) listOf(of) else of.flatMap { first -> orders(of - first).map { listOf(first) + it } }
