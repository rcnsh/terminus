package sh.rcn.terminus.phone

import android.content.ContextWrapper
import android.content.res.Configuration
import android.content.res.Resources
import androidx.glance.appwidget.action.actionRunCallback
import java.io.File
import java.time.Instant
import java.time.ZoneId
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.L
import sh.rcn.terminus.NextAnswer
import sh.rcn.terminus.R
import sh.rcn.terminus.TestStrings
import sh.rcn.terminus.ui.Phase
import sh.rcn.terminus.widget.BarLayout
import sh.rcn.terminus.widget.DayLayout
import sh.rcn.terminus.widget.Face
import sh.rcn.terminus.widget.Mode
import sh.rcn.terminus.widget.RefreshAction
import sh.rcn.terminus.widget.Scene
import sh.rcn.terminus.widget.SquareLayout
import sh.rcn.terminus.widget.TripLayout
import sh.rcn.terminus.widget.UPDATING
import sh.rcn.terminus.widget.WidgetLook
import sh.rcn.terminus.widget.WidgetShape

class NextBusEveryAnswerTest {
    private class Sized(private val scale: Float) : ContextWrapper(App()) {
        @Suppress("DEPRECATION")
        override fun getResources() =
            object : Resources(null, null, null) {
                override fun getConfiguration() = Configuration().apply { fontScale = scale }
            }
    }

    private val look = WidgetLook(Phase.entries.first(), dark = false)
    private val languages = listOf("values" to "", "values-zh" to "zh")
    private val notAnswers = setOf("day.json", "day-needs-stop.json", "nearby-home.json", "nearby-list.json", "setup.json")

    @After fun english() = TestStrings.install()

    private fun answers(folder: String, change: (String) -> String): Map<String, NextAnswer> =
        File("../../../fixtures/answers", folder)
            .listFiles { f -> f.name.endsWith(".json") && f.name !in notAnswers }!!
            .sortedBy { it.name }
            .associate { it.nameWithoutExtension to NextAnswer.parse(JSONObject(change(it.readText()))) }

    private fun clock(ms: Long) = "%tR".format(Instant.ofEpochMilli(ms).atZone(ZoneId.of("Asia/Singapore")))

    private fun face(a: NextAnswer, now: Long, error: String? = null) = Face.of(true, Mode.Timetable, a, error, null, now, ::clock)

    private fun drawn(face: Face, a: NextAnswer, w: Float, h: Float, font: Float = 1f, chips: Boolean = false): Drawn {
        val s =
            Scene(
                look = look,
                face = face,
                answer = a,
                refresh = actionRunCallback<RefreshAction>(),
                chips = if (chips) listOf(Mode.Timetable, Mode.Nearby) else emptyList(),
                showing = Mode.Timetable,
                chipAction = { actionRunCallback<RefreshAction>() },
                day = { null },
                dayOld = { false },
                backdrop = { _, _ -> },
            )
        return drawnBy(Sized(font), font) {
            when (WidgetShape.of(w, h)) {
                WidgetShape.BAR -> BarLayout(s, w, h)
                WidgetShape.SQUARE -> SquareLayout(s, w, h)
                WidgetShape.TRIP -> TripLayout(s, w, h)
                WidgetShape.DAY -> DayLayout(s, w, h)
            }
        }
    }

    @Test
    fun aWarningIsInTheLateColourAndUpdatingIsNot() {
        TestStrings.install()
        val a = answers("") { it }.getValue("class-bus")
        for ((error, color) in listOf(L.s(R.string.offline) to look.sky.late, UPDATING to look.sky.muted)) {
            val f = face(a, a.card!!.staleAtMs!! - 1, error)
            for ((w, h) in listOf(373f to 100f, 160f to 160f, 373f to 220f, 373f to 420f)) {
                val note = drawn(f, a, w, h).texts.single { it.text in f.notes }
                assertEquals("$error, $w x $h", color, note.style!!.color)
            }
        }
    }

    @Test
    fun aWarningLeavesRoomForTheLivePill() {
        for ((words, folder) in languages) {
            TestStrings.install(words)
            val a = answers(folder) { it }.getValue("place")
            val f = face(a, a.card!!.staleAtMs!! - 1, UPDATING)
            for (w in 220..260 step 10) for (font in listOf(1.3f, 1.5f, 2f)) {
                val room = estimatedRoom(font)
                val drawn = drawn(f, a, w.toFloat(), 260f, font)
                val note = drawn.texts.single { it.text in f.notes }
                val pill = drawn.texts.single { f.pill!!.text in it.text }
                val across = room.wide(note.text, note.style!!.fontSize!!.value, false) + 6f + 16f + room.wide(pill.text, 11f, false)
                assertTrue("$w at $font, $words: $across", across <= w - 28f)
            }
        }
    }
}
