package sh.rcn.terminus

import java.io.File
import java.security.ProviderException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class TokenRoomTest {
    private var asked = 0

    private fun ask(free: Long, key: () -> Unit = {}) = runBlocking {
        TokenRoom({ free }, key).before {
            asked++
            "token"
        }
    }

    @Test
    fun withNoSpaceLeftNothingIsAsked() {
        assertTrue(assertThrows(TokenNotKept::class.java) { ask(free = 0) }.full)
        assertEquals(0, asked)
    }

    @Test
    fun aKeyThatCannotBeMadeMeansNothingIsAsked() {
        val e = assertThrows(TokenNotKept::class.java) { ask(free = 1L shl 30) { throw ProviderException("no") } }
        assertFalse(e.full)
        assertEquals(0, asked)
    }

    @Test
    fun withRoomTheKeyIsMadeBeforeTheServerIsAsked() {
        var askedAtKey = -1
        assertEquals("token", ask(free = 1L shl 30) { askedAtKey = asked })
        assertEquals(0, askedAtKey)
        assertEquals(1, asked)
    }

    @Test
    fun everyRequestThatEndsInATokenChecksForRoomFirst() {
        val source =
            listOf("AccountViewModel", "MainViewModel").joinToString("\n") { File("src/main/java/sh/rcn/terminus/ui/$it.kt").readText() }
        for (call in listOf("anon", "pair", "signInStart", "signInCode", "signInPoll", "merge")) {
            val every = Regex("""\b[Aa]pi\([^()]*\)\.$call\(""").findAll(source).count()
            val checked = Regex("""tokenRoom\.before \{ [Aa]pi\([^()]*\)\.$call\(""").findAll(source).count()
            val cleanup = if (call == "merge") 1 else 0
            assertEquals(call, 1 + cleanup, every)
            assertEquals(call, 1, checked)
        }
    }
}
