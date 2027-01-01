package sh.rcn.terminus.phone

import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.*
import sh.rcn.terminus.Target

class PlannerTest {
    private val p = RealPhone()
    private val utown = Target.SavedPlace("utown")
    private val com3 = Target.Code("COM3", "COM 3")
    private val room = Target.Code("COM1-0212", "COM1-0212")
    private val state
        get() = p.vm.state.value

    @After fun leave() = close(p.vm)

    private fun FakeConn.asks(): Map<String, String> =
        url.query.orEmpty().split("&").filter { it.isNotEmpty() }.associate { it.substringBefore("=") to it.substringAfter("=") } - "h12"

    private fun card(label: String, start: String? = null): JSONObject = p.srv.card().put("label", label).put("searchFrom", start)

    private fun FakeConn.says(json: JSONObject) {
        reply.complete(Reply(200, json.toString(), headers = p.srv.headers()))
        Net.settle()
    }

    private fun asked(press: () -> Unit): FakeConn {
        press()
        Net.settle()
        return p.cards().single()
    }

    private fun sent(target: Target): Map<String, String> {
        val scope = CoroutineScope(Dispatchers.IO)
        val ask = scope.launch { Api("A").nextJson(target, 1.2949, 103.7749, 10.0) }
        Net.settle()
        val conn = p.cards().single()
        val query = conn.asks()
        conn.says(card("sent"))
        assertTrue(ask.isCompleted)
        return query
    }

    @Test
    fun anAutomaticSearchAsksAsItAlwaysHas() {
        val here = mapOf("lat" to "1.2949", "lon" to "103.7749", "acc" to "10")
        assertEquals(here, sent(Target.Plan))
        assertEquals(here + ("to" to "COM3"), sent(com3))
        assertEquals(here + ("place" to "utown"), sent(utown.planned()))
        assertEquals(here + ("place" to "utown") + ("arriveBy" to "1234"), sent(utown.planned(arriveByMs = 1234)))
    }

    @Test
    fun aChosenStartIsSentWithoutThePhonesPlace() {
        assertEquals(mapOf("place" to "utown", "from" to "COM1-0212"), sent(utown.planned(from = room)))
        assertEquals(
            mapOf("to" to "COM3", "fromPlace" to "utown", "arriveBy" to "1234"),
            sent(com3.planned(from = utown, arriveByMs = 1234)),
        )
    }

    @Test
    fun aSearchLeavesThePlanTheKeptCardAndTheAlarmsAlone() {
        val plan = state.answers.getValue(Target.Plan)
        val before = p.prefs.values.filterKeys { "answer" in it || "leave" in it || "day" in it }
        assertTrue(before.isNotEmpty())
        asked { p.vm.search(utown, com3) }.says(card("searched"))
        assertEquals("searched", state.answer?.label)
        asked { p.vm.arriveBy(p.srv.now + 3_600_000) }.says(card("in time"))
        assertEquals("in time", state.answer?.label)
        assertNull(state.nextAnswer)
        assertEquals(plan, state.answers[Target.Plan])
        assertEquals(before, p.prefs.values.filterKeys { "answer" in it || "leave" in it || "day" in it })
        assertTrue(Net.open().isEmpty())
    }

    private fun fromHome(by: Long): JSONObject {
        val trip = JSONObject().put("to", "COM1-0212").put("label", "COM1-0212").put("arriveBy", by)
        return card("the plan", "KR MRT").put("origin", JSONObject().put("label", "KR MRT").put("text", "From KR MRT").put("trip", trip))
    }

    @Test
    fun aNewStartForThePlanIsASearchForTheSameTripAndNextKeepsItsOwn() {
        val by = p.srv.now + 3_600_000
        asked { p.vm.select(Target.Plan) }.says(fromHome(by))
        assertEquals("From KR MRT", state.answer?.origin?.text)
        val before = p.prefs.values.filterKeys { "answer" in it || "leave" in it || "day" in it || "home" in it }
        val changed = asked { p.vm.startFrom(com3) }
        assertEquals(mapOf("to" to "COM1-0212", "from" to "COM3", "arriveBy" to "$by"), changed.asks())
        changed.says(card("from COM 3"))
        assertEquals(room, state.target.end)
        assertEquals(before, p.prefs.values.filterKeys { "answer" in it || "leave" in it || "day" in it || "home" in it })
        assertEquals("From KR MRT", state.answers.getValue(Target.Plan).origin?.text)
        assertEquals(emptyMap<String, String>(), asked { p.vm.select(Target.Plan) }.asks() - setOf("lat", "lon", "acc"))
    }

    @Test
    fun aPlanWithNoStartHasNothingToChange() {
        asked { p.vm.select(Target.Plan) }.says(card("a day off").put("origin", JSONObject.NULL))
        p.vm.startFrom(com3)
        Net.settle()
        assertEquals(Target.Plan, state.target)
        assertTrue(p.cards().isEmpty())
    }

    @Test
    fun aFavouritesChipAndNextStartAgainWithNeitherEndChosen() {
        val by = p.srv.now + 3_600_000
        asked { p.vm.search(utown, com3) }.says(card("from COM3"))
        asked { p.vm.arriveBy(by) }.says(card("in time"))
        assertEquals(listOf(com3, by), listOf(state.target.from, state.target.arriveByMs))
        val chip = asked { p.vm.select(utown) }
        assertNull("another start's answer", state.answer)
        assertEquals(mapOf("place" to "utown"), chip.asks())
        chip.says(card("automatic"))
        assertEquals("automatic", state.answer?.label)
        asked { p.vm.startFrom(com3) }.says(card("from COM3"))
        val next = asked { p.vm.select(Target.Plan) }
        assertTrue(next.asks().isEmpty())
        next.says(card("next"))
        assertEquals(Target.Plan, state.target)
    }

    @Test
    fun aPickedPlaceIsAskedForItselfNotForAFavouriteNamedAfterItsOtherCode() {
        val campus = File(p.app.filesDir, "map/campus-en.json")
        campus.parentFile!!.mkdirs()
        campus.writeText(File("../../../fixtures/setup/campus-en.json").readText())
        try {
            p.vm.loadDestinations()
            Net.settle()
        } finally {
            campus.delete()
        }
        assertEquals(listOf("UTSRC-LT50"), state.destinations.single { it.code == "LT50" }.codes)
        val favourite = JSONObject().put("key", "lt").put("label", "UTSRC-LT50")
        asked { p.vm.load(restart = true) }.says(card("next").put("places", JSONArray().put(favourite)))
        assertEquals(listOf("UTSRC-LT50"), state.places.map { it.label })
        val lt50 = Target.Code("LT50", "LT50")
        assertEquals("LT50", asked { p.vm.search(lt50, null) }.asks()["to"])
        assertEquals(lt50, state.target)
    }

    private fun FakeConn.refused(key: String?) {
        val body = JSONObject().put("error", "invalid search")
        if (key != null) body.put("missingPlaces", org.json.JSONArray().put(key))
        reply.complete(Reply(400, body.toString(), headers = p.srv.headers()))
        Net.settle()
    }

    @Test
    fun aDeletedStartKeepsTheDestinationAndDeadlineAndRetriesOnlyOnce() {
        val before = state.answers[Target.Plan]
        val by = p.srv.now + 3_600_000
        asked { p.vm.select(com3.planned(utown, by)) }.refused("utown")
        assertEquals(com3.planned(arriveByMs = by), state.target)
        val retry = p.cards().single()
        assertEquals(mapOf("to" to "COM3", "arriveBy" to "$by"), retry.asks())
        retry.refused("utown")
        assertTrue(p.cards().isEmpty())
        assertEquals(before, state.answers[Target.Plan])
    }

    @Test
    fun onlyAConfirmedMissingDestinationRestoresNext() {
        val target = utown.planned(Target.SavedPlace("_home"), p.srv.now + 3_600_000)
        asked { p.vm.select(target) }.refused(null)
        assertEquals(target, state.target)
        assertTrue(p.cards().isEmpty())
        asked { p.vm.load(restart = true) }.refused("utown")
        assertEquals(Target.Plan, state.target)
        assertTrue(p.cards().single().asks().isEmpty())
    }

    @Test
    fun aLateRefusalCannotUndoANewerStart() {
        val old = asked { p.vm.search(com3, utown) }
        p.vm.startFrom(room)
        Net.settle()
        old.refused("utown")
        assertEquals(com3.planned(from = room), state.target)
        p.cards().single().says(card("from room"))
    }

    @Test
    fun aLateReplyForAnotherStartIsNotShown() {
        p.vm.search(utown, com3)
        Net.settle()
        val old = p.cards().single()
        p.vm.startFrom(null)
        Net.settle()
        old.reply.complete(Reply(200, card("from COM3").toString(), headers = p.srv.headers()))
        Net.settle()
        assertNull(state.answer)
        p.cards().single().says(card("automatic"))
        assertEquals("automatic", state.answer?.label)
        assertEquals(utown, state.target)
    }

    @Test
    fun aNewDestinationKeepsTheTimeAndClearingItGoesBackToNow() {
        val by = p.srv.now + 3_600_000
        asked { p.vm.search(utown, null) }.says(card("a"))
        asked { p.vm.arriveBy(by) }.says(card("b"))
        val moved = asked { p.vm.search(com3, room) }
        assertEquals(mapOf("to" to "COM3", "from" to "COM1-0212", "arriveBy" to "$by"), moved.asks())
        moved.says(card("c"))
        val cleared = asked { p.vm.arriveBy(null) }
        assertEquals(mapOf("to" to "COM3", "from" to "COM1-0212"), cleared.asks())
        cleared.says(card("d"))
    }

    @Test
    fun aPullJustAfterTheDeadlineDropsItEvenWithAFreshCard() {
        asked { p.vm.search(utown, com3) }.says(card("a"))
        asked { p.vm.arriveBy(p.srv.now + 60_000) }.says(card("timed"))
        ServerClock.observe(p.srv.headers()["date"], p.srv.now - 120_000)
        try {
            val job = CoroutineScope(Dispatchers.IO).launch { p.vm.pull() }
            Net.settle()
            val query = p.cards().single()
            assertEquals(mapOf("place" to "utown", "from" to "COM3"), query.asks())
            query.says(card("now"))
            assertTrue(job.isCompleted)
            assertEquals("now", state.answer?.label)
        } finally {
            ServerClock.observe(p.srv.headers()["date"], p.srv.now)
        }
    }

    @Test
    fun aTimeThatHasPassedIsNotAskedForAgain() {
        asked { p.vm.search(utown, com3) }.says(card("a"))
        val query = asked { p.vm.arriveBy(p.srv.now - 1) }.asks()
        assertEquals(mapOf("place" to "utown", "from" to "COM3"), query)
        assertNull(state.target.arriveByMs)
        p.cards().single().says(card("b"))
        assertEquals("b", state.answer?.label)
    }

    @Test
    fun theStartShownIsTheAutomaticOneUntilAnotherIsChosen() {
        asked { p.vm.load(restart = true) }.says(card("plan", start = "PGP"))
        assertEquals("PGP", state.automaticStart)
        val first = asked { p.vm.search(utown, null) }
        assertEquals("while it loads", "PGP", state.automaticStart)
        first.says(card("a", start = "Current location"))
        assertEquals("Current location", state.automaticStart)
        asked { p.vm.startFrom(com3) }.says(card("b", start = "COM 3"))
        assertEquals("what going back gives", "PGP", state.automaticStart)
        assertEquals("COM 3", state.labelOf(com3))
        asked { p.vm.startFrom(null) }.says(card("c"))
        assertEquals("a card without one", "PGP", state.automaticStart)
    }

    @Test
    fun theNextAccountHasNoSearchOfTheLast() {
        asked { p.vm.search(utown, com3) }.says(card("a"))
        p.vm.signedOut()
        assertEquals(Target.Plan, state.target)
        assertTrue(state.answers.isEmpty())
        assertNull(state.automaticStart)
        assertFalse(state.paired)
    }
}
