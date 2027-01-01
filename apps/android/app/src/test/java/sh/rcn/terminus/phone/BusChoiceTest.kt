package sh.rcn.terminus.phone

import java.io.File
import java.time.Instant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.BusRow
import sh.rcn.terminus.Compare
import sh.rcn.terminus.JourneyBus
import sh.rcn.terminus.L
import sh.rcn.terminus.NextAnswer
import sh.rcn.terminus.R
import sh.rcn.terminus.ServerClock
import sh.rcn.terminus.Session
import sh.rcn.terminus.StepTarget
import sh.rcn.terminus.Store
import sh.rcn.terminus.Target
import sh.rcn.terminus.ui.BusChoice
import sh.rcn.terminus.ui.ComparisonPanel
import sh.rcn.terminus.ui.Link
import sh.rcn.terminus.ui.LostWords
import sh.rcn.terminus.ui.Notice
import sh.rcn.terminus.ui.Offer
import sh.rcn.terminus.ui.SavedTimes
import sh.rcn.terminus.ui.eachEnded

class BusChoiceTest {
    private val p = RealPhone()
    private val lost = Reply(0, "", lost = true)

    @After fun close() = close(p.vm)

    private val compare: Compare
        get() = p.vm.state.value.answer!!.card!!.compare!!

    private val rows: List<BusRow>
        get() = compare.rows.filter { !it.selected }

    private val said
        get() = p.vm.choice.value?.said(compare)

    private fun card(chosen: StepTarget?, trip: String? = null): JSONObject =
        p.srv.card().apply {
            val list = getJSONObject("card").getJSONObject("compare")
            if (trip != null) list.put("trip", trip)
            list.put("chosen", chosen?.let { JSONObject(it.json) } ?: JSONObject.NULL)
            if (chosen == null) return@apply
            val all = list.getJSONArray("rows")
            for (i in 0 until all.length()) {
                val row = all.getJSONObject(i)
                val to = row.optJSONObject("to")?.let(StepTarget::parse)
                row.put("selected", StepTarget.same(to, chosen))
            }
        }

    private fun recommends(bus: StepTarget): JSONObject =
        card(bus).apply {
            val list = getJSONObject("card").getJSONObject("compare").put("chosen", JSONObject.NULL)
            val all = list.getJSONArray("rows")
            for (i in 0 until all.length()) {
                val row = all.getJSONObject(i)
                row.put("recommended", row.getBoolean("selected"))
                if (row.getBoolean("selected")) row.put("to", JSONObject.NULL) else if (row.isNull("to")) row.put("to", earlier(bus))
            }
            catches(bus)
        }

    private fun earlier(bus: StepTarget) = JSONObject(bus.json).put("board", Instant.ofEpochMilli(bus.boardMs - 600_000).toString())

    private fun JSONObject.catches(bus: StepTarget) =
        getJSONObject("leave").put("svc", bus.svc).put("stopCode", bus.stop).put("board", Instant.ofEpochMilli(bus.boardMs).toString())

    private fun bare() = card(null).apply { getJSONObject("card").remove("compare") }

    private fun walk(): JSONObject {
        val onFoot = JSONObject(File("../../../fixtures/answers/class-walk.json").readText())
        return bare().apply {
            put("leave", onFoot["leave"]).put("bus", JSONObject.NULL)
            for (key in listOf("journey", "onFoot", "walkTo")) getJSONObject("card").put(key, onFoot.getJSONObject("card")[key])
        }
    }

    private fun FakeConn.gets(reply: Reply) {
        this.reply.complete(reply)
        Net.settle()
    }

    private fun FakeConn.says(json: JSONObject) = gets(Reply(200, json.toString(), headers = p.srv.headers()))

    private fun steps() = Net.open().filter { it.path == "/api/me/step" }

    private fun taps(row: BusRow?): FakeConn {
        p.vm.choose(compare.trip!!, row)
        Net.settle()
        return steps().single()
    }

    private fun polls(): FakeConn {
        val before = p.cards()
        p.vm.load(restart = true)
        Net.settle()
        return p.cards().single { it !in before }
    }

    private fun wire(link: Link) {
        val watch = p.vm.javaClass.getDeclaredField("wire").apply { isAccessible = true }.get(p.vm)
        @Suppress("UNCHECKED_CAST")
        (watch.javaClass.getDeclaredField("_link").apply { isAccessible = true }.get(watch) as MutableStateFlow<Link>).value = link
    }

    private fun savedTimes() = p.vm.state.value.let { SavedTimes.of(p.vm.link.value, it.answer, p.vm.choice.value, it.target) }

    private fun nothingIsSent() {
        assertTrue("a choice is never sent again", steps().isEmpty())
    }

    @Test
    fun aChoiceStaysOnTheServersBusUntilTheServerAnswers() {
        val bus = rows.first()
        val step = taps(bus)
        assertEquals(BusChoice.State.Saving, p.vm.choice.value!!.state)
        assertTrue(p.vm.sending.value)
        assertTrue("the bus the server knows of stays selected", compare.shown.recommended)
        assertEquals(bus, p.vm.choice.value!!.rowIn(compare.rows))
        step.says(card(bus.to))
        assertNull(p.vm.choice.value)
        assertFalse(p.vm.sending.value)
        assertEquals(bus.to, compare.shown.to)
        assertTrue("a choice the server answered is not read back", p.cards().isEmpty())
    }

    @Test
    fun theSheetClosesOnlyForAChoiceTheServerSaved() {
        var closed = 0
        val sheet =
            CoroutineScope(Dispatchers.Unconfined).launch {
                p.vm.choice.eachEnded { if (it.closesSheet(p.vm.state.value.answers[it.target])) closed++ }
            }
        taps(rows.first()).gets(Reply(409, """{"error":"That bus has gone"}"""))
        p.vm.forgetChoice()
        assertEquals("a refused choice leaves it open", 0, closed)
        val bus = rows.first()
        val step = taps(bus)
        assertEquals("a choice still being saved leaves it open", 0, closed)
        step.says(card(bus.to))
        assertEquals(1, closed)
        polls().says(card(null))
        taps(bus).gets(lost)
        p.cards().single().says(card(null).put("asOf", Instant.ofEpochMilli(bus.to!!.boardMs).toString()))
        assertNull("its bus has left", p.vm.choice.value)
        assertEquals("the rider can choose again", 1, closed)
        taps(rows.last()).gets(lost)
        p.cards().single().says(bare())
        assertEquals("with no buses it closes", 2, closed)
        sheet.cancel()
    }

    @Test
    fun aSecondTapDuringASaveIsNotSent() {
        val (first, second) = rows
        val step = taps(first)
        p.vm.choose(compare.trip!!, second)
        Net.settle()
        assertEquals(first.to!!.json, steps().single().body.getJSONObject("to").toString())
        step.says(card(first.to))
        nothingIsSent()
        assertEquals(first.to, compare.shown.to)
    }

    @Test
    fun aRefusedChoiceSaysWhyAndIsNotReadBack() {
        taps(rows.first()).gets(Reply(409, """{"error":"That bus has gone."}"""))
        assertEquals(BusChoice.State.Failed("That bus has gone."), p.vm.choice.value!!.state)
        assertTrue(said!!, said!!.startsWith("That bus has gone. ") && said!!.endsWith("is selected."))
        assertTrue(p.cards().isEmpty())
        assertFalse(p.vm.sending.value)
        assertNull("the card's own error line is for other failures", p.vm.state.value.error)
    }

    @Test
    fun aLostReplyIsReadBackBeforeAnythingIsSaid() {
        for (reply in listOf(lost, Reply(500, "{}"), Reply(200, "{"))) {
            val bus = rows.first()
            taps(bus).gets(reply)
            assertTrue(p.vm.choice.value!!.state is BusChoice.State.Checking)
            assertTrue("no second choice until the first is known", p.vm.sending.value)
            p.cards().single().says(card(bus.to))
            assertNull("it was saved after all", p.vm.choice.value)
            assertEquals(bus.to, compare.shown.to)
            nothingIsSent()
            p.answerAll()
            polls().says(card(null))
            p.answerAll()
        }
    }

    @Test
    fun aNewerCardOnScreenDecidesOverTheReadBackItOvertook() {
        for (saved in listOf(true, false)) for (readBack in listOf(Reply(200, card(null).toString(), headers = p.srv.headers()), lost)) {
            val bus = rows.first()
            taps(bus).gets(lost)
            val back = p.cards().single()
            polls().says(card(bus.to.takeIf { saved }))
            val settled = if (saved) null else BusChoice.State.Failed()
            assertEquals(settled, p.vm.choice.value?.state)
            back.gets(readBack)
            assertEquals(settled, p.vm.choice.value?.state)
            assertEquals(bus.to.takeIf { saved }, compare.chosen)
            assertFalse(p.vm.sending.value)
            assertNull(savedTimes())
            assertNull(p.vm.state.value.error)
            nothingIsSent()
            p.vm.forgetChoice()
            p.answerAll()
            polls().says(card(null))
            p.answerAll()
        }
    }

    private fun widgetSaves(json: JSONObject) {
        Thread.sleep(2)
        val now = System.currentTimeMillis()
        Store(p.app).saveAnswer(json, now, sentWith = "A", askedAtMs = now)
        Thread.sleep(2)
    }

    private fun theWidgetsCardDecides(bus: StepTarget?, saved: Boolean) {
        assertEquals("the card the widget saved is shown", bus.takeIf { saved }, compare.chosen)
        assertEquals(if (saved) null else BusChoice.State.Failed(), p.vm.choice.value?.state)
        assertFalse(p.vm.sending.value)
        assertNull(savedTimes())
        nothingIsSent()
    }

    @Test
    fun aNewerCardTheWidgetSavedDecidesOverTheReadBack() {
        for (saved in listOf(true, false)) {
            val bus = rows.first()
            taps(bus).gets(lost)
            val back = p.cards().single()
            widgetSaves(card(bus.to.takeIf { saved }))
            back.says(card(bus.to.takeIf { !saved }))
            theWidgetsCardDecides(bus.to, saved)
            p.vm.forgetChoice()
            p.answerAll()
            polls().says(card(null))
            p.answerAll()
        }
    }

    @Test
    fun aNewerCardTheWidgetSavedDecidesOverTheCardAskedForAgain() {
        for (saved in listOf(true, false)) {
            val item = p.vm.state.value.day!!.items.first()
            p.vm.removeFromToday(item)
            Net.settle()
            val button = p.signals().single()
            val bus = rows.first()
            taps(bus).gets(lost)
            val back = p.cards().single()
            button.says(card(null))
            back.says(card(null))
            assertTrue(p.vm.choice.value?.state is BusChoice.State.Unsure)
            val again = p.cards().single()
            widgetSaves(card(bus.to.takeIf { saved }))
            again.says(card(bus.to.takeIf { !saved }))
            theWidgetsCardDecides(bus.to, saved)
            p.vm.forgetChoice()
            p.answerAll()
            polls().says(card(null))
            p.answerAll()
        }
    }

    @Test
    fun aLostChoiceThatWasNeverSavedNamesTheBusStillSelected() {
        taps(rows.first()).gets(lost)
        p.cards().single().says(card(null))
        assertEquals(BusChoice.State.Failed(), p.vm.choice.value!!.state)
        val bus = compare.shown.journey.bus!!
        assertEquals("Couldn't change buses. ${bus.svc} at ${bus.board} is selected.", said)
        nothingIsSent()
        p.vm.forgetChoice()
        assertNull(p.vm.choice.value)
    }

    @Test
    fun aChoiceSavedLateEndsItsOwnFailure() {
        for (readBack in listOf(true, false)) {
            val bus = rows.first()
            if (readBack) {
                taps(bus).gets(lost)
                p.cards().single().says(card(null))
            } else taps(bus).says(card(null))
            val failed = p.vm.choice.value
            assertEquals(BusChoice.State.Failed(), failed!!.state)
            p.answerAll()
            polls().says(card(null))
            assertSame(failed, p.vm.choice.value)
            p.answerAll()
            polls().says(card(bus.to))
            assertNull(p.vm.choice.value)
            assertEquals(bus.to, compare.shown.to)
            p.answerAll()
            polls().says(card(null))
            p.answerAll()
        }
    }

    @Test
    fun aRefusalStaysUntilTheChoiceInForceChanges() {
        val (mine, theirs) = rows
        taps(mine).gets(Reply(409, """{"error":"That bus has gone."}"""))
        p.answerAll()
        polls().says(card(null))
        assertEquals(BusChoice.State.Failed("That bus has gone."), p.vm.choice.value!!.state)
        p.answerAll()
        polls().says(card(theirs.to))
        assertNull(p.vm.choice.value)
    }

    @Test
    fun aChoiceMadeElsewhereMeanwhileIsTheOneNamed() {
        val (mine, theirs) = rows
        taps(mine).gets(lost)
        p.cards().single().says(card(theirs.to))
        assertTrue(p.vm.choice.value!!.lost)
        assertEquals(theirs.to, compare.shown.to)
        assertTrue(said!!, "${theirs.journey.bus!!.svc} at ${theirs.journey.bus.board} is selected." in said!!)
    }

    @Test
    fun aChoiceThatCannotBeReadBackIsUnconfirmedUntilALaterCardSettlesIt() {
        for (saved in listOf(true, false)) {
            val bus = rows.first()
            val early = polls()
            taps(bus).gets(lost)
            p.cards().single { it !== early }.gets(lost)
            assertTrue(p.vm.choice.value!!.state is BusChoice.State.Unsure)
            assertEquals("Not confirmed yet. Checking again when the times refresh.", said)
            assertEquals(
                "no more choices from old times",
                SavedTimes.Old,
                savedTimes(),
            )
            early.says(card(null))
            assertTrue("a card asked for before proves nothing", p.vm.choice.value!!.state is BusChoice.State.Unsure)
            assertEquals("nor does it open the choice again", SavedTimes.Old, savedTimes())
            p.vm.choose(compare.trip!!, rows.last())
            Net.settle()
            nothingIsSent()
            p.answerAll()
            polls().says(card(bus.to.takeIf { saved }))
            assertEquals(if (saved) null else BusChoice.State.Failed(), p.vm.choice.value?.state)
            nothingIsSent()
            p.vm.forgetChoice()
            p.answerAll()
            polls().says(card(null))
            p.answerAll()
        }
    }

    @Test
    fun nothingIsSentWhileOfflineNorAfterwards() {
        wire(Link.Down)
        p.vm.choose(compare.trip!!, rows.first())
        Net.settle()
        nothingIsSent()
        assertNull(p.vm.choice.value)
        wire(Link.Back)
        p.vm.choose(compare.trip!!, rows.first())
        Net.settle()
        nothingIsSent()
        polls().says(card(null))
        assertEquals("a fresh card opens the choice again", Link.Up, p.vm.link.value)
        nothingIsSent()
        taps(rows.first()).says(card(rows.first().to))
    }

    @Test
    fun timesWhoseRefreshFailedAreNotChosenFromUntilOneSucceeds() {
        polls().gets(lost)
        p.answerAll()
        assertEquals("the phone still reports a connection", SavedTimes.Old, savedTimes())
        p.vm.choose(compare.trip!!, rows.first())
        Net.settle()
        nothingIsSent()
        polls().says(card(null))
        taps(rows.first()).says(card(rows.first().to))
    }

    @Test
    fun aCardAskedForBeforeTheChoiceDoesNotUndoItOnScreen() {
        val old = polls()
        val bus = rows.first()
        taps(bus).says(card(bus.to))
        old.says(card(null))
        assertEquals(bus.to, compare.shown.to)
        assertNull(p.vm.choice.value)
    }

    @Test
    fun theWayBackToTheRecommendedBusFollowsTheSameRules() {
        val bus = rows.first()
        taps(bus).says(card(bus.to))
        p.answerAll()
        taps(null).gets(lost)
        p.cards().single().says(card(bus.to))
        assertEquals(BusChoice.State.Failed(), p.vm.choice.value!!.state)
        taps(null).gets(lost)
        p.cards().single().says(card(null))
        assertNull(p.vm.choice.value)
        assertTrue(compare.shown.recommended)
    }

    @Test
    fun theBusesOpenForTheNextAccount() {
        val leaving =
            mapOf<String, (RealPhone) -> Unit>(
                "sign-out" to { it.vm.signedOut() },
                "removed elsewhere" to { runBlocking { Session.rejected(it.app, "A") } },
                "pairing" to { Store(it.app).pairWith("B") },
            )
        for ((name, leaves) in leaving) for (moment in listOf("reply", "lost reply", "read-back")) {
            val why = "$name, before the $moment"
            val phone = RealPhone()
            val list = phone.vm.state.value.answer!!.card!!.compare!!
            val bus = list.rows.first { !it.selected }
            phone.vm.choose(list.trip!!, bus)
            Net.settle()
            val step = steps().single()
            if (moment == "read-back") step.gets(lost)
            val back = phone.cards().singleOrNull()
            assertEquals(why, moment == "read-back", back != null)
            leaves(phone)
            Net.settle()
            assertNull(why, phone.vm.choice.value)
            assertFalse(why, phone.vm.sending.value)
            when (moment) {
                "reply" -> step.says(card(bus.to))
                "lost reply" -> step.gets(lost)
                else -> back!!.says(card(bus.to))
            }
            assertNull(why, phone.vm.choice.value)
            assertFalse(why, phone.vm.sending.value)
            if (name == "pairing") {
                phone.vm.load(restart = true)
                Net.settle()
                phone.answerAll()
                phone.vm.choose(phone.vm.state.value.answer!!.card!!.compare!!.trip!!, bus)
                Net.settle()
                assertTrue(why, phone.vm.sending.value)
                steps().single().says(card(bus.to))
                assertFalse(why, phone.vm.sending.value)
                assertEquals(why, bus.to, phone.vm.state.value.answer!!.card!!.compare!!.chosen)
            } else assertFalse(why, phone.vm.state.value.paired)
            close(phone.vm)
        }
    }

    @Test
    fun aFavouritesLostChoiceIsReadBackFromItsOwnCard() {
        val gym = Target.SavedPlace("gym")
        p.vm.select(gym)
        Net.settle()
        p.cards().single().says(card(null))
        val bus = rows.first()
        taps(bus).gets(lost)
        val asked = p.cards().single()
        assertTrue(asked.url.query, "gym" in asked.url.query)
        asked.says(card(bus.to))
        assertNull(p.vm.choice.value)
        assertEquals(bus.to, compare.shown.to)
    }

    private fun told() = generateSequence { p.vm.lostChoice.value?.also(p.vm::lostChoiceSaid)?.said }.take(2).toList()

    private val failed = L.s(R.string.compare_failed)

    @Test
    fun aCardWithoutItsBusesEndsAChoiceAndSaysWhatTheRiderHasNotHeard() {
        for ((what, over) in mapOf("bare" to bare(), "another" to card(null, trip = "another"), "walk" to walk())) {
            for (ending in listOf("refused", "failed", "unsure", "checking", "saving")) {
                val why = "$what, $ending"
                val step = taps(rows.first())
                if (ending == "refused") step.gets(Reply(409, """{"error":"That bus has gone"}"""))
                if (ending in listOf("failed", "unsure", "checking")) step.gets(lost)
                if (ending == "failed") p.cards().single().says(card(null))
                if (ending == "unsure") p.cards().single().gets(lost)
                assertEquals(why, ending in listOf("refused", "failed", "unsure"), p.vm.choice.value!!.lost)
                val checks = p.cards()
                polls().says(over)
                if (ending == "saving") {
                    assertTrue("it is still being saved", p.vm.sending.value)
                    step.gets(Reply(409, """{"error":"That bus has gone"}"""))
                }
                assertNull(why, p.vm.choice.value)
                assertFalse(why, p.vm.sending.value)
                val said =
                    when (ending) {
                        "saving" -> "That bus has gone."
                        "unsure",
                        "checking" -> failed.takeIf { what != "another" }
                        else -> null
                    }
                assertEquals(why, listOfNotNull(said), told())
                checks.forEach { it.gets(lost) }
                assertNull(why, p.vm.choice.value)
                assertEquals(why, emptyList<String>(), told())
                polls().says(card(null))
            }
        }
    }

    @Test
    fun theWayBackFailedOnlyIfTheCardStillHasTheBusChosenBefore() {
        val bus = rows.first()
        fun JSONObject.on(to: StepTarget) = apply {
            getJSONObject("leave").put("svc", to.svc).put("stopCode", to.stop).put("board", Instant.ofEpochMilli(to.boardMs).toString())
        }
        for ((over, said) in listOf(bare().on(bus.to!!) to failed, bare() to null, walk() to null)) {
            polls().says(card(bus.to))
            taps(null).gets(lost)
            p.cards().single().says(over)
            assertNull(p.vm.choice.value)
            assertEquals(listOfNotNull(said), told())
        }
        polls().says(card(bus.to))
        val step = taps(null)
        polls().says(bare())
        step.gets(Reply(409, """{"error":"That bus has gone"}"""))
        assertEquals(listOf("That bus has gone."), told())
    }

    @Test
    fun aFavouritesWayBackHasNoTimeToLeaveBy() {
        val bus = rows.first()
        val to = bus.to!!
        val one = BusChoice(Target.SavedPlace("gym"), "place:gym", null, was = to, state = BusChoice.State.Checking(1))
        val leave = JSONObject().put("svc", to.svc).put("stopCode", to.stop).put("board", Instant.ofEpochMilli(to.boardMs).toString())
        val over = bare().put("leave", leave).put("asOf", Instant.ofEpochMilli(to.boardMs).toString())
        assertEquals(failed, one.judged(NextAnswer.parse(over)).notice)
    }

    @Test
    fun aSaveTheServerAnsweredIsNotPutDownToTheTime() {
        val bus = rows.first()
        taps(bus).says(card(null).put("asOf", Instant.ofEpochMilli(bus.to!!.boardMs).toString()))
        assertEquals(BusChoice.State.Failed(), p.vm.choice.value?.state)
    }

    @Test
    fun aLostChoiceIsNotSaidToTheNextAccountNorAfterAnotherTap() {
        taps(rows.first()).gets(lost)
        p.cards().single().says(bare())
        polls().says(card(null))
        taps(rows.first()).says(card(rows.first().to))
        assertEquals(emptyList<String>(), told())
    }

    @Test
    fun aNoticeTakesNewWordsAndIsSpokenAgainOnlyForAnotherBus() {
        fun bus(svc: String, board: String) = JourneyBus(svc, 0, "PGP", board)
        val words = LostWords("R2 at 09:42 is selected.", bus("R2", "09:42"))
        val notice = Notice(words.shown, words = words)
        words.become("R2 at ~09:42 is selected.", bus("R2", "~09:42"))
        assertEquals("R2 at ~09:42 is selected.", notice.message)
        assertEquals("R2 at 09:42 is selected.", notice.spoken)
        words.become("R2 at ~09:55 is selected.", bus("R2", "~09:55"))
        assertEquals("the next bus of the same service", "R2 at ~09:55 is selected.", notice.spoken)
        words.become("D2 at 09:55 is selected.", bus("D2", "09:55"))
        assertEquals("D2 at 09:55 is selected.", notice.spoken)
    }

    @Test
    fun aFailureGoesWithoutAWordOnceItsBusIsTheRecommendedOne() {
        val bus = rows.first()
        for (ends in
            listOf(Reply(409, """{"error":"That bus has gone"}"""), Reply(200, card(null).toString(), headers = p.srv.headers()))) {
            taps(bus).gets(ends)
            assertTrue(p.vm.choice.value!!.state is BusChoice.State.Failed)
            polls().says(recommends(bus.to!!))
            assertTrue(compare.shown.recommended)
            assertNull(p.vm.choice.value)
            assertEquals(emptyList<String>(), told())
            polls().says(card(null))
        }
    }

    @Test
    fun aSaveOvertakenByAButtonHasNextAskedForAgainWhereverTheRiderIs() {
        val (first, second) = rows
        val step = taps(first)
        p.vm.removeFromToday(p.vm.state.value.day!!.items.first())
        Net.settle()
        Net.open().single { it.path == "/api/me/signal" }.says(card(first.to))
        p.vm.select(Target.SavedPlace("gym"))
        Net.settle()
        p.cards().single().says(card(null))
        val shown = p.vm.state.value.answer
        step.says(card(first.to))
        val asked = p.cards().single()
        assertFalse(asked.url.query, "gym" in asked.url.query.orEmpty())
        asked.says(card(second.to))
        assertSame(shown, p.vm.state.value.answer)
        assertEquals(second.to, p.vm.state.value.answers[Target.Plan]!!.card!!.compare!!.shown.to)
    }

    private fun offer() = p.vm.state.value.answer!!.let { Offer(it, compare, leave = null, busy = false, atMs = ServerClock.now()) }

    @Test
    fun theOpenSheetFollowsTheCardShown() {
        val panel = ComparisonPanel(p.vm.choice)
        panel.offers(offer())
        panel.sheet.modal = true
        taps(rows.first()).gets(Reply(409, """{"error":"That bus has gone"}"""))
        panel.gone()
        assertEquals(compare.shown, panel.under(p.vm.state.value.answer)!!.compare.shown)
        polls().says(card(rows[1].to))
        val under = panel.under(p.vm.state.value.answer)!!
        assertEquals("never the bus selected before", compare.shown, under.compare.shown)
        assertTrue(under.busy)
        assertSame("a card with no list leaves the last one while the sheet closes", panel.offer, panel.under(null))
    }

    @Test
    fun theOpenSheetKeepsItsLastOfferUntilTheChoiceHasEnded() {
        for (moment in listOf("saving", "checking", "refused")) {
            val panel = ComparisonPanel(p.vm.choice)
            panel.offers(offer())
            panel.sheet.modal = true
            val sent = taps(rows.first())
            if (moment == "checking") sent.gets(lost)
            if (moment == "refused") sent.gets(Reply(409, """{"error":"That bus has gone"}"""))
            panel.gone()
            assertEquals(moment, rows.size, panel.offer!!.compare.rows.size - 1)
            assertTrue("$moment: nothing in it can be chosen", panel.offer!!.busy)
            if (moment == "saving") sent.gets(Reply(409, """{"error":"That bus has gone"}"""))
            if (moment == "checking") p.cards().single().says(card(null))
            assertTrue(moment, p.vm.choice.value!!.lost)
            assertTrue("$moment: the failure is said in the sheet", panel.over && panel.offer != null)
            p.vm.forgetChoice()
            panel.closed()
            assertNull("$moment: closed, it goes", panel.offer)
        }
    }

    @Test
    fun aSheetWithNoChoiceOrAClosedOneGoesWithItsBuses() {
        val panel = ComparisonPanel(p.vm.choice)
        panel.offers(offer())
        panel.sheet.modal = true
        panel.gone()
        assertNull(panel.offer)
        panel.sheet.modal = false
        panel.offers(offer())
        taps(rows.first())
        panel.gone()
        assertNull(panel.offer)
    }

    @Test
    fun freshBusesOpenTheSheetAgain() {
        val panel = ComparisonPanel(p.vm.choice)
        panel.offers(offer())
        panel.sheet.modal = true
        taps(rows.first())
        panel.gone()
        panel.offers(offer())
        assertFalse(panel.over || panel.offer!!.busy)
    }

    @Test
    fun aFavouriteThatFailsItsCheckLeavesNextAsItIs() {
        val gym = Target.SavedPlace("gym")
        for (fails in listOf(true, false)) {
            p.vm.select(gym)
            Net.settle()
            p.cards().single().says(card(null))
            val bus = rows.first()
            taps(bus).gets(lost)
            val check = p.cards().single()
            p.vm.select(Target.Plan)
            Net.settle()
            val next = p.cards().single { it !== check }
            if (fails) next.says(card(null)) else next.gets(lost)
            val before = p.vm.state.value
            if (fails) check.gets(lost) else check.says(card(bus.to))
            val after = p.vm.state.value
            assertEquals(listOf(before.error, before.fetchedAt), listOf(after.error, after.fetchedAt))
            assertSame(before.answer, after.answer)
            assertEquals(fails, after.answers[gym]!!.refreshFailed)
            p.vm.forgetChoice()
        }
    }
}
