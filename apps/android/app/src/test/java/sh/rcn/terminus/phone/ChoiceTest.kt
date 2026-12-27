package sh.rcn.terminus.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test
import sh.rcn.terminus.Suggestion
import sh.rcn.terminus.TestStrings

class ChoiceTest {
    private val earlier = Suggestion("earlier:4:600:UTOWN", "Leave one bus earlier?", "Leave earlier", "No thanks")

    private fun RealPhone.chooses(accept: Boolean): FakeConn {
        vm.choose(earlier, accept)
        Net.settle()
        return Net.open().single { it.path == "/api/me/choice" }
    }

    private fun RealPhone.answer(c: FakeConn, reply: Reply) {
        c.reply.complete(reply)
        Net.settle()
    }

    private fun says(p: RealPhone) = p.vm.state.value.error

    @Test
    fun aChoiceMadeOfflineSaysItWasNotSavedInTheAppsOwnWords() {
        Net.install()
        for (dir in listOf("values", "values-zh")) {
            TestStrings.install(dir)
            val p = RealPhone()
            try {
                for (accept in listOf(true, false)) {
                    val asked = p.chooses(accept)
                    assertEquals(if (accept) "accept" else "dismiss", asked.body.getString("choice"))
                    p.answer(asked, Reply(0, "", lost = true))
                    assertEquals(TestStrings.read(dir).getValue("cant_save"), says(p))
                    assertFalse("the buttons work again", p.vm.state.value.signalling)
                }
            } finally {
                close(p.vm)
                TestStrings.install()
            }
        }
    }

    @Test
    fun aChoiceTheServerRefusesSaysTheServersWords() {
        val p = RealPhone()
        p.answer(p.chooses(accept = true), Reply(409, """{"error":"that suggestion has gone"}"""))
        assertEquals("That suggestion has gone.", says(p))
        close(p.vm)
    }

    @Test
    fun aChoiceAnsweredWithSomethingUnreadableSaysSo() {
        val p = RealPhone()
        p.answer(p.chooses(accept = true), Reply(200, "{"))
        assertEquals(TestStrings.read("values").getValue("unexpected_answer"), says(p))
        close(p.vm)
    }

    @Test
    fun aChoiceSavedDropsTheCardAskedForBeforeIt() {
        for (accept in listOf(true, false)) {
            val p = RealPhone()
            p.polls(due = false)
            val before = p.cards().single()
            p.answer(p.chooses(accept), Reply(200, """{"choices":[]}"""))
            assertEquals("the card is asked for again", 1, p.cards().count { it !== before })
            assertFalse("the card asked for before is dropped", before in p.cards())
            p.answerAll()
            assertFalse(p.vm.state.value.loading)
            close(p.vm)
        }
    }

    @Test
    fun aChoiceSavedSaysNothing() {
        val p = RealPhone()
        p.answer(p.chooses(accept = false), Reply(200, """{"choices":[]}"""))
        p.answerAll()
        assertNull(says(p))
        close(p.vm)
    }
}
