package sh.rcn.terminus.phone

import android.content.ContextWrapper
import android.content.res.Configuration
import android.content.res.Resources
import androidx.glance.appwidget.action.actionRunCallback
import java.io.File
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.Destinations
import sh.rcn.terminus.L
import sh.rcn.terminus.NextAnswer
import sh.rcn.terminus.OfflineDay
import sh.rcn.terminus.R
import sh.rcn.terminus.TestStrings
import sh.rcn.terminus.ui.Phase
import sh.rcn.terminus.widget.BarLayout
import sh.rcn.terminus.widget.DayLayout
import sh.rcn.terminus.widget.Face
import sh.rcn.terminus.widget.Line
import sh.rcn.terminus.widget.Mode
import sh.rcn.terminus.widget.RefreshAction
import sh.rcn.terminus.widget.Scene
import sh.rcn.terminus.widget.SquareLayout
import sh.rcn.terminus.widget.SquareNote
import sh.rcn.terminus.widget.TextRoom
import sh.rcn.terminus.widget.TripLayout
import sh.rcn.terminus.widget.UPDATING
import sh.rcn.terminus.widget.WidgetLook
import sh.rcn.terminus.widget.WidgetShape
import sh.rcn.terminus.widget.barNote
import sh.rcn.terminus.widget.headWithNote

class NextBusWidgetDrawnTest {
    private class Sized(private val scale: Float) : ContextWrapper(App()) {
        @Suppress("DEPRECATION")
        override fun getResources() =
            object : Resources(null, null, null) {
                override fun getConfiguration() = Configuration().apply { fontScale = scale }
            }
    }

    private val look = WidgetLook(Phase.entries.first(), dark = false)
    private val languages = listOf("values" to "", "values-zh" to "zh")
    private val longStop = "Coll of Design & Engrg"

    private val bars = listOf(220f to 50f, 276f to 51f, 300f to 60f, 373f to 100f, 412f to 129f)
    private val squares = listOf(130f to 130f, 146f to 178f, 160f to 160f, 178f to 300f, 219f to 140f)
    private val trips = listOf(220f to 130f, 276f to 158f, 300f to 178f, 373f to 220f)
    private val days = listOf(250f to 290f, 373f to 420f)
    private val sizes = bars + squares + trips + days

    @After fun english() = TestStrings.install()

    private fun fixture(name: String, folder: String) =
        NextAnswer.parse(JSONObject(File(File("../../../fixtures/answers", folder), "$name.json").readText()))

    private fun NextAnswer.withLongNames(): NextAnswer {
        val journey = card?.journey ?: return this
        val bus = journey.bus?.copy(svc = "151", stop = longStop, paid = true) ?: return this
        return copy(card = card.copy(journey = journey.copy(bus = bus, toStop = longStop)))
    }

    private fun scene(face: Face, a: NextAnswer?, chips: Boolean, button: Boolean = true) =
        Scene(
            look = look,
            face = face,
            answer = a,
            refresh = if (button) actionRunCallback<RefreshAction>() else null,
            chips = if (chips) listOf(Mode.Timetable, Mode.Nearby) else emptyList(),
            showing = Mode.Timetable,
            chipAction = { actionRunCallback<RefreshAction>() },
            day = { null },
            dayOld = { false },
            backdrop = { _, _ -> },
        )

    private fun drawn(s: Scene, w: Float, h: Float, font: Float): List<String> =
        drawnWords(Sized(font), font) {
            when (WidgetShape.of(w, h)) {
                WidgetShape.BAR -> BarLayout(s, w, h)
                WidgetShape.SQUARE -> SquareLayout(s, w, h)
                WidgetShape.TRIP -> TripLayout(s, w, h)
                WidgetShape.DAY -> DayLayout(s, w, h)
            }
        }

    private fun face(a: NextAnswer, error: String?, now: Long, mode: Mode = Mode.Timetable) =
        Face.of(true, mode, a, error, null, now) { "9:00" }

    private val answers =
        listOf("class-bus", "place", "class-walk", "assumed-riding", "arrived", "rest", "free", "home-reached", "class-late")

    @Test
    fun everyNextBusWidgetSaysWhenItsTimesAreOldOrARefreshFailed() {
        val missing = mutableListOf<String>()
        for ((words, folder) in languages) {
            TestStrings.install(words)
            val states =
                listOf(
                    "old" to null to L.s(R.string.nearby_old_short),
                    "failed" to L.s(R.string.offline) to L.s(R.string.offline),
                    "failed, long" to L.s(R.string.unexpected_answer) to null,
                    "updating" to UPDATING to L.s(R.string.updating),
                )
            for (name in answers) for (long in listOf(false, true)) {
                val a = fixture(name, folder).let { if (long) it.withLongNames() else it }
                val stale = a.card!!.staleAtMs!!
                for ((w, h) in sizes) for (font in listOf(0.85f, 1f, 1.3f, 2f)) for (chips in listOf(false, true)) {
                    if (chips && h < 130f) continue
                    fun text(error: String?, now: Long) = drawn(scene(face(a, error, now), a, chips), w, h, font)
                    for ((state, said) in states) {
                        val text = text(state.second, if (state.first == "old") stale else stale - 1)
                        val any = said?.let(::listOf) ?: listOf(L.s(R.string.unexpected_answer), L.s(R.string.couldnt_load))
                        if (text.none { t -> any.any { it in t } })
                            missing += "$name, ${state.first}, $w x $h at $font, chips=$chips, $words: $text"
                    }
                    val calm = text(null, stale - 1)
                    val warnings = states.mapNotNull { it.second } + L.s(R.string.couldnt_load)
                    assertTrue("$name, $w x $h: $calm", calm.none { t -> warnings.any { it in t } })
                }
            }
        }
        assertEquals("${missing.size} say nothing", "", missing.take(20).joinToString("\n"))
    }

    @Test
    fun aWarningKeepsTheTimeToLeaveAndTheBus() {
        for ((words, folder) in languages) {
            TestStrings.install(words)
            val a = fixture("class-bus", folder)
            val now = a.card!!.staleAtMs!! - 1
            for ((w, h) in sizes) for (chips in listOf(false, true)) {
                if (chips && h < 130f) continue
                val calm = drawn(scene(face(a, null, now), a, chips), w, h, 1f)
                val text = drawn(scene(face(a, L.s(R.string.offline), now), a, chips), w, h, 1f)
                assertTrue("$w x $h: $text", text.any { "09:36" in it })
                assertEquals("$w x $h: $text", "R2" in calm, "R2" in text)
                assertEquals("$w x $h: $text", calm.any { "PGP" in it }, text.any { "PGP" in it })
            }
        }
    }

    @Test
    fun theDayPlanShownOfflineSaysSoInEveryShape() {
        for ((words, _) in languages) {
            TestStrings.install(words)
            val face =
                Face(
                    "${L.s(R.string.offline)} · GEA1000",
                    "Leave by 09:36",
                    sub = "D2 from PGP",
                    notes = listOf(L.s(R.string.offline)),
                    headSaysIt = true,
                )
            for ((w, h) in sizes) for (font in listOf(1f, 2f)) {
                val text = drawn(scene(face, null, chips = false), w, h, font)
                assertEquals("$w x $h at $font: $text", 1, text.count { L.s(R.string.offline) in it })
            }
        }
    }

    private fun TextRoom.wide(row: List<Line>) = row.map { wide(it.text, it.sp, it.bold) }.sum()

    @Test
    fun aWarningIsNeverCut() {
        for ((words, folder) in languages) {
            TestStrings.install(words)
            val a = fixture("class-bus", folder).withLongNames()
            val stale = a.card!!.staleAtMs!!
            val faces =
                listOf(
                    face(a, null, stale),
                    face(a, L.s(R.string.offline), stale - 1),
                    face(a, L.s(R.string.unexpected_answer), stale - 1),
                    face(a, UPDATING, stale - 1),
                )
            for (font in listOf(0.85f, 1f, 1.3f, 2f)) {
                val room = estimatedRoom(font)
                for (f in faces) for (width in 86..420 step 7) {
                    val at = "${f.notes}, $width at $font, $words"
                    val across = width.toFloat()
                    val bar = barNote(room, f, across)
                    assertTrue("$at: $bar", room.wide(bar) <= across)
                    headWithNote(room, f, f.heading, across, 36f)?.let { rows ->
                        assertTrue("$at: $rows", rows.all { row -> row.any { it.canCut } || room.wide(row) <= across })
                        assertTrue("$at: $rows", rows.map { room.tall(it[0].sp) }.sum() <= 36f)
                        assertTrue("$at: $rows", rows.last().last().text in f.notes)
                    }
                    for (under in listOf(0f, 40f)) for (foot in listOf(null, f.leg)) {
                        when (val note = SquareNote.of(room, f, f.bigLabel, across, 36f, under, foot)) {
                            is SquareNote.Under -> assertTrue(at, room.holds(note.line.text, note.line.sp, across))
                            is SquareNote.Head ->
                                assertTrue(at, note.rows.all { row -> row.any { it.canCut } || room.wide(row) <= across - 36f })
                            is SquareNote.Foot -> assertTrue(at, room.holds(note.line.text, note.line.sp, across))
                        }
                    }
                }
            }
        }
    }

    @Test
    fun aWarningCostsTheArrivalThenTheStopNeverItself() {
        TestStrings.install()
        val a = fixture("class-bus", "")
        fun bar(w: Float, error: String?) = drawn(scene(face(a, error, a.card!!.staleAtMs!! - 1), a, chips = false), w, 100f, 1f)
        assertEquals(listOf("from PGP ~09:42 → UTown ~09:51 · ", "Offline"), bar(412f, "Offline").takeLast(2))
        assertEquals(listOf("PGP ~09:42 · ", "Offline"), bar(276f, "Offline").takeLast(2))
        assertEquals("Unexpected response from terminus", bar(412f, "Unexpected response from terminus").last())
        assertEquals("from PGP ~09:42 → UTown ~09:51", bar(276f, null).last())
    }

    @Test
    fun aPlaceSaysItTooAndADayPlanKeepsItsPill() {
        TestStrings.install()
        val a = fixture("class-bus", "")
        val com3 = Mode.To(Destinations.Dest("stop:COM3", "COM 3"))
        val f = face(a, "Offline", a.card!!.staleAtMs!! - 1, com3)
        val text = drawn(scene(f, a, chips = true), 373f, 420f, 1f)
        assertTrue("$text", "Offline" in text && "Estimate" in text)
        assertEquals(null, OfflineDay.next(null, 0))
    }
}
