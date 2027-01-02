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
import sh.rcn.terminus.widget.BarFit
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
import sh.rcn.terminus.widget.badgeText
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

    private fun scene(face: Face, a: NextAnswer?, chips: Boolean, button: Boolean = true, sky: (Float) -> Unit = {}) =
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
            backdrop = { height, _ -> sky(height) },
        )

    private fun drawn(s: Scene, w: Float, h: Float, font: Float): List<String> = whole(s, w, h, font).words

    private fun Drawn.marksTheBusOf(face: Face): Boolean =
        face.leg?.svc?.let { badgeText(it, face.leg!!.paid) in words } == true && (icon(R.drawable.ic_warning) != null || "…" in words)

    private fun whole(s: Scene, w: Float, h: Float, font: Float): Drawn =
        drawnBy(Sized(font), font) {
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
                    fun text(error: String?, now: Long) = whole(scene(face(a, error, now), a, chips), w, h, font)
                    for ((state, said) in states) {
                        val text = text(state.second, if (state.first == "old") stale else stale - 1)
                        val any = said?.let(::listOf) ?: listOf(L.s(R.string.unexpected_answer), L.s(R.string.couldnt_load))
                        val isSaid = text.words.any { t -> any.any { it in t } }
                        if (
                            !isSaid &&
                                !(h >= 130f && text.marksTheBusOf(face(a, state.second, if (state.first == "old") stale else stale - 1)))
                        )
                            missing += "$name, ${state.first}, $w x $h at $font, chips=$chips, $words: ${text.words}"
                    }
                    val calm = text(null, stale - 1).words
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

    private fun NextAnswer.at(time: String): NextAnswer {
        val journey = card!!.journey!!
        return copy(card = card.copy(leaveBy = L.s(R.string.leave_by, time), journey = journey.copy(leave = time)))
    }

    @Test
    fun everyBarHoldsTheTimeTheBusAndItsWarning() {
        val wrong = mutableListOf<String>()
        for ((words, folder) in languages) {
            TestStrings.install(words)
            val a = fixture("class-bus", folder)
            val times = if (folder.isEmpty()) listOf("09:36", "~12:36 pm") else listOf("09:36", "约 下午12:36")
            for (answer in times.flatMap { listOf(a.at(it), a.withLongNames().at(it)) }) {
                val stale = answer.card!!.staleAtMs!!
                val faces =
                    listOf(face(answer, null, stale)) +
                        listOf(null, UPDATING, L.s(R.string.offline), L.s(R.string.unexpected_answer)).map { face(answer, it, stale - 1) }
                for (f in faces) for (font in listOf(0.85f, 1f, 1.3f, 1.5f, 2f)) {
                    val room = estimatedRoom(font)
                    for (w in 110..420 step 10) for (h in listOf(50f, 51f, 60f, 70f, 102f, 129f)) for (button in listOf(0f, 40f)) {
                        val fit = BarFit.of(room, f, w.toFloat(), h, button)
                        val badge = f.leg?.let { badgeText(it.svc!!, it.paid) }
                        val beside = if (badge != null && !fit.isBadgeUnder) room.wide(badge, 16f, true) + 26f else 0f
                        val across = w - 16f - (if (fit.hasButton) button else 0f) - beside
                        val under = if (fit.isBadgeUnder) room.wide(badge!!, 12f * fit.smallScale, true) + 17f else 0f
                        val mark = if (fit.isMarked) room.dp(13f * fit.smallScale) else 0f
                        val rows = fit.small.maxOfOrNull { it.rows } ?: 1
                        val row = under + mark + if (fit.small.any { it.canCut }) 0f else room.wide(fit.small) / rows
                        val hasRow = fit.isBadgeUnder || fit.isMarked || fit.small.isNotEmpty()
                        val tall = room.tall(fit.headSp) + if (hasRow) rows * room.tall(12f * fit.smallScale) else 0f
                        val time = answer.card.journey!!.leave!!
                        val problems =
                            listOfNotNull(
                                "no time".takeIf { time !in fit.headline },
                                "time cut".takeIf { room.wide(fit.headline, fit.headSp, true) > across },
                                "time too small".takeIf { room.dp(fit.headSp) < 11f },
                                "small type too small"
                                    .takeIf { hasRow && room.dp(12f * fit.smallScale) < minOf(9.5f, room.dp(11f) * 0.9f) },
                                "row cut".takeIf { row > across },
                                "too tall".takeIf { tall > h },
                                "no warning"
                                    .takeIf {
                                        f.notes.isNotEmpty() && !fit.isMarked && fit.small.none { it.text in f.notes || it.text == "…" }
                                    },
                                "no button".takeIf { button > 0f && !fit.hasButton && w >= 150 },
                                "badge too tall".takeIf { beside > 0f && room.tall(16f) + 8f > h },
                            )
                        if (problems.isNotEmpty()) wrong += "$problems: ${f.notes}, $time, $badge, $w x $h at $font, button=$button: $fit"
                    }
                }
            }
        }
        assertEquals("${wrong.size} wrong", "", wrong.take(20).joinToString("\n"))
    }

    @Test
    fun everyRoomyWidgetHoldsItsWarningAboveTheGround() {
        val wrong = mutableListOf<String>()
        for ((words, folder) in languages) {
            TestStrings.install(words)
            for (name in answers) {
                val a = fixture(name, folder)
                val stale = a.card!!.staleAtMs!!
                val faces = listOf(face(a, null, stale)) + listOf(UPDATING, L.s(R.string.offline)).map { face(a, it, stale - 1) }
                for (f in faces) for ((w, h) in trips + days) for (font in listOf(1f, 1.3f, 1.5f, 2f)) for (chips in listOf(false, true)) {
                    var sky = 0f
                    val drawn = whole(scene(f, a, chips, sky = { sky = it }), w, h, font)
                    val text = drawn.words
                    val head = text.indexOfFirst {
                        (f.headline.startsWith(it) || it == f.besideBadge) && it.isNotBlank() && it != f.leg?.svc
                    }
                    val note = text.indexOfFirst { it in f.notes }
                    if (note in 0 until head || (note < 0 && drawn.marksTheBusOf(f))) continue
                    val room = estimatedRoom(font)
                    val isDay = WidgetShape.of(w, h) == WidgetShape.DAY
                    val sp = drawn.texts.getOrNull(head)?.style?.fontSize?.value ?: if (isDay) 28f else 26f
                    val lines =
                        if (f.big != null || font <= 1.15f || room.holds(text.getOrElse(head) { f.headline }, sp, w - 28f, bold = true)) 1
                        else 2
                    val above = if (isDay) 50f + if (f.heading != null) room.tall(12f) + 2f else 0f else 42f
                    val tall = above + lines * room.tall(sp) + 4f + room.tall(12f)
                    if (note < 0 || tall > sky) wrong += "$name, ${f.notes}, $w x $h at $font, chips=$chips: $tall in $sky, $text"
                }
            }
        }
        assertEquals("${wrong.size} wrong", "", wrong.take(20).joinToString("\n"))
    }

    @Test
    fun aBarGivesUpItsWarningsWordsLast() {
        val a = fixture("class-bus", "")
        val f = face(a, L.s(R.string.offline), a.card!!.staleAtMs!! - 1)
        val room = estimatedRoom(1f)
        val shown =
            (420 downTo 110 step 2)
                .map { w -> BarFit.of(room, f, w.toFloat(), 50f, 40f) }
                .map { fit -> listOf("PGP" in fit.small.joinToString { it.text }, "Leave by" in fit.headline, !fit.isMarked) }
                .distinct()
        assertEquals(
            listOf(listOf(true, true, true), listOf(false, true, true), listOf(false, false, true), listOf(false, false, false)),
            shown,
        )
    }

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
                            is SquareNote.Foot -> {
                                assertTrue(at, room.holds(note.line.text, note.line.sp, across))
                                assertTrue("$at: ${note.line}", room.tall(note.line.sp) <= 30f)
                            }
                            is SquareNote.Beside -> {
                                val bus = note.bus
                                val edges = 12f + 7f * (listOfNotNull(bus.words, bus.note).size + if (bus.isMarked) 1 else 0)
                                val lines = room.wide(listOfNotNull(bus.words, bus.note))
                                val mark = if (bus.isMarked) room.dp(13f * bus.scale) else 0f
                                val badge = room.wide(badgeText(bus.leg.svc!!, bus.leg.paid), 12f * bus.scale, true)
                                assertTrue("$at: $bus", edges + lines + mark + badge <= across || width < 110)
                                assertTrue("$at: $bus", bus.isMarked != (bus.note != null))
                            }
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
