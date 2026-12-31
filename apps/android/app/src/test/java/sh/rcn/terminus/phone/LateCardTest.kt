package sh.rcn.terminus.phone

import android.location.Location
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.Store
import sh.rcn.terminus.Target
import sh.rcn.terminus.TestStrings
import sh.rcn.terminus.widget.UPDATING

class LateCardTest {
    private val state
        get() = p.vm.state.value

    private val p = RealPhone()

    private fun card(label: String) = p.srv.card().apply { getJSONObject("dest").put("label", label) }

    private fun FakeConn.says(json: JSONObject) {
        reply.complete(Reply(200, json.toString(), headers = p.srv.headers()))
        Net.settle()
    }

    private fun asksForACard(): FakeConn {
        p.vm.load(restart = true)
        Net.settle()
        return p.cards().single()
    }

    private fun shown(target: Target = Target.Plan) = state.answers[target]?.destLabel

    private fun raw(target: Target = Target.Plan) = JSONObject(state.rawAnswers.getValue(target)).getJSONObject("dest").getString("label")

    private fun kept() = Store(p.app).lastAnswer()?.first?.destLabel

    @Test
    fun aCardAskedForBeforeAPressDoesNotReplaceItsAnswer() {
        for (late in listOf(Reply(200, card("old").toString()), Reply(500, "{}"), Reply(0, "", lost = true))) {
            val old = asksForACard()
            p.vm.signal(state.nextAnswer!!.card!!.actions.first { it.id == "away" || it.id == "back" })
            Net.settle()
            p.signals().single().says(card("pressed"))
            old.reply.complete(late)
            Net.settle()
            assertEquals(listOf("pressed", "pressed", "pressed"), listOf(shown(), raw(), kept()))
            assertFalse(state.loading)
            assertNull(state.error)
            p.answerAll()
        }
        close(p.vm)
    }

    @Test
    fun repliesAskedForBeforeAStopWasChosenDoNotReplaceTheNewOnes() {
        val choose =
            JSONObject("""{"label":"Choose a stop","lesson":{"module":"HSI1000","venue":"E-Hybrid_B","day":4,"arriveByMin":660}}""")
        val asking = { json: JSONObject ->
            json.apply { getJSONArray("items").getJSONObject(1).put("kind", "lesson").put("choose", choose) }
        }
        p.polls(due = true)
        val oldDay = p.lists().single()
        val oldCard = p.cards().single()
        p.vm.timetableChanged()
        Net.settle()
        val newDay = p.lists().last()
        val newCard = p.cards().last()
        assertTrue("both are asked for again", newDay !== oldDay && newCard !== oldCard)
        newCard.says(card("chosen"))
        newDay.says(p.srv.list())
        oldCard.says(card("needs a stop"))
        oldDay.says(asking(p.srv.list()))
        assertEquals(listOf("chosen", "chosen", "chosen"), listOf(shown(), raw(), kept()))
        assertFalse(state.day!!.items.any { it.choose != null })
        assertFalse(Store(p.app).lastDay()!!.first.items.any { it.choose != null })
        p.answerAll()
        close(p.vm)
    }

    @Test
    fun aCardAskedForBeforeAPressStillShowsUntilThePressIsAnswered() {
        val old = asksForACard()
        p.vm.signal(state.nextAnswer!!.card!!.actions.first { it.id == "away" })
        Net.settle()
        old.says(card("old"))
        assertEquals("old", shown())
        p.signals().single().says(card("pressed"))
        assertEquals("pressed", shown())
        close(p.vm)
    }

    @Test
    fun aCardWhoseRefreshFailedStaysMarkedUntilAnAnswerComes() {
        val marked = { state.answers.getValue(Target.Plan).refreshFailed }
        val away = { state.nextAnswer!!.card!!.actions.first { it.id == "away" || it.id == "back" } }
        assertFalse(marked())
        p.vm.signal(away())
        Net.settle()
        p.signals().single().reply.complete(Reply(500, "{}"))
        Net.settle()
        p.answerAll()
        assertFalse("a press that fails says nothing of the times", marked())
        asksForACard().reply.complete(Reply(0, "", lost = true))
        Net.settle()
        assertTrue(marked())
        p.vm.signal(away())
        Net.settle()
        assertNull("the press clears the message", state.error)
        assertTrue("and not the mark", marked())
        p.signals().single().says(card("pressed"))
        assertFalse(marked())
        p.answerAll()
        close(p.vm)
    }

    @Test
    fun aCardAskedForDuringAPressIsAskedForAgainOnceThePressIsAnswered() {
        p.vm.signal(state.nextAnswer!!.card!!.actions.first { it.id == "away" })
        Net.settle()
        p.vm.languageChanged()
        Net.settle()
        val during = p.cards().single()
        p.signals().single().says(card("pressed"))
        during.says(card("may not know of the press"))
        assertEquals("pressed", shown())
        p.cards().single().says(card("in the new language"))
        assertEquals(listOf("in the new language", "in the new language"), listOf(shown(), kept()))
        assertFalse(state.loading)
        assertTrue("asked once more only", p.cards().isEmpty())
        close(p.vm)
    }

    @Test
    fun aPressAnsweredInALanguageLeftIsAskedForAgainInTheNewOne() {
        val presses =
            listOf<() -> Unit>(
                { p.remove(KEYS[2]) },
                { p.undo() },
                { p.vm.signal(state.nextAnswer!!.card!!.actions.first { it.id == "away" }) },
            )
        try {
            for ((i, press) in presses.withIndex()) {
                TestStrings.install()
                press()
                Net.settle()
                TestStrings.install("values-zh")
                p.vm.languageChanged()
                Net.settle()
                p.cards().single().says(card("new language"))
                p.signals().single().says(card("old language"))
                val again = p.cards().single()
                assertEquals("$i", "zh-Hans", again.props["accept-language"])
                again.says(card("new language, after the press"))
                assertEquals("$i", "new language, after the press", shown())
                assertTrue("$i: once", p.cards().isEmpty())
            }
        } finally {
            TestStrings.install()
        }
        close(p.vm)
    }

    @Test
    fun aChoiceIsVisibleOnlyOnItsTripUntilTheReplyAndNeverSavedFromThePreview() {
        asksForACard().says(card("confirmed"))
        val compare = state.answer!!.card!!.compare!!
        val row = compare.rows.first { !it.selected }.copy(leaveAtMs = Long.MAX_VALUE, late = true)
        fun drawn(at: Target = Target.Plan) = p.vm.sending.value?.busFor(at, state.answer)
        for (ok in listOf(false, true)) {
            p.vm.choose(compare.trip!!, row)
            assertEquals(row, drawn())
            assertNull(drawn(Target.SavedPlace("gym")))
            assertEquals("confirmed", kept())
            assertFalse(state.answer!!.leaveLate)
            Net.settle()
            val request = Net.open().single { it.path == "/api/me/step" }
            assertEquals(row.to!!.json, request.body.getJSONObject("to").toString())
            if (ok) request.says(card("updated"))
            else {
                request.reply.complete(Reply(500, "{}"))
                Net.settle()
            }
            assertNull(p.vm.sending.value)
            assertEquals(if (ok) "updated" else "confirmed", kept())
        }
        close(p.vm)
    }

    @Test
    fun choosingABusStillUsesTheCardsKnownPositionAfterAMinute() {
        val fixes = p.vm.javaClass.getDeclaredField("fixes").apply { isAccessible = true }.get(p.vm)
        val at =
            object : Location("test") {
                override fun getLatitude() = 1.292

                override fun getLongitude() = 103.772

                override fun getTime() = System.currentTimeMillis() - 61_000

                override fun hasAccuracy() = true

                override fun getAccuracy() = 10f
            }
        fixes.javaClass.getDeclaredField("last").apply { isAccessible = true }.set(fixes, at)
        p.vm.choose("class", null)
        Net.settle()
        val sent = Net.open().single { it.path == "/api/me/step" }
        assertEquals(1.292, sent.body.getDouble("lat"), 0.0001)
        assertEquals(103.772, sent.body.getDouble("lon"), 0.0001)
        assertEquals(89, sent.body.getInt("acc"))
        sent.says(card("stepped"))
        close(p.vm)
    }

    @Test
    fun aFavouritesCardAskedForBeforeAStepDoesNotReplaceItsAnswer() {
        val gym = Target.SavedPlace("gym")
        p.vm.select(gym)
        Net.settle()
        p.cards().single().says(card("first"))
        val old = asksForACard()
        p.vm.choose("place:gym", null)
        Net.settle()
        Net.open().single { it.path == "/api/me/step" }.says(card("stepped"))
        old.says(card("old"))
        assertEquals("stepped", shown(gym))
        assertEquals("stepped", raw(gym))
        assertFalse(state.loading)
        close(p.vm)
    }

    @Test
    fun aCardAskedForBeforeARemovalOrItsUndoDoesNotReplaceItsAnswer() {
        var old = asksForACard()
        p.remove(KEYS[2])
        p.signals().single().says(card("removed"))
        old.says(card("old"))
        assertEquals(listOf("removed", "removed"), listOf(shown(), kept()))
        old = asksForACard()
        p.undo()
        p.signals().single().says(card("undone"))
        old.says(card("old"))
        assertEquals(listOf("undone", "undone"), listOf(shown(), kept()))
        close(p.vm)
    }

    @Test
    fun anOlderPressAnsweredLastAsksForACardThatKnowsOfBoth() {
        val skips = { p.remove(KEYS[2]) }
        val undoes = {
            p.remove(KEYS[2])
            p.signals().single().says(card("removed"))
            p.undo()
        }
        val awayFor = { p.vm.signal(state.nextAnswer!!.card!!.actions.first { it.id == "away" }) }
        for ((name, press) in listOf("skip" to skips, "undo" to undoes, "away" to awayFor)) {
            press()
            Net.settle()
            val older = p.signals().single()
            p.remove(KEYS[0])
            p.signals().single { it !== older }.says(card("newer"))
            older.says(card("older"))
            assertEquals(name, listOf("newer", "newer"), listOf(shown(), kept()))
            p.cards().single().says(card("both"))
            assertEquals(name, listOf("both", "both", "both"), listOf(shown(), raw(), kept()))
            assertNull(name, p.vm.sending.value)
            assertTrue("$name: asked once", p.cards().isEmpty())
            p.srv.skipped.clear()
            p.vm.load(restart = true)
            Net.settle()
            p.answerAll()
        }
        close(p.vm)
    }

    @Test
    fun aThirdPressAnsweredMeanwhileAsksForTheCardAgain() {
        p.remove(KEYS[2])
        val first = p.signals().single()
        p.remove(KEYS[0])
        val second = p.signals().single { it !== first }
        p.remove(KEYS[1])
        val third = p.signals().single { it !== first && it !== second }
        second.says(card("second"))
        first.says(card("first"))
        val asked = p.cards().single()
        third.says(card("third"))
        asked.says(card("may not know of the third"))
        assertEquals("third", shown())
        p.cards().single().says(card("all three"))
        assertEquals(listOf("all three", "all three"), listOf(shown(), kept()))
        close(p.vm)
    }

    @Test
    fun aCardThatArrivesArmsTheLiveNotificationsOwedWakeUp() {
        val old = asksForACard()
        Store(p.app).liveWakeOwed = true
        old.reply.complete(Reply(0, "", lost = true))
        Net.settle()
        assertTrue("still owed", Store(p.app).liveWakeOwed)
        val later = java.time.Instant.ofEpochMilli(p.srv.now + 600_000).toString()
        asksForACard().says(card("fresh").put("refreshAt", later))
        assertFalse(Store(p.app).liveWakeOwed)
        close(p.vm)
    }

    @Test
    fun aCardAskedForBeforeTheNotificationsPressShowsThePresssAnswer() {
        val old = asksForACard()
        Thread.sleep(5)
        p.notification(KEYS[0])
        p.signals().single().says(card("notification"))
        old.says(card("old"))
        assertEquals(listOf("notification", "notification", "notification"), listOf(shown(), raw(), kept()))
        close(p.vm)
    }

    @Test
    fun aFailedRefreshIsKeptWithTheAnswerForTheWidgetsAndTheNextOpening() {
        val store = Store(p.app)
        val marked = { store.lastAnswer()!!.first.refreshFailed }
        assertFalse(marked())
        asksForACard().reply.complete(Reply(0, "", lost = true))
        Net.settle()
        assertTrue(marked())
        assertNull("the widgets own refresh is not said to have failed", store.lastError)
        store.lastError = UPDATING
        assertTrue("a retry under way confirms nothing", marked())
        store.lastError = null
        p.reopen(killed = true)
        assertTrue(state.answers.getValue(Target.Plan).refreshFailed)
        p.cards().single().says(card("answered"))
        assertFalse(marked())
        assertFalse(state.answers.getValue(Target.Plan).refreshFailed)
        store.refreshFailed(System.currentTimeMillis(), "A", "Offline")
        assertTrue("a widget's failed refresh too", marked())
        assertEquals("Offline", store.lastError)
        close(p.vm)
    }

    @Test
    fun aFailureOlderThanTheAnswerKeptDoesNotMarkIt() {
        val store = Store(p.app)
        val asked = System.currentTimeMillis()
        store.saveAnswer(card("kept"), asked, sentWith = "A", askedAtMs = asked)
        assertEquals(Store.Failure.Stale, store.refreshFailed(asked - 1, "A", "Offline"))
        assertEquals("another account's", Store.Failure.Stale, store.refreshFailed(asked, "B", "Offline"))
        assertNull(store.lastError)
        assertNull("and no retry is set", store.whileFailed { "retry" })
        assertFalse(store.lastAnswer()!!.first.refreshFailed)
        assertEquals(Store.Failure.First, store.refreshFailed(asked, "A"))
        assertEquals(Store.Failure.Again, store.refreshFailed(asked, "A"))
        assertEquals("retry", store.whileFailed { "retry" })
        assertTrue(store.lastAnswer()!!.first.refreshFailed)
        close(p.vm)
    }
}
