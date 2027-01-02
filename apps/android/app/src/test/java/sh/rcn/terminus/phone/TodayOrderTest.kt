package sh.rcn.terminus.phone

import java.io.File
import java.time.LocalDate
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.CardAction
import sh.rcn.terminus.Store
import sh.rcn.terminus.Target
import sh.rcn.terminus.keptDay

class TodayOrderTest {
    private val text = "Arrived at UTown"
    private val key = KEYS.first()
    private val leaves = ROWS.first().getString("line")
    private val orders =
        JSONArray(File("../../../fixtures/card-orders.json").readText()).let { all ->
            (0 until all.length())
                .map { i -> all.getJSONArray(i).let { o -> (0 until o.length()).map(o::getString) } }
                .filter { "today list asked" in it }
        }

    private fun daysOn(p: RealPhone, days: Long) = LocalDate.parse(p.srv.date).plusDays(days).toString()

    private fun list(p: RealPhone, how: String): JSONObject {
        val json = p.srv.list()
        if (how == "tomorrow") json.put("date", daysOn(p, 1))
        val row = JSONObject(json.getJSONArray("items").getJSONObject(0).toString())
        if (how == "arrived") row.put("line", text).put("arrived", true).put("leave", JSONObject.NULL)
        json.getJSONArray("items").put(0, row)
        return json
    }

    private fun card(p: RealPhone, how: String): JSONObject {
        val json = p.srv.card()
        val card = json.getJSONObject("card")
        val trip =
            when (how) {
                "later class" -> "${p.srv.date}/${KEYS[1]}"
                "twin" -> "${p.srv.date}/4:720:UTOWN"
                "yesterday" -> "${daysOn(p, -7)}/$key"
                else -> "${p.srv.date}/$key"
            }
        card.put("tripId", trip).put("line", leaves)
        if (how in setOf("arrived", "twin", "yesterday")) card.put("arrivedText", text).put("leaveBy", JSONObject.NULL)
        return json
    }

    private fun FakeConn.gets(p: RealPhone, json: JSONObject?) {
        reply.complete(if (json == null) Reply(0, "", lost = true) else Reply(200, json.toString(), headers = p.srv.headers()))
        Net.settle()
    }

    private fun row(p: RealPhone) = p.vm.state.value.day!!.items.first { it.key == key }

    private fun kept(p: RealPhone) = p.prefs.keptDay()!!.items.first { it.key == key }

    private fun nextMoment(): Long {
        val before = System.currentTimeMillis()
        while (System.currentTimeMillis() <= before) Thread.onSpinWait()
        return System.currentTimeMillis()
    }

    private fun wrong(order: List<String>): List<String> {
        val p = RealPhone()
        try {
            val store = Store(p.app)
            val replies = mutableMapOf<String, (String) -> Unit>()
            val faults = mutableListOf<String>()
            for (line in order) {
                val at = nextMoment()
                val (said, wanted) = (line.split(": ") + "").take(2)
                if (said == "today list asked") {
                    val number = store.numberNextDay()
                    replies["today list"] = { how ->
                        store.saveDay(list(p, how), number, nextMoment(), sentWith = "A", lang = "en", place = null, askedAtMs = at)
                    }
                    continue
                }
                if (said.endsWith(" asked")) {
                    replies[said.removeSuffix(" asked")] = { how ->
                        store.saveAnswer(card(p, how), nextMoment(), sentWith = "A", askedAtMs = at)
                    }
                    continue
                }
                val name = replies.keys.single { said.startsWith("$it ") }
                val how = said.removePrefix("$name ")
                if (how != "fails") replies.getValue(name)(how)
                val now = kept(p)
                val isArrived = wanted == "arrived"
                if (now.arrived != isArrived || now.line != if (isArrived) text else leaves) faults += "$line => ${now.line}"
                if (now.arrived && now.leaveAtMs != null) faults += "$line => still has a time to leave"
            }
            return faults
        } finally {
            close(p.vm)
        }
    }

    @Test
    fun aListAndACardAreTakenByWhenEachWasAskedFor() {
        val played = orders.filterNot { o -> o.any { it.startsWith("card search") } }
        val wrong = played.flatMap { o -> wrong(o).map { "${o.joinToString(", ")} | $it" } }
        assertEquals(218, played.size)
        assertEquals("${wrong.size} wrong:\n${wrong.joinToString("\n")}", 0, wrong.size)
    }

    @Test
    fun aListFromBeforeTheArrivalNeverPutsTheDepartureBack() {
        for (isListFirst in listOf(true, false)) {
            val p = RealPhone()
            nextMoment()
            p.polls(due = true, restart = true)
            val (stale, arrival) = p.lists().last() to p.cards().last()
            if (isListFirst) stale.gets(p, list(p, "leaves"))
            arrival.gets(p, card(p, "arrived"))
            if (!isListFirst) stale.gets(p, list(p, "leaves"))
            assertEquals("list first: $isListFirst", text, row(p).line)
            assertTrue(row(p).arrived)
            assertEquals(text, kept(p).line)
            p.reopen(killed = true)
            assertEquals("after a restart, list first: $isListFirst", text, row(p).line)
            close(p.vm)
        }
    }

    @Test
    fun aSearchAtTheSamePlaceCompletesNoClass() {
        val p = RealPhone()
        p.vm.select(Target.SavedPlace("gym"))
        Net.settle()
        p.cards().last().gets(p, card(p, "arrived"))
        assertEquals(leaves, row(p).line)
        assertFalse(kept(p).arrived)
        close(p.vm)
    }

    @Test
    fun anArrivalFromAFastClockGivesWayToANewListOnceItIsCorrected() {
        for (fastMs in listOf(10 * 60_000L, 24 * 3_600_000L)) {
            val p = RealPhone()
            val store = Store(p.app)
            val asked = nextMoment() + fastMs
            store.saveDay(list(p, "leaves"), store.numberNextDay(), asked, sentWith = "A", lang = "en", place = null)
            store.saveAnswer(card(p, "arrived"), asked + 900, sentWith = "A", askedAtMs = asked + 1)
            store.saveDay(list(p, "leaves"), store.numberNextDay(), nextMoment(), sentWith = "A", lang = "en", place = null)
            assertEquals("$fastMs ms fast", leaves, kept(p).line)
            assertFalse(kept(p).arrived)
            assertNull("nothing is left to come back later", p.prefs.getString(Store.KEY_DAY_WORDS, null))
            close(p.vm)
        }
    }

    @Test
    fun anotherAccountStartsWithNothingSaid() {
        val p = RealPhone()
        val store = Store(p.app)
        store.saveAnswer(card(p, "arrived"), nextMoment(), sentWith = "A")
        assertTrue(kept(p).arrived)
        store.clear()
        assertNull(p.prefs.keptDay())
        store.pairWith("B")
        store.saveDay(list(p, "leaves"), store.numberNextDay(), 1_000, sentWith = "B", lang = "en", place = null)
        assertEquals(leaves, kept(p).line)
        close(p.vm)
    }

    @Test
    fun anAccountPairedInPlaceOfAnotherStartsWithNothingSaid() {
        val p = RealPhone()
        val store = Store(p.app)
        store.saveAnswer(card(p, "arrived"), nextMoment(), sentWith = "A")
        assertTrue(kept(p).arrived)
        assertTrue(store.pairWith("B", replacing = "A"))
        store.saveDay(list(p, "leaves"), store.numberNextDay(), 1_000, sentWith = "B", lang = "en", place = null)
        assertEquals(leaves, kept(p).line)
        assertFalse(kept(p).arrived)
        close(p.vm)
    }

    @Test
    fun theCardAfterAPressOrAnUndoSaysArrivedBeforeTheNextList() {
        val presses =
            mapOf<String, (RealPhone) -> Unit>(
                "a class taken off" to { it.vm.signal(CardAction("skipped", "Skip", KEYS[1])) },
                "a card's Undo" to { it.vm.signal(CardAction("reset", "Undo", KEYS[1])) },
                "a row's Undo" to
                    {
                        it.remove(KEYS[1])
                        it.answerAll()
                        it.undo()
                    },
            )
        for ((name, press) in presses) {
            val p = RealPhone()
            press(p)
            Net.settle()
            assertEquals(name, leaves, row(p).line)
            p.signals().last().gets(p, card(p, "arrived"))
            assertEquals(name, text, row(p).line)
            assertTrue(name, row(p).arrived)
            close(p.vm)
        }
    }

    @Test
    fun walkingAwayTakesTheTickDownBeforeTheNextList() {
        val p = RealPhone()
        for ((how, line) in listOf("arrived" to text, "left" to leaves)) {
            nextMoment()
            p.polls(due = false, restart = true)
            p.cards().last().gets(p, card(p, how))
            assertEquals(how, line, row(p).line)
            assertEquals(how, how == "arrived", row(p).arrived)
        }
        close(p.vm)
    }
}
