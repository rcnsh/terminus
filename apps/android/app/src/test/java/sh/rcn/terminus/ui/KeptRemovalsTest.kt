package sh.rcn.terminus.ui

import kotlin.random.Random
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.DayPlan
import sh.rcn.terminus.Store
import sh.rcn.terminus.failed

class KeptRemovalsTest {
    private val day = Phone.whole
    private val rows = day.items
    private val cs2030 = rows[2]
    private val without = day.copy(items = rows - cs2030)

    private fun keys(list: DayPlan) = Phone.keys(list.items)

    @Test
    fun theAppShowsAndDatesTheNewerListWhenItsOwnIsOlder() {
        val phone = Phone()
        val app = phone.ask()
        val widget = phone.ask()
        phone.widgetLands(without, widget)
        val back = phone.widgetLands(day, app)
        assertEquals(widget to 1_000L * widget, back.number to back.fetchedAtMs)
        phone.lands(day, app)
        assertEquals(keys(without), phone.shown)
    }

    @Test
    fun aRemovalAfterReopeningLeavesTheFirstOut() {
        val phone = Phone()
        phone.taken(phone.remove(cs2030))
        phone.reopened()
        assertEquals(keys(without), phone.shown)
        phone.taken(phone.remove(rows[0]))
        assertEquals(keys(without) - rows[0].key, phone.kept)
        phone.undo()
        assertEquals("undone alone", keys(without), phone.kept)
    }

    @Test
    fun aListThatCannotBeReadIsReplacedByWhateverComes() {
        val phone = Phone()
        val early = phone.ask()
        phone.widgetLands(day, phone.ask())
        phone.prefs.values["day"] = "{"
        phone.widgetLands(without, early)
        assertEquals(keys(without), phone.kept)
    }

    @Test
    fun aListFromBeforeSkippingEveryTripBringsNoneBack() {
        for (byWidget in listOf(true, false)) for (listed in listOf(true, false)) for (reopens in listOf(true, false)) {
            val said = "widget's list $byWidget, a list on screen $listed, reopened $reopens"
            val phone = Phone()
            if (!listed) phone.noList()
            val early = phone.ask()
            phone.everyTripSkipped()
            if (listed) assertEquals(said, listOf(emptyList<String>(), emptyList()), listOf(phone.shown, phone.kept))
            if (reopens) phone.reopened()
            if (byWidget) phone.widgetLands(day, early) else phone.lands(day, early)
            assertEquals(said, emptyList<String>(), phone.kept)
            if (!byWidget || listed) assertEquals(said, emptyList<String>(), phone.shown)
            val after = day.copy(items = listOf(rows[3].copy(status = "later")))
            phone.lands(after, phone.ask())
            assertEquals("$said: the next list is the server's", keys(after), phone.kept)
        }
    }

    @Test
    fun skippingEveryTripLeavesWhatIsOver() {
        val morning = day.copy(items = rows.mapIndexed { i, row -> if (i == 0) row.copy(status = "done") else row })
        val phone = Phone(morning)
        val early = phone.ask()
        phone.everyTripSkipped()
        assertEquals(listOf(rows[0].key), phone.shown)
        phone.widgetLands(morning, early)
        assertEquals(listOf(rows[0].key), phone.kept)
        phone.widgetLands(day.copy(date = "2026-08-28"), early)
        assertEquals("tomorrow is another day", keys(day), phone.kept)
    }

    private fun both(phone: Phone) = listOf(phone.shown, phone.kept)

    private fun twice(vararg rows: String) = listOf(rows.toList(), rows.toList())

    @Test
    fun anEarlierUndoFailingLeavesALaterOneStanding() {
        val phone = Phone()
        phone.taken(phone.remove(cs2030))
        phone.everyTripSkipped()
        val first = phone.undo()
        phone.remove(cs2030)
        phone.undo()
        phone.fails(first)
        assertEquals(twice(cs2030.key), both(phone))
    }

    @Test
    fun anUndoFromBeforeEveryTripWasSkippedDoesNotStandForALaterOne() {
        val phone = Phone()
        phone.remove(cs2030)
        val first = phone.undo()
        val skip = phone.onTheCard(Store.EVERY_TRIP, off = true)
        val again = phone.remove(cs2030)
        val second = phone.undo()
        phone.taken(first)
        phone.takenOnTheCard(skip)
        phone.fails(second)
        phone.fails(again)
        assertEquals(twice(), both(phone))
    }

    @Test
    fun backOnCampusLeavesAClassRemovedOnItsOwnOut() {
        for (first in listOf("removed", "every trip")) {
            val phone = Phone()
            val gone = phone.remove(cs2030)
            if (first == "removed") phone.taken(gone)
            phone.everyTripSkipped()
            if (first == "every trip") phone.taken(gone)
            phone.backOnCampus()
            assertEquals("$first first", listOf(keys(without), keys(without)), both(phone))
            phone.taken(phone.undo())
            assertEquals("$first first, then undone", listOf(keys(day), keys(day)), both(phone))
        }
    }

    @Test
    fun anUndoThatFailsLeavesTheClassOut() {
        for (reply in listOf("before the undo", "after it", "after its failure")) for (lands in
            listOf("pending", "failed")) for (byWidget in listOf(true, false)) {
            val said = "removal taken $reply, list lands with the undo $lands, widget's $byWidget"
            val phone = Phone()
            val early = phone.ask()
            fun land() {
                if (byWidget) phone.widgetLands(day, early) else phone.lands(day, early)
            }
            val gone = phone.remove(cs2030)
            if (reply == "before the undo") phone.taken(gone)
            val undo = phone.undo()
            if (reply == "after it") phone.taken(gone)
            if (lands == "pending") land()
            phone.fails(undo)
            assertEquals(said, keys(without), phone.shown)
            if (reply == "after its failure") phone.taken(gone)
            if (lands == "failed") land()
            assertEquals(said, listOf(keys(without), keys(without)), listOf(phone.shown, phone.kept))
            phone.reopened()
            assertEquals("$said, reopened", keys(without), phone.shown)
            phone.lands(day, phone.ask())
            assertEquals("$said, the undo had landed after all", keys(day), phone.shown)
        }
    }

    @Test
    fun anUndoWhoseReplyWasLostDoesNotHideTheClassInANewerList() {
        val phone = Phone()
        val next = phone.taken(phone.remove(cs2030))
        val undo = phone.undo()
        phone.widgetLands(day, next)
        phone.fails(undo)
        assertEquals(keys(day), phone.kept)
    }

    @Test
    fun aSecondRemovalFailingAfterAFailedUndoLeavesTheClassOut() {
        val phone = Phone()
        val before = phone.ask()
        phone.taken(phone.remove(cs2030))
        val second = phone.undo()
        phone.lands(day, before)
        val third = phone.remove(cs2030)
        phone.fails(second)
        phone.fails(third)
        assertEquals("the server still has the first", listOf(keys(without), keys(without)), listOf(phone.shown, phone.kept))
    }

    @Test
    fun theCardsOwnButtonsCountTheSame() {
        val phone = Phone()
        phone.noList()
        val early = phone.ask()
        phone.skippedOnTheCard(cs2030.key)
        phone.lands(day, early)
        assertEquals("Not going, before any list came", listOf(keys(without), keys(without)), listOf(phone.shown, phone.kept))
        phone.undoneOnTheCard(cs2030.key)
        assertEquals("and undone there", keys(day), phone.kept)
    }

    private class Asked(val number: Int, val byWidget: Boolean, var answer: DayPlan?)

    private enum class Fate {
        Taken,
        ReplyLost,
        NeverSent,
    }

    private class Sent(val kind: String, val press: Press?, val fate: Fate, val place: Int, var atServer: Boolean = false) {
        val key
            get() = press!!.item.key
    }

    private class Word(val sent: Sent, var knownFrom: Int? = null) {
        val key
            get() = sent.key
    }

    @Test
    fun anyOrderOfPressesListsAndRestarts() {
        val seen = mutableMapOf<String, String>()
        var exact = 0
        for (seed in 0 until 4_000) {
            val r = Random(seed)
            val phone = Phone()
            val skipped = mutableSetOf<String>()
            val awayed = mutableSetOf<String>()
            val words = mutableListOf<Word>()
            var everyTrip: Int? = null
            val lists = mutableListOf<Asked>()
            val sends = mutableListOf<Sent>()
            val log = mutableListOf<String>()
            var newest = 1
            var drawn = 1
            var everyPlace = 0
            fun server() = day.copy(items = rows.filter { it.key !in skipped && it.key !in awayed })
            fun serverHears(upTo: Sent) {
                for (s in sends.takeWhile { it !== upTo } + upTo) if (!s.atServer && s.fate != Fate.NeverSent) {
                    s.atServer = true
                    when (s.kind) {
                        "remove" -> skipped += s.key
                        "undo" -> {
                            skipped -= s.key
                            awayed -= s.key
                        }
                        "away" -> awayed += rows.map { it.key } - skipped
                        else -> awayed.clear()
                    }
                }
            }
            fun ask(byWidget: Boolean) = Asked(phone.ask(), byWidget, server().takeIf { r.nextBoolean() }).also { lists += it }
            fun land(a: Asked) {
                lists -= a
                val list = a.answer ?: server()
                if (a.byWidget) phone.widgetLands(list, a.number) else phone.lands(list, a.number)
                newest = maxOf(newest, a.number)
                if (!a.byWidget) drawn = newest
                val number = phone.prefs.values["day-number"]
                if (number != newest) seen.getOrPut("list $number kept, not $newest") { "seed $seed: $log" }
            }
            fun lastWord(key: String) = words.lastOrNull { it.sent.key == key }
            fun outOnDisk(key: String): Boolean {
                val its = words.filter { it.sent.key == key }
                val taken = its.lastOrNull { it.knownFrom != null } ?: return false
                val undone = its.drop(its.indexOf(taken) + 1).any { it.sent.kind == "undo" }
                return taken.sent.kind == "remove" && !undone && newest < taken.knownFrom!!
            }
            fun outOnScreen(key: String): Boolean {
                val last = lastWord(key) ?: return false
                return last.sent.kind == "remove" && last.knownFrom.let { it == null || newest < it }
            }
            fun undoneOnItsOwn(key: String) = words.any { it.sent.kind == "undo" && it.key == key && it.sent.press!!.place > everyPlace }
            fun outWithEvery(key: String) = everyTrip?.let { newest < it } == true && !undoneOnItsOwn(key)
            fun reply(s: Sent) {
                serverHears(s)
                sends -= s
                val ok = s.fate == Fate.Taken
                log += "${s.kind} ${s.press?.item?.key.orEmpty()} ${if (ok) "taken" else "failed"}"
                val from = phone.prefs.values["day-asks"] as Int + 1
                when (s.kind) {
                    "away",
                    "back" ->
                        if (ok) {
                            phone.takenOnTheCard(s.place)
                            everyTrip = from.takeIf { s.kind == "away" }
                            everyPlace = s.place
                        } else phone.prefs.failed(s.place)
                    else -> {
                        val word = words.firstOrNull { it.sent === s }
                        if (ok && word != null) {
                            word.knownFrom = from
                            words.removeAll { it.sent.key == s.key && it !== word && words.indexOf(it) < words.indexOf(word) }
                        } else if (word != null) words -= word
                        if (ok) phone.taken(s.press!!) else phone.fails(s.press!!)
                    }
                }
                if (!ok && s.press != null || ok && s.press == null) drawn = newest
            }
            repeat(18) {
                val fate = if (r.nextInt(3) > 0) Fate.Taken else if (r.nextBoolean()) Fate.ReplyLost else Fate.NeverSent
                when (r.nextInt(11)) {
                    0,
                    1 ->
                        phone.state.day!!.items.randomOrNull(r)?.let { item ->
                            sends += phone.remove(item).let { gone -> Sent("remove", gone, fate, gone.place) }.also { words += Word(it) }
                            log += "remove ${item.key}"
                        }
                    2 ->
                        phone.state.removed
                            ?.takeIf { !it.failed }
                            ?.let {
                                sends += phone.undo().let { undo -> Sent("undo", undo, fate, undo.place) }.also { s -> words += Word(s) }
                                log += "undo ${it.item.key}"
                                drawn = newest
                            }
                    3 ->
                        if (sends.none { it.press == null }) {
                            val away = r.nextBoolean()
                            val place = phone.onTheCard(Store.EVERY_TRIP, off = away)
                            sends += Sent(if (away) "away" else "back", null, fate, place).also { log += it.kind }
                        }
                    4,
                    5,
                    6 -> sends.randomOrNull(r)?.let(::reply)
                    7 -> log += "asks ${ask(byWidget = r.nextBoolean()).number}"
                    8,
                    9 ->
                        lists.randomOrNull(r)?.let {
                            land(it)
                            log += "${if (it.byWidget) "widget's" else "app's"} ${it.number} lands"
                        }
                    else -> {
                        log += "reopened"
                        phone.reopened()
                        words.removeAll { it.sent.kind == "remove" && it.knownFrom == null }
                        drawn = newest
                        lists.removeAll { !it.byWidget || r.nextBoolean() }
                        sends.toList().forEach { if (r.nextBoolean()) serverHears(it) }
                        sends.clear()
                    }
                }
                val listed = Phone.keys(DayPlan.parse(JSONObject(phone.prefs.values["day"] as String)).items)
                val disk = listed.filterNot { outWithEvery(it) || outOnDisk(it) }
                val screen = disk.filterNot(::outOnScreen)
                val after = log.lastOrNull()?.replace(Regex("[0-9]+.*? "), "")
                if (phone.kept != disk) seen.getOrPut("kept list has ${phone.kept}, not $disk, after $after") { "seed $seed: $log" }
                if (drawn == newest) {
                    exact++
                    if (phone.shown != screen) seen.getOrPut("screen has ${phone.shown}, not $screen, after $after") { "seed $seed: $log" }
                } else if (phone.shown!!.any(::outOnScreen)) seen.getOrPut("screen has one out after $after") { "seed $seed: $log" }
            }
            sends.lastOrNull()?.let(::serverHears)
            land(Asked(phone.ask(), byWidget = true, answer = null))
            if (phone.kept != keys(server())) seen.getOrPut("the last list is not the server's") { "seed $seed: $log" }
        }
        assertEquals(seen.entries.take(8).joinToString("\n") { "${it.key}\n   ${it.value}" }, 0, seen.size)
        assertTrue("$exact screens compared", exact > 50_000)
    }

    @Test
    fun pressesNeverAnsweredGoWithTheirDay() {
        val phone = Phone()
        phone.remove(cs2030)
        phone.undo()
        phone.lands(day, phone.ask())
        assertEquals("while the day lasts", 2, (phone.prefs.values["day-out"] as Set<*>).size)
        phone.lands(day.copy(date = "2026-08-28"), phone.ask())
        assertEquals(null, phone.prefs.values["day-out"])
    }
}
