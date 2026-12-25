package sh.rcn.terminus

import java.net.SocketException
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NamesAsKeptTest {
    private val tram = "\uD83D\uDE8B"
    private val lead = tram.take(1)
    private val trail = tram.takeLast(1)

    private fun x(n: Int) = "x".repeat(n)

    private fun profile(field: String, vararg row: Pair<String, Any>) =
        JSONObject().put(field, JSONArray().put(JSONObject(mapOf("label" to "Lab", "to" to "COM3", *row))))

    private fun kept(field: String, name: String, sent: String, kept: String) =
        isSaved(profile(field, name to sent), profile(field, name to kept), "2026-10-07")

    private fun assertKept(sent: String, kept: String) {
        for (field in listOf("trips", "manual")) assertTrue("$field venue '$sent' as '$kept'", kept(field, "venue", sent, kept))
    }

    @Test
    fun aVenueIsCutAtFortyUnitsWithoutHalfACharacter() {
        for (n in 36..42) {
            val whole = if (n <= 38) x(n) + tram else x(minOf(n, 40))
            assertKept(x(n) + tram, whole)
            assertKept(x(n) + tram + "Y", if (n <= 37) whole + "Y" else whole)
        }
        assertKept(x(37) + tram + tram, x(37) + tram)
        assertFalse("a venue that lost its last character", kept("manual", "venue", x(38) + tram, x(38)))
        assertFalse("a venue the server never got", kept("manual", "venue", "LT1", ""))
    }

    @Test
    fun aHalfWithoutItsOtherHalfIsDropped() {
        for ((sent, kept) in
            listOf(
                "Lab$lead  2" to "Lab 2",
                "Lab $lead 2$tram" to "Lab 2$tram",
                "Hall$trail 4" to "Hall 4",
                "${lead}Gym" to "Gym",
                "Gym$lead" to "Gym",
                "$trail$lead" to "",
                "$lead$tram" to tram,
                "$tram$trail" to tram,
                "$tram$tram" to "$tram$tram",
            )) {
            assertKept(sent, kept)
            for (field in listOf("trips", "manual", "places", "once")) assertTrue("$field '$sent'", kept(field, "label", sent, kept))
        }
    }

    @Test
    fun aRunOfAnyWhiteSpaceOrControlIsOneSpace() {
        val gaps = (0x00..0x20) + listOf(0x7F, 0xA0, 0x1680) + (0x2000..0x200A) + listOf(0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF)
        for (unit in (0..0xFFFF) - (0xD800..0xDFFF)) {
            val c = unit.toChar()
            val asGap = kept("places", "label", "$c${c}A$c ${c}B$c", "A B")
            assertEquals("U+%04X".format(unit), unit in gaps, asGap)
        }
    }

    @Test
    fun aNameIsNeverCut() {
        for (field in listOf("trips", "manual", "places", "once")) {
            assertTrue(kept(field, "label", x(39) + tram, x(39) + tram))
            assertFalse(field, kept(field, "label", x(41), x(40)))
        }
        for (field in listOf("places", "once")) assertFalse("no venue there: $field", kept(field, "venue", x(41), x(40)))
    }

    @Test
    fun aSaveWhoseVenueWasCutThroughACharacterIsSavedThoughItsReplyWasLost() {
        val base = """{"homeWalkMin":5,"manual":[{"label":"Lab","to":"COM3","venue":"${x(39)}$tram"}]}"""
        val saved = runBlocking {
            saveChanges(
                ProfileDoc(JSONObject(base)),
                "\"1\"",
                listOf { it.homeWalkMin = 6 },
                load = { Tagged(JSONObject(base.replace(tram, "")).put("homeWalkMin", 6), "\"2\"") },
                save = { _, _ -> throw SocketException("reset") },
            )
        }
        assertEquals(6 to "\"2\"", saved.doc.homeWalkMin to saved.version)
    }
}
