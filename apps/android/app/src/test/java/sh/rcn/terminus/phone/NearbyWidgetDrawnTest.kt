package sh.rcn.terminus.phone

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.text.EmittableText
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.BoardRow
import sh.rcn.terminus.L
import sh.rcn.terminus.NearHome
import sh.rcn.terminus.NearbyReply
import sh.rcn.terminus.NearbyStop
import sh.rcn.terminus.OffHours
import sh.rcn.terminus.R
import sh.rcn.terminus.Starts
import sh.rcn.terminus.TestStrings
import sh.rcn.terminus.ui.Phase
import sh.rcn.terminus.widget.Mode
import sh.rcn.terminus.widget.NearbyControls
import sh.rcn.terminus.widget.NearbyLayout
import sh.rcn.terminus.widget.NearbyPair
import sh.rcn.terminus.widget.NearbyRefreshAction
import sh.rcn.terminus.widget.NearbyView
import sh.rcn.terminus.widget.UPDATING
import sh.rcn.terminus.widget.WidgetLook
import sh.rcn.terminus.widget.firstLabels
import sh.rcn.terminus.widget.nearbySpoken
import sh.rcn.terminus.widget.shortClock

internal fun drawnWords(phone: Context, font: Float, widget: @Composable () -> Unit): List<String> =
    drawnTexts(phone, font, widget).map { it.text }

private fun drawnTexts(phone: Context, font: Float, widget: @Composable () -> Unit): List<EmittableText> =
    drawnBy(phone, font, widget).texts

class NearbyWidgetDrawnTest {
    init {
        TestStrings.install()
    }

    private val phone = App()
    private val now = System.currentTimeMillis()
    private val look = WidgetLook(Phase.entries.first(), dark = false)

    private fun words(font: Float, widget: @Composable () -> Unit) = drawnWords(phone, font, widget)

    private fun view(home: Boolean, ageS: Int, error: String?, rows: List<BoardRow>): NearbyView {
        val stop = NearbyStop("PGPR", "PGP Foyer", null, true, rows, longName = "Prince George's Park Foyer")
        val from = NearHome("Near home", "", "").takeIf { home }
        val beside = NearbyStop("PGP", "PGP", null, true, rows)
        return NearbyView.of(true, NearbyReply(listOf(stop, beside), from), null, now - ageS * 1000L, error, 0, now)
    }

    private fun live(svc: String) = BoardRow(svc, 900, "live", towards = listOf("University Hall"))

    private val withButtons =
        NearbyControls(null, null, listOf(Mode.Timetable, Mode.Nearby), Mode.Nearby) { actionRunCallback<NearbyRefreshAction>() }

    private val shapes: Map<String, @Composable (NearbyView) -> Unit> =
        listOf(130f to 102f, 373f to 100f, 160f to 200f, 320f to 200f).associate { (w, h) ->
            "$w x $h" to @Composable { v: NearbyView -> NearbyLayout(look, w, h, v, NearbyControls(null, null)) { _, _ -> } }
        } +
            ("with buttons" to @Composable { v: NearbyView -> NearbyLayout(look, 280f, 200f, v, withButtons) { _, _ -> } }) +
            ("combined" to @Composable { v: NearbyView -> NearbyPair(v, 300f, look.ground, now) })

    @Test
    fun everyNearbyWidgetSaysWhenItsTimesAreOldOrARefreshFailed() {
        val states = mapOf("Times may be old" to (300 to null), "Offline" to (0 to "Offline"), "Updating…" to (0 to UPDATING))
        for ((shape, widget) in shapes) for (font in listOf(0.85f, 1f, 2f)) for (home in listOf(false, true)) {
            val rows = listOf(live("D2"), live("A2"))
            for ((said, state) in states) {
                val text = words(font) { widget(view(home, state.first, state.second, rows)) }
                val at = "$said, home=$home, $shape at $font: $text"
                assertTrue(at, text.any { it.startsWith(said) })
                assertEquals(at, home, text.any { it.startsWith("Near home") })
                val hasRoom = shape != "combined" || !home || font <= 1f
                if (shape in listOf("combined", "with buttons") && hasRoom) assertTrue(at, text.any { "PGP Foyer" in it || "George" in it })
            }
            val text = words(font) { widget(view(home, 0, null, rows)) }
            assertTrue("$shape: $text", states.keys.none { said -> text.any { said in it } })
            assertEquals("$shape: $text", home, text.any { "Near home" in it })
        }
    }

    @Test
    fun aNearbyWidgetSpeaksTheStopTheBusesAndTheNoteItDraws() {
        for ((language, isOld) in mapOf("values" to "are old", "values-zh" to "已过时")) {
            TestStrings.install(language)
            val old = L.s(R.string.nearby_old_short) to isOld
            val updating = L.s(R.string.updating)
            for (home in listOf(false, true)) for (rows in listOf(listOf(live("D2"), live("A2")), emptyList())) {
                for ((state, notes) in
                    mapOf((0 to null) to null, (300 to null) to old, (0 to "Offline") to ("Offline" to "Offline")) +
                        mapOf((0 to UPDATING) to (updating to updating.trimEnd('…')))) {
                    val v = view(home, state.first, state.second, rows)
                    val drawn = words(1f) { NearbyLayout(look, 320f, 200f, v, NearbyControls(null, null)) { _, _ -> } }
                    val said = nearbySpoken(phone, v, now)
                    val at = "$language, home=$home, $notes, ${rows.size} buses: $said, drawn $drawn"
                    assertTrue(at, drawn.any { "PGP Foyer" in it || "Park Foyer" in it } && "PGP Foyer" in said)
                    for (svc in rows.map { it.svc }) assertTrue(at, drawn.any { it == svc } && svc in said)
                    for ((shown, heard) in listOf(old, "Offline" to "Offline", updating to updating.trimEnd('…'))) {
                        assertEquals(at, notes?.first == shown, drawn.any { shown in it })
                        assertEquals(at, notes?.first == shown, heard in said)
                    }
                }
            }
        }
        TestStrings.install()
    }

    @Test
    fun aHomeWidgetWithNoBusesIsFittedToo() {
        for ((shape, widget) in shapes) {
            if (shape == "combined") continue
            val text = words(1f) { widget(view(home = true, 300, null, emptyList())) }
            assertTrue("$shape: $text", text.any { it.startsWith("Near home") } && text.any { it.startsWith("Times may be old") })
        }
    }

    @Test
    fun aBoardWithNoBusesSaysWhenTheNewestRefreshFailed() {
        for ((shape, widget) in shapes) for (home in listOf(false, true)) for (age in listOf(0, 300)) {
            if (shape == "combined") continue
            val v = view(home, age, "Offline", emptyList())
            val text = words(1f) { widget(v) }
            val at = "$shape, home=$home, $age s old: $text"
            assertTrue(at, text.any { "Offline" in it })
            assertEquals(at, home, text.any { it.startsWith("Near home") })
            if (age == 0) assertTrue(at, text.any { "No buses due" in it })
            assertTrue(at, "Offline" in nearbySpoken(phone, v, now))
        }
    }

    private val failures =
        mapOf(
            "values" to listOf("Offline", "Something went wrong.", "Unexpected response from terminus"),
            "values-zh" to listOf("离线", "出了点问题。", "terminus 返回了无法识别的内容"),
        )

    private fun eachSmall(check: (at: String, w: Float, h: Float, font: Float, error: String, age: Int) -> Unit) {
        for ((language, errors) in failures) {
            TestStrings.install(language)
            for ((w, h) in
                listOf(
                    110f to 50f,
                    110f to 102f,
                    130f to 102f,
                    160f to 102f,
                    200f to 70f,
                    220f to 50f,
                    276f to 51f,
                    373f to 100f,
                )) for (font in listOf(1f, 1.3f, 2f)) for (error in errors) for (age in listOf(0, 300)) {
                check("$error, $w x $h at $font, $age s old", w, h, font, error, age)
            }
        }
        TestStrings.install()
    }

    @Test
    fun aSmallWidgetWithNoBusesNeverCutsItsWarning() {
        val cut = mutableListOf<String>()
        eachSmall { at, w, h, font, error, age ->
            val room = estimatedRoom(font)
            val isBar = w >= 220f
            val (across, tall) = if (isBar) w - 58f to h else w - 24f to h - 8f
            val v = view(home = false, age, error, emptyList())
            val texts = drawnTexts(phone, font) { NearbyLayout(look, w, h, v, NearbyControls(null, null)) { _, _ -> } }
            fun holds(text: String, e: EmittableText) =
                room.holds(text, e.style!!.fontSize!!.value, across * if (e.maxLines > 1) e.maxLines * 0.85f else 1f)
            val warning = texts.single { error in it.text || L.s(R.string.couldnt_load) in it.text }
            val isWhole = holds(warning.text, warning) && texts.map { room.tall(it.style!!.fontSize!!.value) * it.maxLines }.sum() <= tall
            if (!isWhole) cut += "$at: ${texts.map { it.text }}"
        }
        assertEquals("${cut.size} cut", "", cut.joinToString("\n"))
    }

    @Test
    fun aSmallWidgetWithNoBusesGivesUpTheLongWordingThenNoBusesDue() {
        fun said(w: Float, h: Float, font: Float) =
            words(font) {
                    NearbyLayout(look, w, h, view(home = false, 0, "Something went wrong.", emptyList()), NearbyControls(null, null))
                }
                .last()
        assertEquals("No buses due · Something went wrong.", said(373f, 100f, 1f))
        assertEquals("No buses due · Couldn't load", said(130f, 102f, 1f))
        assertEquals("Couldn't load", said(110f, 50f, 1f))
    }

    private val day = 86_400_000L

    private fun start(svc: String, at: Long) =
        BoardRow(svc, null, "ended", towards = listOf("University Hall"), running = false, resumesAtMs = at)

    private fun night(available: Boolean, vararg rows: BoardRow): NearbyView {
        val stops = listOf("PGPR", "PGP").map { NearbyStop(it, it, null, available, rows.toList()) }
        return NearbyView.of(true, NearbyReply(stops, null), null, now, null, 0, now)
    }

    @Test
    fun everyWidgetNamesTheDayAServiceStarts() {
        val sides =
            mapOf<String, @Composable (NearbyView) -> Unit>(
                "two columns" to { v -> NearbyLayout(look, 387f, 212f, v, NearbyControls(null, null)) { _, _ -> } }
            )
        for ((shape, widget) in shapes + sides) for (font in listOf(0.85f, 1f, 2f)) {
            val rows = arrayOf(start("D1", now + day))
            val at = "$shape at $font"
            val open = words(font) { widget(night(true, *rows)) }
            val days = firstLabels(night(true, *rows).buses(now)[0], now)
            assertTrue("$at: $open", open.any { it.trim() in days })
            assertTrue("$at: $open", "No live data" !in open.joinToString())
            val down = words(font) { widget(night(false, *rows)) }
            assertTrue("$at: $down", down.any { it.trim() in days } && "No live data" in down.joinToString())
        }
    }

    private val sizes =
        listOf(
                110f to 50f,
                110f to 102f,
                130f to 102f,
                160f to 102f,
                200f to 70f,
                220f to 50f,
                276f to 51f,
                373f to 100f,
                160f to 200f,
                320f to 200f,
                387f to 212f,
                412f to 400f,
            )
            .associate { (w, h) ->
                "$w x $h" to @Composable { v: NearbyView -> NearbyLayout(look, w, h, v, NearbyControls(null, null)) { _, _ -> } }
            }

    @Test
    fun everyWidgetShowsTheStartItsDayAndTheNoteTogether() {
        val missing = mutableListOf<String>()
        for (language in listOf("values", "values-zh")) {
            TestStrings.install(language)
            val failed = listOf("Offline", L.s(R.string.couldnt_load))
            for ((shape, widget) in shapes + sizes) for (font in listOf(0.85f, 1f, 1.3f, 2f)) for (home in listOf(false, true)) {
                for ((error, notes) in mapOf("Offline" to failed, UPDATING to listOf(L.s(R.string.updating)))) {
                    val v = view(home, 300, error, listOf(start("D1", now + day), start("A2", now + 3 * day)))
                    val first = v.buses(now)[0]
                    val text = words(font) { widget(v) }
                    val said = nearbySpoken(phone, v, now)
                    val at = "$language, $shape at $font, home=$home, $error: $text, $said"
                    if (text.none { it.trim() in firstLabels(first, now) }) missing += "day: $at"
                    if (text.none { shortClock(phone, first.atMs) in it }) missing += "time: $at"
                    if (text.none { t -> notes.any { it in t } }) missing += "note: $at"
                    if (firstLabels(first, now)[0] !in said || notes.none { it.trimEnd('…') in said }) missing += "spoken: $at"
                }
            }
        }
        TestStrings.install()
        assertEquals("${missing.size} missing", "", missing.joinToString("\n"))
    }

    @Test
    fun aBoardThatClosedWithoutAConnectionShowsItsNextStartsWithTheNote() {
        val closed = live("D2").copy(etaS = 60, offHours = listOf(OffHours(now - 60_000, now + day)))
        for ((shape, widget) in shapes + sizes) for (font in listOf(1f, 2f)) {
            val v = view(home = false, 3_600, "Offline", listOf(closed))
            val text = words(font) { widget(v) }
            assertTrue("$shape at $font: $text", text.any { it.trim() in firstLabels(v.buses(now)[0], now) })
            assertTrue("$shape at $font: $text", text.any { "Offline" in it || "Couldn't load" in it })
        }
    }

    @Test
    fun everyWidgetSaysWhenLiveDataIsMissingForSomeServices() {
        val note = "No live data for some services"
        val starts = Starts("Service starts", emptyList(), note)
        val stops = listOf("PGPR", "PGP").map { NearbyStop(it, it, null, true, listOf(start("D1", now + day)), starts = starts) }
        val partly = NearbyView.of(true, NearbyReply(stops, null), null, now, null, 0, now)
        for ((shape, widget) in shapes) for (font in listOf(0.85f, 1f, 2f)) {
            val said = words(font) { widget(partly) }.joinToString()
            assertTrue("$shape at $font: $said", "No live data" in said)
        }
        val spoken = nearbySpoken(phone, partly, now)
        assertTrue(spoken, note in spoken && "No buses now" !in spoken)
    }

    @Test
    fun theStartsAreSpokenByDayWithoutSayingServiceHasEndedWhenTheFeedIsDown() {
        val rows = arrayOf(start("D1", now + day), start("D2", now + day), start("P", now + 3 * day))
        val v = night(true, *rows)
        val (tomorrow, later) = v.buses(now).let { b -> firstLabels(b[0], now)[0] to firstLabels(b[2], now)[0] }
        val clock = shortClock(phone, now + day)
        assertEquals("Starts tomorrow", tomorrow)
        assertEquals(
            "Buses near you. At PGPR: No buses now. $tomorrow: D1 $clock, D2 $clock. $later: P $clock.",
            nearbySpoken(phone, v, now),
        )
        assertTrue("No live data. $tomorrow: D1" in nearbySpoken(phone, night(false, *rows), now))
        val unknown = BoardRow("D1", null, "unknown")
        assertEquals("Buses near you. At PGPR: No live data.", nearbySpoken(phone, night(false, unknown, start("P", now + day)), now))
    }

    @Test
    fun aBusEndingHereSaysSoInEveryWidgetThatNamesAPlaceOrHasTheRoom() {
        val ending = live("K").copy(towards = listOf("UTown", "COM 3"), ends = true)
        for ((w, h) in listOf(130f to 102f, 373f to 100f, 160f to 200f, 320f to 200f, 387f to 212f)) {
            val text =
                words(1f) { NearbyLayout(look, w, h, view(home = false, 0, null, listOf(ending)), NearbyControls(null, null)) { _, _ -> } }
            assertTrue("$w x $h: $text", "Ends here" in text && text.none { "UTown" in it })
        }
        val v = view(home = false, 0, null, listOf(ending))
        for ((shape, widget) in shapes) assertTrue(shape, words(1f) { widget(v) }.none { "UTown" in it })
        assertTrue("Ends here" in nearbySpoken(phone, v, now))
    }
}
