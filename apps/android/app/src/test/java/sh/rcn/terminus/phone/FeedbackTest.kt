package sh.rcn.terminus.phone

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.contactLine
import sh.rcn.terminus.ui.AccountViewModel

class FeedbackTest {
    private val p = RealPhone()
    private val account = AccountViewModel(p.app).also { Net.settle() }

    @After
    fun over() {
        close(account)
        close(p.vm)
    }

    private fun sent() =
        Net.open()
            .single { it.path == "/api/me/feedback" }
            .also {
                it.reply.complete(Reply(201, """{"ok":true,"id":"1"}"""))
                Net.settle()
            }
            .body

    @Test
    fun aReportAndFeedbackCarryTheContactLineOnlyWhenThereIsOne() {
        p.vm.report("times-off", " late ", " @kentridge ", null, "4.0.0")
        Net.settle()
        val report = sent()
        assertEquals("@kentridge", report.getString("contact"))
        assertEquals("late", report.getString("note"))
        assertTrue(p.vm.state.value.reportSent)
        var done = false
        account.sendFeedback("Thanks", "  ") { done = true }
        Net.settle()
        assertFalse(sent().has("contact"))
        assertTrue(done)
    }

    @Test
    fun theContactLineIsOneLineOfAHundredCharacters() {
        assertEquals("@kent ridge", contactLine("\n@kent\r\n ridge"))
        assertEquals("a ", contactLine("a "))
        assertEquals("a".repeat(100), contactLine("a".repeat(150)))
        assertEquals("no half of an emoji", "a".repeat(99), contactLine("a".repeat(99) + "\uD83D\uDE8C"))
    }
}
