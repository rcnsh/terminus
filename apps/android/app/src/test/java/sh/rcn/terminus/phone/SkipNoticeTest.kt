package sh.rcn.terminus.phone

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import sh.rcn.terminus.*
import sh.rcn.terminus.ui.removed

class SkipNoticeTest {
    private val x = KEYS[0]
    private val y = KEYS[2]

    private fun RealPhone.sig(kind: String, key: String = x) =
        signals().first { it.body.getString("kind") == kind && it.body.getString("trip") == key }

    private val RealPhone.said
        get() = vm.skipped.value?.key

    private val RealPhone.undoable
        get() = vm.state.value.removed.map { it.item.key }.toSet()

    private fun RealPhone.onCard(id: String) = press(vm.state.value.nextAnswer!!.card!!.actions.first { it.id == id })

    private fun phone(check: RealPhone.() -> Unit) =
        RealPhone().run {
            try {
                check()
            } finally {
                close(vm)
            }
        }

    @Test
    fun aSkipIsSaidOnceTheServerHasItWithItsNameAndItsEnd() = phone {
        onCard("skipped")
        assertNull("still on its way", said)
        assertEquals("Today offers Undo at once", setOf(x), undoable)
        answerSignal(sig("skipped"), Fate.Taken)
        val one = vm.skipped.value!!
        assertEquals(listOf(x, ROWS[0].getString("label").substringBefore(" @ ")), listOf(one.key, one.name))
        assertNotNull(one.untilMs)
        vm.skippedSaid(one)
        answerAll()
        assertNull("said once", said)
        assertEquals("Undo stays in Today", setOf(x), undoable)
    }

    @Test
    fun aSkipThatFailsIsNotSaidToBeRemoved() {
        for (fate in listOf(Fate.Lost, Fate.Refused)) phone {
            remove(x)
            answerSignal(sig("skipped"), fate)
            assertNull("$fate", said)
            assertEquals("$fate", L.s(R.string.cant_remove), vm.lostPress.value?.said)
            assertEquals("$fate", emptySet<String>(), undoable)
            assertEquals("the top of Now is left alone", null, vm.state.value.error)
        }
    }

    @Test
    fun twoSkipsSayTheLaterWhicheverReplyIsLast() {
        for (order in listOf(listOf(x, y), listOf(y, x))) phone {
            remove(x)
            remove(y)
            for (key in order) answerSignal(sig("skipped", key), Fate.Taken)
            assertEquals("$order", y, said)
            answerAll()
            assertEquals("$order", setOf(x, y), undoable)
        }
    }

    @Test
    fun undoneInTodayTheMessageGoes() = phone {
        remove(x)
        answerSignal(sig("skipped"), Fate.Taken)
        undo()
        assertNull(said)
        vm.undoSkip(x)
        Net.settle()
        assertEquals("a second tap sends nothing", 1, signals().size)
        answerAll()
        assertEquals(KEYS, srv.keys())
    }

    @Test
    fun undoneBeforeTheSkipsReplyNothingIsSaid() = phone {
        remove(x)
        val skip = sig("skipped")
        undo()
        answerSignal(skip, Fate.Taken)
        assertNull(said)
    }

    @Test
    fun anUndoThatIsTooLateSaysWhy() = phone {
        val why = "Too late to undo. CS2030 is still removed from today."
        remove(x)
        answerAll()
        undo()
        sig("reset").reply.complete(Reply(409, """{"error":"$why"}""", headers = srv.headers()))
        Net.settle()
        assertEquals(why, vm.lostPress.value?.said)
        assertEquals("the class is still out", KEYS - x, screen)
        assertNull(vm.state.value.error)
    }

    @Test
    fun anUndoThatFailsKeepsItsUndo() = phone {
        remove(x)
        answerAll()
        undo()
        answerSignal(sig("reset"), Fate.Lost)
        assertEquals(L.s(R.string.cant_put_back), vm.lostPress.value?.said)
        assertEquals(setOf(x), undoable)
        assertEquals(KEYS - x, screen)
    }

    @Test
    fun anUndoIsNotSaidToHaveFailedOnceItsSkipFailsToo() = phone {
        remove(x)
        val skip = sig("skipped")
        undo()
        answerSignal(sig("reset"), Fate.Lost)
        assertEquals(L.s(R.string.cant_put_back), vm.lostPress.value?.said)
        answerSignal(skip, Fate.Lost)
        assertEquals(KEYS, screen)
        assertNull("the class is back", vm.lostPress.value)
    }

    @Test
    fun aSkipFromANotificationOrAnotherDeviceIsOnlyInToday() = phone {
        notification(x)
        answerAll()
        srv.hears("skipped", y)
        polls(due = true, restart = true)
        answerAll()
        assertNull(said)
        assertEquals(setOf(x, y), undoable)
    }

    private fun undoneElsewhere(check: RealPhone.() -> Unit) = phone {
        remove(x)
        answerAll()
        assertEquals(x, said)
        srv.hears("reset", x)
        check()
        assertNull("the message still says it was removed", said)
        vm.undoSkip(x)
        assertNull(said)
    }

    @Test
    fun undoneElsewhereTheMessageGoesWithTheNextList() = undoneElsewhere {
        polls(due = true, restart = true)
        answerList(lists().single(), early = false, Fate.Taken)
        assertEquals(KEYS, screen)
        assertEquals("Today offers no Undo", emptySet<String>(), undoable)
    }

    @Test
    fun undoneElsewhereTheMessageGoesWithTheNextCard() = undoneElsewhere {
        polls(due = false, restart = true)
        answerCard(cards().single(), Fate.Taken)
        assertEquals("no list has come", KEYS - x, screen)
    }

    @Test
    fun undoneElsewhereAnEarlierSkipsUndoOnTheCardDoesNotKeepTheMessage() = phone {
        remove(y)
        answerAll()
        Thread.sleep(5)
        remove(x)
        answerAll()
        polls(due = false, restart = true)
        answerCard(cards().single(), Fate.Taken)
        assertEquals("nothing has changed", x, said)
        srv.hears("reset", x)
        polls(due = false, restart = true)
        answerCard(cards().single(), Fate.Taken)
        assertNull(said)
    }

    @Test
    fun withItsUndoGoneTheMessageGoesThoughTheClassIsStillOut() = phone {
        remove(x)
        answerAll()
        polls(due = true, restart = true)
        val list = JSONObject(srv.list().toString()).put("removed", JSONArray())
        lists().single().reply.complete(Reply(200, list.toString(), headers = srv.headers()))
        Net.settle()
        assertEquals(KEYS - x, screen)
        assertNull(said)
    }

    @Test
    fun whatWasAskedBeforeTheSkipWasTakenDoesNotEndItsMessage() = phone {
        polls(due = true, restart = true)
        val (list, card) = lists().single() to cards().single()
        val asked = srv.card()
        fun FakeConn.says(json: JSONObject) {
            reply.complete(Reply(200, json.toString(), headers = srv.headers()))
            Net.settle()
        }
        remove(x)
        press(CardAction("back", "", "day"))
        answerSignal(sig("skipped"), Fate.Taken)
        assertEquals(x, said)
        signals().single().says(asked)
        assertEquals("another press's card", x, said)
        list.says(list.snapshot!!)
        card.says(asked)
        assertEquals("a list and a card", x, said)
        answerAll()
        assertEquals(listOf(x, setOf(x)), listOf(said, undoable))
    }

    @Test
    fun withNoListTheCardsSkipIsSaidByItsShortNameAndItsFailedUndoToo() {
        for (fate in listOf(Fate.Taken, Fate.Lost)) phone {
            close(vm)
            answerAll()
            prefs.values.keys.filter { it.startsWith("day") && it != "day-asks" }.forEach(prefs.values::remove)
            start()
            cards().forEach { answerCard(it, Fate.Taken) }
            assertNull("no list yet", vm.state.value.day)
            onCard("skipped")
            answerSignal(sig("skipped"), fate)
            if (fate == Fate.Lost) {
                assertNull(said)
                assertEquals(L.s(R.string.cant_remove), vm.lostPress.value?.said)
                return@phone
            }
            assertEquals(listOf(x, false), listOf(said, " @ " in vm.skipped.value!!.name))
            vm.undoSkip(x)
            Net.settle()
            assertNull("the message goes with its Undo", said)
            answerSignal(sig("reset"), Fate.Lost)
            assertEquals(L.s(R.string.cant_put_back), vm.lostPress.value?.said)
            assertNull(vm.state.value.error)
        }
    }
}
