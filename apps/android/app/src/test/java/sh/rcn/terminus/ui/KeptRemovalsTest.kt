package sh.rcn.terminus.ui

import java.io.File
import kotlin.random.Random
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.DayPlan
import sh.rcn.terminus.FakePrefs
import sh.rcn.terminus.Store
import sh.rcn.terminus.failed
import sh.rcn.terminus.keepDay
import sh.rcn.terminus.keptDay
import sh.rcn.terminus.numberNextDay
import sh.rcn.terminus.press
import sh.rcn.terminus.taken

class KeptRemovalsTest {
    private val day = Phone.whole
    private val rows = day.items
    private val cs2030 = rows[2]
    private val without = day.copy(items = rows - cs2030)

    private fun keys(list: DayPlan) = Phone.keys(list.items)

    @Test
    fun anOlderListNeverReplacesANewerOne() {
        val phone = Phone()
        val widget = phone.ask()
        phone.lands(without, phone.taken(phone.remove(cs2030)))
        assertEquals("the reply is the newer list", keys(without), keys(phone.widgetLands(day, widget).plan))
        assertEquals(keys(without), phone.kept)
        assertEquals(keys(day), keys(phone.widgetLands(day, phone.ask()).plan))
        assertEquals("a later one does", keys(day), phone.kept)
    }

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
    fun theWidgetsRequestAndARestartAnywhereAroundARemoval() {
        val script = listOf("app asks", "removes", "server takes", "app hears", "app asks again", "first lands", "second lands")
        val waits = listOf(null, "restart", "restart, widget lives")
        var orders = 0
        for (asks in 0..script.size) for (lands in asks..script.size) for (restart in 0..script.size) for (kind in waits) {
            if (kind == null && restart > 0) continue
            orders++
            val phone = Phone()
            var server = day
            var gone: Press? = null
            var heard = false
            val flying = mutableMapOf<String, Pair<Int, DayPlan>>()
            val log = mutableListOf<String>()
            fun check() {
                val shown = listOf(phone.kept, phone.shown.takeIf { gone != null })
                if (heard) for (list in shown) assertTrue("$log: $list", list == null || cs2030.key !in list)
            }
            fun step(name: String) {
                log += name
                when (name) {
                    "app asks" -> flying["first"] = phone.ask() to server
                    "app asks again" -> flying["second"] = phone.ask() to server
                    "removes" -> gone = phone.remove(cs2030)
                    "server takes" -> if (gone != null) server = without
                    "app hears" ->
                        gone?.let {
                            if (server == without) {
                                phone.taken(it)
                                heard = true
                            }
                        }
                    "first lands",
                    "second lands" -> flying.remove(name.substringBefore(' '))?.let { (n, list) -> phone.lands(list, n) }
                    "widget asks" -> flying["widget"] = phone.ask() to server
                    "widget lands" -> flying.remove("widget")?.let { (n, list) -> phone.widgetLands(list, n) }
                    else -> {
                        phone.reopened()
                        flying.keys.retainAll { it == "widget" && name.endsWith("lives") }
                        if (!heard) gone = null
                    }
                }
                check()
            }
            for (i in 0..script.size) {
                if (i == asks) step("widget asks")
                if (i == restart && kind != null) step(kind)
                if (i == lands) step("widget lands")
                if (i < script.size) step(script[i])
            }
            phone.lands(server, phone.ask())
            assertEquals("$log, then a list", keys(server), phone.kept)
        }
        assertEquals(36 * 17, orders)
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

    @Test
    fun aRemovalFailingAfterEveryTripWasSkippedBringsNothingBack() {
        val phone = Phone()
        val gone = phone.remove(cs2030)
        phone.everyTripSkipped()
        phone.fails(gone)
        assertEquals(emptyList<String>(), phone.shown)
        assertEquals("nor says it could not be removed", null, phone.state.removed)
    }

    private fun both(phone: Phone) = listOf(phone.shown, phone.kept)

    private fun twice(vararg rows: String) = listOf(rows.toList(), rows.toList())

    @Test
    fun aClassUndoneAfterEveryTripWasSkippedShowsAloneWithNoList() {
        for (reply in listOf("before the skip", "after the undo")) for (early in listOf(true, false)) {
            val said = "removal taken $reply, an earlier list lands $early"
            val phone = Phone()
            val asked = phone.ask()
            val gone = phone.remove(cs2030)
            if (reply == "before the skip") phone.taken(gone)
            phone.everyTripSkipped()
            assertEquals(said, twice(), both(phone))
            val undo = phone.undo()
            assertEquals("$said, before the undo is answered", twice(cs2030.key), both(phone))
            if (reply == "after the undo") phone.taken(gone)
            phone.taken(undo)
            if (early) phone.lands(day, asked)
            assertEquals(said, twice(cs2030.key), both(phone))
            phone.reopened()
            assertEquals("$said, reopened", twice(cs2030.key), both(phone))
            phone.everyTripSkipped()
            assertEquals("$said, every trip skipped again", twice(), both(phone))
        }
    }

    @Test
    fun anUndoFailingAfterEveryTripWasSkippedLeavesTheClassOut() {
        val phone = Phone()
        phone.taken(phone.remove(cs2030))
        phone.everyTripSkipped()
        phone.fails(phone.undo())
        assertEquals(twice(), both(phone))
        phone.backOnCampus()
        assertEquals("its own removal stands", listOf(keys(without), keys(without)), both(phone))
    }

    @Test
    fun anUndoPressedWhileEveryTripIsBeingSkippedStands() {
        val phone = Phone()
        phone.taken(phone.remove(cs2030))
        val skip = phone.onTheCard(Store.EVERY_TRIP, off = true)
        phone.undo()
        phone.takenOnTheCard(skip)
        assertEquals(twice(cs2030.key), both(phone))
    }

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
    fun aClassUndoneAfterAListWithoutItShowsWithNoList() {
        for (byWidget in listOf(true, false)) {
            val phone = Phone()
            val next = phone.taken(phone.remove(cs2030))
            if (byWidget) phone.widgetLands(without, next) else phone.lands(without, next)
            val undo = phone.undo()
            assertEquals("widget's list $byWidget, at once", listOf(keys(day), keys(day)), both(phone))
            val after = phone.taken(undo)
            assertEquals("widget's list $byWidget, once taken", listOf(keys(day), keys(day)), both(phone))
            phone.reopened()
            assertEquals("widget's list $byWidget, reopened", listOf(keys(day), keys(day)), both(phone))
            phone.lands(without, after)
            assertEquals("the next list is the server's", listOf(keys(without), keys(without)), both(phone))
        }
    }

    @Test
    fun anUndoThatFailsAfterAListWithoutTheClassLeavesItOut() {
        val phone = Phone()
        phone.lands(without, phone.taken(phone.remove(cs2030)))
        phone.fails(phone.undo())
        assertEquals(listOf(keys(without), keys(without)), both(phone))
    }

    @Test
    fun aClassUndoneOnTheCardAfterAListWithoutItShowsOnceTaken() {
        val phone = Phone()
        phone.skippedOnTheCard(cs2030.key)
        phone.lands(without, phone.ask())
        phone.undoneOnTheCard(cs2030.key)
        assertEquals(listOf(keys(day), keys(day)), both(phone))
    }

    @Test
    fun aClassUndoneAfterAListWithoutItIsRemovedAgain() {
        val phone = Phone()
        phone.lands(without, phone.taken(phone.remove(cs2030)))
        phone.taken(phone.undo())
        phone.lands(without, phone.taken(phone.remove(cs2030)))
        assertEquals("out again", listOf(keys(without), keys(without)), both(phone))
        phone.undo()
        assertEquals("and back again", listOf(keys(day), keys(day)), both(phone))
    }

    @Test
    fun anUndoThatWasNeverSentGivesWayToTheNextList() {
        val phone = Phone()
        phone.lands(without, phone.taken(phone.remove(cs2030)))
        phone.undo()
        phone.reopened()
        assertEquals("until then", listOf(keys(day), keys(day)), both(phone))
        phone.lands(without, phone.ask())
        assertEquals(listOf(keys(without), keys(without)), both(phone))
    }

    @Test
    fun everyTripSkippedSinceStandsThoughTheUndoIsAnsweredLast() {
        val phone = Phone()
        phone.lands(without, phone.taken(phone.remove(cs2030)))
        val undo = phone.undo()
        phone.everyTripSkipped()
        phone.lands(day.copy(items = emptyList()), phone.ask())
        phone.taken(undo)
        assertEquals(twice(), both(phone))
    }

    @Test
    fun anUndoTheLastVersionLeftUnansweredBringsNothingBack() {
        val phone = Phone()
        phone.prefs.values["day-presses"] = 1
        phone.prefs.values["day-out"] = setOf("1 ${Int.MAX_VALUE} ${day.date} on ${cs2030.key}")
        phone.reopened()
        phone.remove(cs2030)
        phone.reopened()
        phone.lands(without, phone.ask())
        assertEquals(listOf(keys(without), keys(without)), both(phone))
    }

    @Test
    fun aClassGoesBackBeforeTheOneItClashesWith() {
        val raw = JSONObject(File("../../../fixtures/answers/day.json").readText())
        val first = raw.getJSONArray("items").getJSONObject(2)
        val second = JSONObject(first.toString()).put("key", "4:840:AS6")
        fun list(vararg rows: JSONObject) = JSONObject(raw.toString()).put("items", JSONArray(rows.toList()))
        val prefs = FakePrefs()
        prefs.keepDay(list(first, second), prefs.numberNextDay(), 1_000, "en")
        prefs.taken(prefs.press(day.date, cs2030.key, off = true))
        prefs.keepDay(list(second), prefs.numberNextDay(), 2_000, "en")
        prefs.press(day.date, cs2030.key, off = false, countsAtOnce = true)
        assertEquals(listOf(cs2030.key, "4:840:AS6"), Phone.keys(prefs.keptDay()!!.items))
    }

    @Test
    fun aRowKeptForAnUndoIsNotShownOnAnotherDay() {
        val phone = Phone()
        phone.lands(without, phone.taken(phone.remove(cs2030)))
        phone.undo()
        val tomorrow = without.copy(date = "2026-08-28")
        phone.lands(tomorrow, phone.ask())
        assertEquals(listOf(keys(without), keys(without)), both(phone))
    }

    @Test
    fun backOnCampusHidesNoTripAnyMore() {
        val phone = Phone()
        val early = phone.ask()
        phone.everyTripSkipped()
        phone.backOnCampus()
        phone.lands(day, early)
        assertEquals(listOf(keys(day), keys(day)), listOf(phone.shown, phone.kept))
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
    fun anUndoOnItsWayHidesNothing() {
        val phone = Phone()
        val gone = phone.remove(cs2030)
        val undo = phone.undo()
        phone.taken(gone)
        assertEquals("the removal's reply came after the undo", keys(day), phone.kept)
        phone.taken(undo)
        assertEquals(keys(day), phone.kept)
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

    private class Word(val sent: Sent, val pressedBefore: Int, var knownFrom: Int? = null) {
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
            val rowsSeen = mutableSetOf<String>()
            var everyTrip: Int? = null
            val lists = mutableListOf<Asked>()
            val sends = mutableListOf<Sent>()
            val log = mutableListOf<String>()
            var newest = 1
            var drawn = 1
            var everyPlace = 0
            var skipPlace = 0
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
            fun backOnDisk(key: String): Boolean {
                val last = words.lastOrNull { it.key == key && (it.sent.kind == "undo" || it.knownFrom != null) } ?: return false
                return last.sent.kind == "undo" &&
                    last.sent.press!!.place > skipPlace &&
                    key in rowsSeen &&
                    newest < (last.knownFrom ?: last.pressedBefore)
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
                            skipPlace = if (s.kind == "away") s.place else 0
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
                            if (item.key in phone.listed) rowsSeen += item.key
                            sends +=
                                phone
                                    .remove(item)
                                    .let { gone -> Sent("remove", gone, fate, gone.place) }
                                    .also { words += Word(it, phone.nextList) }
                            log += "remove ${item.key}"
                        }
                    2 ->
                        phone.state.removed
                            ?.takeIf { !it.failed }
                            ?.let {
                                sends +=
                                    phone
                                        .undo()
                                        .let { undo -> Sent("undo", undo, fate, undo.place) }
                                        .also { s -> words += Word(s, phone.nextList) }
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
                val listed = phone.listed
                val disk = keys(day).filter { it in listed || backOnDisk(it) }.filterNot { outWithEvery(it) || outOnDisk(it) }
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
    fun yesterdaysRemovalSaysNothingAboutToday() {
        val phone = Phone()
        phone.taken(phone.remove(cs2030))
        val tomorrow = day.copy(date = "2026-08-28")
        phone.widgetLands(tomorrow, phone.ask() - 1)
        assertEquals(keys(day), phone.kept)
        assertEquals("2026-08-28", phone.prefs.keptDay()!!.date)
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
