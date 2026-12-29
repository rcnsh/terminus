package sh.rcn.terminus.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.*

private fun RealPhone.noLists() {
    while (lists().isNotEmpty()) answerList(lists().first(), false, Fate.Refused)
}

class PressTest {
    private val x = KEYS[0]
    private val y = KEYS[2]

    private fun RealPhone.sig(kind: String, key: String? = null) =
        signals().first { it.body.getString("kind") == kind && (key == null || it.body.getString("trip") == key) }

    private fun RealPhone.card(id: String) = vm.state.value.nextAnswer!!.card!!.actions.first { it.id == id }

    private fun RealPhone.both() = listOf(screen, kept)

    private fun same(keys: List<String>) = listOf(keys, keys)

    @Test
    fun undoShowsTheClassAtOnceWithNoList() {
        val p = RealPhone()
        p.remove(y)
        p.answerSignal(p.sig("skipped"), Fate.Taken)
        p.noLists()
        assertEquals(same(KEYS - y), p.both())
        p.undo()
        assertEquals("before any answer", same(KEYS), p.both())
        p.answerSignal(p.sig("reset"), Fate.Taken)
        p.noLists()
        assertEquals(same(KEYS), p.both())
        close(p.vm)
    }

    @Test
    fun aCardPressEmptiesTheListWithNoList() {
        val p = RealPhone()
        p.press(p.card("away"))
        p.answerSignal(p.sig("away"), Fate.Taken)
        p.noLists()
        assertEquals("every trip", same(emptyList()), p.both())
        p.press(p.card("back"))
        p.answerSignal(p.sig("back"), Fate.Taken)
        p.noLists()
        assertEquals("back", same(KEYS), p.both())
        p.press(p.card("away"))
        p.answerSignal(p.sig("away"), Fate.Cut)
        p.noLists()
        assertEquals("cut reply", same(emptyList()), p.both())
        close(p.vm)
    }

    @Test
    fun aFailedUndoHidesTheClassAgain() {
        for (fate in listOf(Fate.Lost, Fate.Refused)) {
            val p = RealPhone()
            p.remove(y)
            p.answerSignal(p.sig("skipped"), Fate.Taken)
            p.noLists()
            p.undo()
            p.answerSignal(p.sig("reset"), fate)
            p.noLists()
            assertEquals("$fate", same(KEYS - y), p.both())
            assertTrue(p.vm.state.value.error != null)
            close(p.vm)
        }
    }

    @Test
    fun aFailedUndoAfterEveryTripLeavesNoMark() {
        val p = RealPhone()
        p.remove(y)
        p.answerSignal(p.sig("skipped"), Fate.Taken)
        p.noLists()
        p.press(p.card("away"))
        p.answerSignal(p.sig("away"), Fate.Taken)
        p.noLists()
        assertEquals(same(emptyList()), p.both())
        p.undo()
        assertEquals("alone", same(listOf(y)), p.both())
        p.answerSignal(p.sig("reset"), Fate.Refused)
        p.noLists()
        assertEquals(same(emptyList()), p.both())
        p.press(p.card("back"))
        p.answerSignal(p.sig("back"), Fate.Taken)
        p.noLists()
        assertEquals("its own removal stands", same(KEYS - y), p.both())
        close(p.vm)
    }

    @Test
    fun aFailedUndoWithNoRemovalTakenLeavesNoMarkOnTheSkip() {
        val p = RealPhone()
        p.remove(y)
        p.press(p.card("away"))
        p.answerSignal(p.sig("away"), Fate.Taken)
        p.noLists()
        p.undo()
        p.answerSignal(p.sig("reset"), Fate.Refused)
        p.noLists()
        p.answerSignal(p.sig("skipped"), Fate.Refused)
        p.noLists()
        assertEquals("the skip stands", same(emptyList()), p.both())
        close(p.vm)
    }

    @Test
    fun anUndoFailingAfterItsRemovalFailedLeavesTheSkipStandingOnScreen() {
        val p = RealPhone()
        p.remove(y)
        p.press(p.card("away"))
        p.answerSignal(p.sig("away"), Fate.Taken)
        p.noLists()
        p.undo()
        p.answerSignal(p.sig("skipped", y), Fate.Refused)
        p.noLists()
        assertEquals("undone alone", same(listOf(y)), p.both())
        p.answerSignal(p.sig("reset"), Fate.Refused)
        p.noLists()
        assertEquals("the skip stands", same(emptyList()), p.both())
        close(p.vm)
    }

    @Test
    fun aRemovalFailingWhileTheWidgetsListIsNewerShowsThatList() {
        val p = RealPhone()
        p.remove(y)
        p.srv.skipped += x
        p.widgetAsks()
        p.answerList(p.lists().last(), false, Fate.Taken)
        assertEquals("the widget's list lacks the other class", KEYS - x, p.kept)
        p.answerSignal(p.sig("skipped", y), Fate.Refused)
        p.noLists()
        assertEquals("and so does the screen after the failure", same(KEYS - x), p.both())
        close(p.vm)
    }

    @Test
    fun aRemovalFailingAfterEveryTripBringsNothingBack() {
        val p = RealPhone()
        p.remove(y)
        p.press(p.card("away"))
        p.answerSignal(p.sig("away"), Fate.Taken)
        p.noLists()
        p.answerSignal(p.sig("skipped", y), Fate.Refused)
        p.noLists()
        assertEquals(same(emptyList()), p.both())
        assertFalse(p.vm.state.value.removed?.failed == true)
        close(p.vm)
    }

    @Test
    fun aListOnItsWayWhenAPressIsAnsweredIsAskedForAgainOnce() {
        val p = RealPhone()
        p.prefs.values["day-fetched"] = 5L
        p.vm.load()
        Net.settle()
        val before = p.asks
        assertEquals(1, p.lists().size)
        p.remove(y)
        p.answerSignal(p.sig("skipped"), Fate.Taken)
        assertEquals("one more", before + 1, p.asks)
        assertEquals("and the first is dropped", listOf(before + 1), p.lists().map { it.number })
        close(p.vm)
    }
}

class OrderTest {
    private val x = KEYS[0]

    private fun RealPhone.sig(kind: String, n: Int = 0) = signals().filter { it.body.getString("kind") == kind }[n]

    @Test
    fun undoneWhileTheCardsNotGoingIsStillOnItsWay() {
        val p = RealPhone()
        p.remove(x)
        p.press(p.vm.state.value.nextAnswer!!.card!!.actions.first { it.id == "skipped" })
        p.undo()
        assertEquals("the last press is Undo", KEYS, p.screen)
        p.answerSignal(p.sig("skipped", 0), Fate.Taken)
        p.answerSignal(p.sig("skipped", 0), Fate.Taken)
        p.answerSignal(p.sig("reset"), Fate.Taken)
        p.noLists()
        assertEquals("the server has it", KEYS, p.srv.keys())
        assertEquals("on screen", KEYS, p.screen)
        close(p.vm)
    }

    @Test
    fun notGoingInAnotherDaysNotificationIsNotSent() {
        val p = RealPhone()
        for (date in listOf(OfflineDay.sgtDate(p.srv.now - 24 * 60 * 60_000L), null)) {
            p.notification(x, date = date)
            assertEquals("$date", 0, p.signals().size)
        }
        p.notification(x)
        assertEquals("today's is sent", 1, p.signals().size)
        close(p.vm)
    }

    @Test
    fun undoneWhileTheNotificationsNotGoingIsStillOnItsWay() {
        val p = RealPhone()
        p.notification(x)
        val note = p.sig("skipped")
        p.remove(x)
        p.undo()
        p.hear(note)
        p.answerSignal(p.sig("skipped", 1), Fate.Taken)
        p.answerSignal(p.sig("reset"), Fate.Taken)
        assertEquals(1, p.lists().size)
        p.answerSignal(note, Fate.Taken)
        p.answerList(p.lists().single(), false, Fate.Taken)
        assertEquals("the server has it", KEYS, p.srv.keys())
        assertEquals("the newest list is kept and has it", KEYS, p.landedKeys)
        assertEquals("on screen", KEYS, p.screen)
        close(p.vm)
    }

    @Test
    fun aRemovalFailingWhileTheCardsUndoOfItIsStillOnItsWay() {
        val p = RealPhone()
        val home = KEYS[3]
        p.remove(home)
        p.remove(x)
        p.press(p.vm.state.value.nextAnswer!!.card!!.actions.first { it.id == "skipped" })
        p.answerSignal(p.signals()[2], Fate.Lost)
        p.answerSignal(p.signals()[0], Fate.Taken)
        p.press(p.vm.state.value.nextAnswer!!.card!!.actions.first { it.id == "reset" })
        p.answerSignal(p.signals()[0], Fate.Lost)
        assertEquals("no failure for a class just undone", false, p.vm.state.value.removed?.failed == true)
        close(p.vm)
    }

    private fun RealPhone.answers(kind: String, fate: Fate = Fate.Taken) = answerSignal(sig(kind), fate)

    private fun RealPhone.onCard(id: String) = press(vm.state.value.nextAnswer!!.card!!.actions.first { it.id == id })

    private fun RealPhone.is_(said: String, keys: List<String>, screen: Boolean = true) {
        assertEquals("$said, kept", keys, kept)
        if (screen) assertEquals("$said, on screen", keys, this.screen)
    }

    @Test
    fun theNotificationsNotGoingPressedAfterAnUndoTakesTheClassOff() {
        for (undoLast in listOf(false, true)) {
            val p = RealPhone()
            p.remove(x)
            p.answers("skipped")
            p.noLists()
            p.undo()
            val undo = p.sig("reset")
            p.notification(x)
            val note = p.sig("skipped")
            for (reply in if (undoLast) listOf(note, undo) else listOf(undo, note)) p.answerSignal(reply, Fate.Taken)
            p.noLists()
            assertEquals("undo answered last $undoLast", KEYS - x, p.kept)
            p.reopen(killed = true)
            p.noLists()
            p.is_("reopened", KEYS - x)
            close(p.vm)
        }
    }

    @Test
    fun ofTwoPressesInTheNotificationOneTakenIsEnough() {
        for (fates in listOf(listOf(Fate.Taken, Fate.Lost), listOf(Fate.Lost, Fate.Taken), listOf(Fate.Taken, Fate.Taken))) for (last in
            0..1) {
            val p = RealPhone()
            p.notification(x)
            val first = p.sig("skipped")
            p.notification(x)
            val second = p.sig("skipped", 1)
            val replies = listOf(first to fates[0], second to fates[1])
            for ((note, fate) in if (last == 1) replies else replies.reversed()) p.answerSignal(note, fate)
            assertEquals("$fates, $last last", KEYS - x, p.kept)
            close(p.vm)
        }
    }

    @Test
    fun theNotificationsPressFailingAfterANewerPressChangesNothing() {
        for (newer in listOf("removed", "undone")) {
            val p = RealPhone()
            p.notification(x)
            val note = p.sig("skipped")
            p.remove(x)
            p.answerSignal(p.sig("skipped", 1), Fate.Taken)
            p.noLists()
            if (newer == "undone") {
                p.undo()
                p.answers("reset")
                p.noLists()
            }
            p.answerSignal(note, Fate.Refused)
            p.noLists()
            p.is_(newer, if (newer == "undone") KEYS else KEYS - x)
            close(p.vm)
        }
    }

    @Test
    fun aNewerPressFailingLeavesItToTheNotificationsAnswer() {
        for (noteLast in listOf(false, true)) {
            val p = RealPhone()
            p.notification(x)
            val note = p.sig("skipped")
            p.remove(x)
            p.undo()
            if (!noteLast) p.answerSignal(note, Fate.Taken)
            p.answerSignal(p.signals().first { it !== note && it.body.getString("kind") == "skipped" }, Fate.Refused)
            p.noLists()
            p.answers("reset", Fate.Refused)
            p.noLists()
            if (noteLast) p.answerSignal(note, Fate.Taken)
            assertEquals("notification answered last $noteLast", KEYS - x, p.kept)
            close(p.vm)
        }
    }

    @Test
    fun undoneWhileEveryTripIsBeingSkippedAndAnsweredFirst() {
        val p = RealPhone()
        p.remove(x)
        p.answers("skipped")
        p.noLists()
        p.onCard("away")
        val skip = p.sig("away")
        p.undo()
        p.hear(skip)
        p.answers("reset")
        p.answerList(p.lists().single(), false, Fate.Taken)
        p.answerSignal(skip, Fate.Taken)
        p.noLists()
        assertEquals("the server has it", listOf(x), p.srv.keys())
        p.is_("the skip's reply came last", listOf(x))
        close(p.vm)
    }

    @Test
    fun anUndoFailingAfterANewerRemovalSaysNothing() {
        val p = RealPhone()
        p.remove(x)
        p.answers("skipped")
        p.noLists()
        p.undo()
        p.remove(x)
        p.answers("reset", Fate.Refused)
        p.noLists()
        p.is_("removed again", KEYS - x)
        assertEquals("no failure for an undo since reversed", null, p.vm.state.value.error)
        close(p.vm)
    }

    @Test
    fun theCardsNotGoingFailingAfterAnUndoSaysNothing() {
        val p = RealPhone()
        p.remove(x)
        p.onCard("skipped")
        p.undo()
        p.answerSignal(p.sig("skipped", 1), Fate.Lost)
        assertEquals("no failure for a press since reversed", null, p.vm.state.value.error)
        p.is_("undone", KEYS)
        close(p.vm)
    }

    @Test
    fun theCardsUndoTakesAwayAFailureAlreadySaid() {
        val q = RealPhone()
        q.remove(x)
        q.answers("skipped", Fate.Lost)
        q.noLists()
        assertEquals(true, q.vm.state.value.removed?.failed)
        q.vm.load(restart = true)
        Net.settle()
        q.answerCard(q.cards().first(), Fate.Taken)
        q.onCard("reset")
        assertEquals(null, q.vm.state.value.removed)
        close(q.vm)
    }

    @Test
    fun aRowsPressOvertakenByTheCardsNoLongerHidesTheClass() {
        val p = RealPhone()
        p.remove(x)
        p.onCard("skipped")
        p.undo()
        p.answerSignal(p.sig("skipped", 1), Fate.Taken)
        p.noLists()
        p.answers("reset", Fate.Refused)
        assertEquals("the card's press stands", KEYS - x, p.screen)
        p.srv.hears("reset", x)
        p.answerList(p.lists().single(), false, Fate.Taken)
        p.is_("a newer list has it", KEYS)
        close(p.vm)
    }

    @Test
    fun aRemovalFailingAfterTheNotificationsPressFailedIsSaid() {
        val p = RealPhone()
        p.remove(x)
        p.notification(x)
        p.answerSignal(p.sig("skipped", 1), Fate.Refused)
        p.answers("skipped", Fate.Refused)
        p.noLists()
        p.is_("neither was taken", KEYS)
        assertEquals(x to true, p.vm.state.value.removed?.let { it.item.key to it.failed })
        close(p.vm)
    }
}
