package sh.rcn.terminus

import java.io.File
import java.time.Instant
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.ui.NearbyText
import sh.rcn.terminus.widget.Face
import sh.rcn.terminus.widget.Mode

class KeptFrom312Test {
    init {
        TestStrings.install()
    }

    private val dir = listOf("../../../fixtures", "../../fixtures").map(::File).first { it.isDirectory }

    private fun kept(name: String) = JSONObject(File(dir, "kept-3.12/$name.json").readText())

    private fun ms(iso: String) = Instant.parse(iso).toEpochMilli()

    private val clock = { at: Long -> Instant.ofEpochMilli(at).atOffset(java.time.ZoneOffset.ofHours(8)).toLocalTime().toString() }

    private fun face(name: String, now: String, error: String? = null) =
        Face.of(true, Mode.Timetable, NextAnswer.parse(kept(name)), error, null, ms(now), clock)

    @Test
    fun aCardSavedBeforeTheUpdateKeepsItsWords() {
        val answer = NextAnswer.parse(kept("class-bus"))
        assertEquals("R2 · 09:06", answer.title)
        assertEquals("Next class · GEA1000 @ UTown", answer.card!!.heading)
        assertEquals(
            JourneyWords(
                title = "To GEA1000 @ UTown · starts 10:00",
                place = "GEA1000",
                by = "by ~09:36",
                walk = "5 min walk",
                ride = "10 min ride",
                arrive = "Arrive ~09:51 · 9 min early",
                arriveWhere = "at UTown",
                backup = "Or go now: R2 at 09:06 from PGP",
            ),
            answer.card.journey!!.text,
        )
    }

    @Test
    fun theWidgetDrawsASavedCardFreshThenOld() {
        val fresh = face("class-bus", "2026-08-27T01:05:00Z")
        assertEquals("To GEA1000 @ UTown · starts 10:00", fresh.heading)
        assertEquals("Leave by ~09:36", fresh.headline)
        assertEquals("Arrive ~09:51 · 9 min early", fresh.sub)
        val old = face("class-bus", "2026-08-27T01:30:00Z", error = "Offline")
        assertTrue(old.dim)
        assertEquals("GEA1000 @ UTown · starts 10:00", old.heading)
        val riding = NextAnswer.parse(kept("riding"))
        val over = Instant.ofEpochMilli(riding.card!!.staleAtMs!! + 1).toString()
        assertEquals(riding.card.title, face("riding", over).headline)
        assertEquals(riding.card.heading, face("riding", over).heading)
    }

    @Test
    fun todaysListSavedBeforeTheUpdateIsReadOffline() {
        val prefs = FakePrefs()
        prefs.edit().putString(Store.KEY_DAY, kept("day").toString()).apply()
        val day = prefs.keptDay()!!
        assertEquals(listOf("GEA1000 @ UTown", "Home, from UTown", "CS2030 @ COM4", "Home, from COM 3"), day.items.map { it.title })
        assertEquals("Leave by ~09:36 · R2 from PGP", day.items[0].line)
        val home = OfflineDay.lines(OfflineDay.next(day, ms("2026-08-27T07:30:00Z"))!!, clock)
        assertEquals(OfflineDay.Lines("15:00", "Home, from COM 3", null), home)
    }

    @Test
    fun nearbyStopsSavedBeforeTheUpdateSayWhereTheirBusesGo() {
        val rows = parseNearby(kept("nearby-list")).first { it.code == "PGPR" }.board
        assertEquals("via COM\u00a03", NearbyText.dest(rows.first { it.svc == "D2" }).text)
        assertTrue(rows.all { NearbyText.dest(it).text.isNotEmpty() })
    }
}
