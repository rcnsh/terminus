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
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.L
import sh.rcn.terminus.NextAnswer
import sh.rcn.terminus.R
import sh.rcn.terminus.Spoken
import sh.rcn.terminus.TestStrings
import sh.rcn.terminus.ui.Phase
import sh.rcn.terminus.widget.BarFit
import sh.rcn.terminus.widget.BarLayout
import sh.rcn.terminus.widget.DayLayout
import sh.rcn.terminus.widget.Face
import sh.rcn.terminus.widget.Leg
import sh.rcn.terminus.widget.Line
import sh.rcn.terminus.widget.Mode
import sh.rcn.terminus.widget.RefreshAction
import sh.rcn.terminus.widget.Refresher
import sh.rcn.terminus.widget.Scene
import sh.rcn.terminus.widget.SquareLayout
import sh.rcn.terminus.widget.TextRoom
import sh.rcn.terminus.widget.TripLayout
import sh.rcn.terminus.widget.UPDATING
import sh.rcn.terminus.widget.WidgetLook
import sh.rcn.terminus.widget.WidgetShape
import sh.rcn.terminus.widget.badgeText
import sh.rcn.terminus.widget.holdsWrapped
import sh.rcn.terminus.widget.spokenTrip

class NextBusEveryAnswerTest {
    private class Sized(private val scale: Float) : ContextWrapper(App()) {
        @Suppress("DEPRECATION")
        override fun getResources() =
            object : Resources(null, null, null) {
                override fun getConfiguration() = Configuration().apply { fontScale = scale }
            }
    }

    private val nearly = 1.1f
    private val look = WidgetLook(Phase.entries.first(), dark = false)
    private val languages = listOf("values" to "", "values-zh" to "zh")
    private val notAnswers = setOf("day.json", "day-needs-stop.json", "nearby-home.json", "nearby-list.json", "setup.json")
    private val time = Regex("\\d{1,2}:\\d{2}")
    private val shownTime = Regex("(?<![T\\d:])(\\d\\d):(\\d\\d)(?![\\d:])")

    private val bars = listOf(110f to 50f, 130f to 60f, 220f to 50f, 276f to 51f, 373f to 100f, 412f to 129f)
    private val squares = listOf(130f to 130f, 146f to 146f, 146f to 178f, 178f to 300f, 219f to 140f)
    private val trips = listOf(220f to 130f, 276f to 158f, 300f to 178f, 373f to 220f)
    private val days = listOf(250f to 290f, 373f to 420f)
    private val sizes = bars + squares + trips + days

    @After fun english() = TestStrings.install()

    private fun inEveryLanguage(test: (words: String, answers: Map<String, NextAnswer>) -> Unit) {
        for ((words, folder) in languages) {
            TestStrings.install(words)
            test(words, answers(folder) { it })
        }
    }

    private fun answers(folder: String, change: (String) -> String): Map<String, NextAnswer> =
        File("../../../fixtures/answers", folder)
            .listFiles { f -> f.name.endsWith(".json") && f.name !in notAnswers }!!
            .sortedBy { it.name }
            .associate { it.nameWithoutExtension to NextAnswer.parse(JSONObject(change(it.readText()))) }

    private fun twelveHour(folder: String): (String) -> String = { json ->
        shownTime.replace(json) { if (folder.isEmpty()) "12:${it.groupValues[2]} pm" else "下午12:${it.groupValues[2]}" }
    }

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

    private fun NextAnswer.whenOld(): List<Long> {
        val stale = card!!.staleAtMs!!
        val moments = listOfNotNull(leaveAtMs, card.journey?.boardAtMs).flatMap { listOf(it - 1, it) }
        return (listOf(stale) + moments).filter { it >= stale }.distinct()
    }

    @Test
    fun anOldTripStillShowsItsBusAtEverySize() = inEveryLanguage { words, answers ->
        val trips = answers.filterValues { it.card?.phase != "riding" && it.card?.journey?.bus != null }
        assertTrue(trips.size > 20)
        val missing = mutableListOf<String>()
        for ((name, a) in trips) for (now in a.whenOld()) {
            val bus = a.card!!.journey!!.bus!!
            val f = face(a, now)
            assertTrue("$name: dimmed", f.dim && f.leg!!.dim)
            for ((w, h) in sizes) for (font in listOf(1f, 1.3f, 2f)) for (chips in listOf(false, true)) {
                if (chips && h < 130f) continue
                val text = drawn(f, a, w, h, font, chips).words
                val service = badgeText(bus.svc, bus.paid)
                if (text.none { it == service || it.startsWith("${bus.svc} · ") }) missing += "$name, $w x $h at $font, $words: $text"
                if (h >= 178f && w >= 300f && font <= (if (chips) 1f else 1.3f) && text.none { bus.stop in it })
                    missing += "$name, no stop, $w x $h at $font, $words: $text"
            }
        }
        assertEquals("${missing.size} lost", "", missing.take(20).joinToString("\n"))
    }

    @Test
    fun anOldTripSaysTheTimeToLeaveThenItsBusAndNeverAPassedTimeAsStillToCome() = inEveryLanguage { words, answers ->
        var ahead = 0
        var gone = 0
        for ((name, a) in answers.filterValues { it.card?.phase != "riding" && it.card?.journey?.bus != null }) for (now in a.whenOld()) {
            val journey = a.card!!.journey!!
            val bus = journey.bus!!
            val f = face(a, now)
            val isLeavingLater = a.leaveAtMs?.let { now < it } == true && a.card.phase != "waiting"
            val isDue = now >= journey.boardAtMs!!
            val was = L.s(R.string.time_was, bus.board)
            val from = L.s(R.string.journey_from, bus.stop)
            val at = "$name at ${clock(now)}, $words"
            assertEquals(
                at,
                when {
                    isLeavingLater -> a.card.leaveBy to "$from ${bus.board}"
                    isDue -> "${bus.svc} · $was" to from
                    else -> "${bus.svc} · ${bus.board}" to from
                },
                f.headline to f.leg!!.text,
            )
            assertEquals(at, listOf(bus.svc, bus.color, bus.paid), f.leg.run { listOf(svc, color, paid) })
            assertTrue(at, a.phaseText == null || a.phaseText!! !in f.heading.orEmpty())
            if (isLeavingLater) ahead++
            if (isDue) gone++
        }
        assertTrue("$ahead, $gone", ahead > 5 && gone > 5)
    }

    @Test
    fun anOldTripsTimeIsWholeOnEveryWidgetUpToTheLargestText() {
        val cut = mutableListOf<String>()
        for ((words, folder) in languages) for (is12 in listOf(false, true)) {
            TestStrings.install(words)
            val all = answers(folder, if (is12) twelveHour(folder) else { it -> it })
            for ((name, a) in all.filterValues { it.card?.phase != "riding" && it.card?.journey?.bus != null }) for (now in a.whenOld()) {
                val f = face(a, now)
                for ((w, h) in squares + trips + days + (110f to 130f) + (220f to 130f)) for (font in listOf(1f, 1.3f, 2f)) {
                    val room = estimatedRoom(font)
                    val across = w - if (WidgetShape.of(w, h) == WidgetShape.SQUARE) 24f else 28f
                    val figure = time.find(f.headline)!!.value
                    val head = drawn(f, a, w, h, font).texts.firstOrNull { figure in it.text }
                    val line = head?.let { Line(it.text, it.style!!.fontSize!!.value, bold = true, rows = it.maxLines) }
                    val isWhole =
                        line != null &&
                            (room.holds(line.text, line.sp, across, bold = true) || (line.rows > 1 && room.holdsWrapped(line, across)))
                    if (!isWhole) cut += "$name, ${f.headline}, $w x $h at $font: $line"
                    val isWrapped = line != null && !room.holds(line.text, line.sp, across, bold = true)
                    val height = h - if (WidgetShape.of(w, h) == WidgetShape.SQUARE) 76f else 50f
                    if (isWrapped && 2 * room.tall(line!!.sp) > height) cut += "too tall: $name, $w x $h at $font: $line"
                }
            }
        }
        assertEquals("${cut.size} cut", "", cut.take(20).joinToString("\n"))
    }

    @Test
    fun anOldTripIsRedrawnWhenItsTimeToLeaveAndItsBusHavePassed() {
        val a = answers("") { it }.getValue("class-bus")
        val due = a.card!!.journey!!.boardAtMs!!
        assertEquals(a.leaveAtMs, Refresher.redrawAt(a, a.card.staleAtMs!!))
        assertNull("the refresh has nothing more to wait for", Refresher.redrawAt(a, a.leaveAtMs!!))
        assertEquals(due, Refresher.oldBusGoneAt(a, a.leaveAtMs))
        assertNull(Refresher.oldBusGoneAt(a, due))
        val fresh = a.copy(card = a.card.copy(staleAtMs = due + 1))
        assertNull("a trip that is not old when its bus is due", Refresher.oldBusGoneAt(fresh, a.leaveAtMs))
    }

    @Test
    fun anOldWalkSaysWhenToLeaveThenOnlyWhatItWas() {
        TestStrings.install()
        val a = answers("") { it }.getValue("class-walk")
        assertEquals("Leave by 09:53", face(a, a.card!!.staleAtMs!!).headline)
        assertEquals(a.title, face(a, a.leaveAtMs!!).headline)
    }

    @Test
    fun everyBarHoldsTheTimeAndTheBusOfEveryAnswer() {
        val wrong = mutableListOf<String>()
        for ((words, folder) in languages) {
            TestStrings.install(words)
            val faces =
                answers(folder, twelveHour(folder)).flatMap { (name, a) ->
                    val stale = a.card!!.staleAtMs!!
                    val states =
                        listOf(null, UPDATING, L.s(R.string.unexpected_answer)).map { face(a, stale - 1, it) } +
                            a.whenOld().map { face(a, it) }
                    states.map { Triple(name, a.card.leaveBy, it) }
                }
            val different = faces.distinctBy { (_, _, f) -> listOf(f.headline, f.short, f.leg, f.notes, f.sub, f.journey?.bus) }
            val was = L.s(R.string.time_was, "").trim()
            for ((name, leaveBy, f) in different) {
                val figure = time.find(f.headline)?.value
                for (font in listOf(1f, 1.3f, 2f)) {
                    val room = estimatedRoom(font)
                    for (w in listOf(110, 118, 130, 148, 166, 186, 200, 220, 276, 373)) for (h in listOf(50f, 60f, 100f)) {
                        val fit = BarFit.of(room, f, w.toFloat(), h, 40f)
                        val badge = f.leg?.svc?.let { badgeText(it, f.leg!!.paid) }
                        val beside = if (badge != null && !fit.isBadgeUnder) room.wide(badge, 16f, true) + 26f else 0f
                        val across = w - 16f - (if (fit.hasButton) 40f else 0f) - beside
                        val line = Line(fit.headline, fit.headSp, bold = true, rows = fit.headRows)
                        val isWhole =
                            if (fit.headRows > 1) room.holdsWrapped(line, across)
                            else room.holds(fit.headline, fit.headSp, across, bold = true)
                        val isNamed = badge != null || fit.headline == f.headline || f.headline == leaveBy
                        val hasRow = fit.isBadgeUnder || fit.isMarked || fit.small.isNotEmpty()
                        val rows = fit.small.maxOfOrNull { it.rows } ?: 1
                        val tall = fit.headRows * room.tall(fit.headSp) + if (hasRow) rows * room.tall(12f * fit.smallScale) else 0f
                        val problems =
                            listOfNotNull(
                                "no time".takeIf { figure != null && figure !in fit.headline },
                                "time cut".takeIf { figure != null && !isWhole },
                                "time too small".takeIf { figure != null && room.dp(fit.headSp) < 10.5f },
                                "past time reads as to come".takeIf { was in f.headline && was !in fit.headline },
                                "no service".takeIf { !isNamed },
                                "too tall".takeIf { tall > h },
                                "no warning"
                                    .takeIf {
                                        f.notes.isNotEmpty() && !fit.isMarked && fit.small.none { it.text in f.notes || it.text == "…" }
                                    },
                            )
                        if (problems.isNotEmpty()) wrong += "$problems: $name, ${f.headline}, ${f.notes}, $w x $h at $font: $fit"
                    }
                }
            }
        }
        assertEquals("${wrong.size} wrong", "", wrong.take(20).joinToString("\n"))
    }

    private fun TextRoom.oldRowHolds(
        fit: BarFit,
        leg: Leg,
        text: String,
        isMarked: Boolean,
        k: Float,
        w: Float,
        h: Float,
        spare: Float = 1f,
    ): Boolean {
        val badge = badgeText(leg.svc!!, leg.paid)
        val bus = if (fit.isBadgeUnder) wide(badge, 12f * k, true) + 17f else wide(badge, 16f, true) + 26f
        val mark = if (isMarked) dp(13f * k) + 5f else 0f
        val isLow = k <= fit.smallScale || fit.headRows * tall(fit.headSp) + tall(12f * k) <= h
        return isLow && wide(text, 12f * k, false) + mark + bus + spare <= w - 16f - if (fit.hasButton) 40f else 0f
    }

    private fun NextAnswer.at(stop: String?): NextAnswer {
        val journey = card!!.journey!!
        return copy(card = card.copy(journey = journey.copy(bus = journey.bus!!.let { it.copy(stop = stop ?: it.stop) })))
    }

    @Test
    fun anOldBarShowsItsBusTimeWhereverItFitsAndNothingElseGivesWayForIt() {
        val wrong = mutableListOf<String>()
        var bars = 0
        for ((words, folder) in languages) for (is12 in listOf(false, true)) {
            TestStrings.install(words)
            val trips =
                answers(folder, if (is12) twelveHour(folder) else { it -> it }).filterValues {
                    it.card?.phase != "riding" && it.card?.journey?.bus != null
                }
            val faces =
                trips.values.flatMap { trip ->
                    listOf(null, "Opp KR MRT", "Coll of Design & Engrg")
                        .map { trip.at(it) }
                        .flatMap { a ->
                            a.whenOld().flatMap { now -> listOf(null, UPDATING, L.s(R.string.offline)).map { face(a, now, it) } }
                        }
                }
            for (f in faces.distinctBy { Triple(it.headline, it.leg, it.notes) }) for (font in listOf(1f, 1.3f, 1.5f, 2f)) {
                val leg = f.leg!!
                val room = estimatedRoom(font)
                val floor = minOf(9.5f, room.dp(11f) * 0.9f)
                for (w in (110..420 step 14).map { it.toFloat() }) for (h in listOf(50f, 60f, 100f)) {
                    bars++
                    val fit = BarFit.of(room, f, w, h, 40f)
                    val before = BarFit.of(room, f.copy(isOldTrip = false), w, h, 40f)
                    val at = "${f.headline}, ${leg.text}, ${f.notes}, $w x $h at $font: $fit"
                    fun BarFit.kept() = listOf(headline, headSp, headRows, isBadgeUnder, hasButton, if (isBadgeUnder) smallScale else 1f)
                    if (fit.kept() != before.kept()) wrong += "gave way: $at, before $before"
                    val row = fit.small.joinToString("") { it.text }
                    if (room.dp(11f * fit.smallScale) < floor && fit.smallScale < before.smallScale) wrong += "too small: $at"
                    val isSaid = fit.small.any { it.text in f.notes }
                    if (!isSaid && before.small.any { it.text in f.notes }) wrong += "lost the words of its note: $at"
                    if (!isSaid && !fit.isMarked && "…" !in row) wrong += "no warning: $at"
                    val texts = leg.texts.filter { it.isNotEmpty() }
                    val shown = texts.firstOrNull { row.startsWith(it) }
                    if (shown != null) {
                        if (!room.oldRowHolds(fit, leg, row, fit.isMarked, fit.smallScale, w, h)) wrong += "cut: $at"
                        val larger = (20 downTo 4).map { it / 20f }.filter { it > fit.smallScale && it < 0.8f && !fit.isBadgeUnder }
                        val rest = row.removePrefix(shown)
                        if (larger.any { k -> texts.any { room.oldRowHolds(fit, leg, it + rest, fit.isMarked, k, w, h, nearly) } })
                            wrong += "smaller than it has to be: $at"
                        continue
                    }
                    val scales =
                        (20 downTo 4).map { it / 20f }.filter { room.dp(11f * it) >= floor && (!fit.isBadgeUnder || it == fit.smallScale) }
                    val mark = if (fit.isMarked) "" else " · …"
                    val fits = scales.any { k ->
                        f.notes.any { room.oldRowHolds(fit, leg, "${texts.last()} · $it", false, k, w, h, nearly) } ||
                            (!isSaid && room.oldRowHolds(fit, leg, texts.last() + mark, fit.isMarked, k, w, h, nearly))
                    }
                    if (fits) wrong += "left out though it fits: $at"
                }
            }
        }
        assertEquals("${wrong.size} of $bars wrong", "", wrong.take(20).joinToString("\n"))
    }

    @Test
    fun anOldBarGivesUpFromThenTheStopThenTheTime() {
        TestStrings.install()
        val a = answers("") { it }.getValue("class-bus")
        fun rows(stop: String?, widths: IntProgression, h: Float): List<String> {
            val f = face(a.at(stop), a.card!!.staleAtMs!!)
            return widths
                .map { BarFit.of(estimatedRoom(1f), f, it.toFloat(), h, 40f) }
                .map { fit -> fit.small.joinToString("") { it.text } + if (fit.isMarked) "!" else "" }
                .distinct()
        }
        val old = "Times may be old"
        val last = listOf("~09:42 · $old", "$old · 09:00", old, "~09:42!", "!")
        assertEquals(
            listOf("from PGP ~09:42 · $old · 09:00", "from PGP ~09:42 · $old", "PGP ~09:42 · $old") + last,
            rows(null, 420 downTo 110, 50f),
        )
        val long = "Coll of Design & Engrg"
        assertEquals(
            listOf("from $long ~09:42 · $old", "$long ~09:42 · $old", "~09:42 · $old · 09:00") + last,
            rows(long, 420 downTo 110, 50f),
        )
    }

    private fun heard(a: NextAnswer, now: Long, error: String? = null) = spokenTrip(face(a, now, error), true, a, error, now, ::clock)

    @Test
    fun anOldTripIsHeardAsItIsSeenOnEveryWidget() = inEveryLanguage { words, answers ->
        val wrong = mutableListOf<String>()
        var trips = 0
        for ((name, a) in answers) {
            val moments = a.whenOld().flatMap { now -> listOf(null, UPDATING, L.s(R.string.offline)).map { now to it } }
            for ((now, error) in moments) {
                val f = face(a, now, error)
                if (!f.isOldTrip) continue
                trips++
                val heard = heard(a, now, error)
                val all = sizes.flatMap { (w, h) -> drawn(f, a, w, h).words }.joinToString(" ")
                fun times(text: String) = time.findAll(text).map { it.value }.toSet()
                val at = "$name, ${f.notes}, $words"
                if (times(heard) != times(all)) wrong += "$at: heard ${times(heard)}, seen ${times(all)}"
                val services = listOfNotNull(a.card!!.journey?.bus?.svc, a.title.substringBefore(" · ").takeIf { " · " in a.title })
                for (svc in services.distinct()) {
                    fun names(text: String) = Regex("(?<![A-Za-z0-9])${Regex.escape(svc)}(?![A-Za-z0-9])").containsMatchIn(text)
                    if (names(heard) != names(all)) wrong += "$at: $svc heard ${names(heard)}, seen ${names(all)}: $heard"
                }
                if (Spoken.spell(f.notes.first().trimEnd('…').replace(" · ", L.s(R.string.clause_sep))) !in heard) wrong += "$at: $heard"
                if ("…" in heard || "→" in heard) wrong += "$at: $heard"
            }
        }
        assertEquals("${wrong.size} differ", "", wrong.take(20).joinToString("\n"))
        assertTrue("$trips", trips > 100)
    }

    @Test
    fun aTripThatIsNotOldIsHeardInFullWithItsNote() = inEveryLanguage { words, answers ->
        val stop = L.s(R.string.sentence_sep)
        for ((name, a) in answers) {
            val now = a.card!!.staleAtMs!! - 1
            val said = Spoken.summary(true, a, null, now, clock = ::clock)
            assertEquals("$name, $words", said, heard(a, now))
            for (error in listOf(UPDATING, L.s(R.string.offline), L.s(R.string.unexpected_answer))) {
                val note = face(a, now, error).notes.first().trimEnd('…', '.', '。')
                assertEquals("$name, $words", said.trimEnd('.', '。') + stop + note + stop.trimEnd(), heard(a, now, error))
            }
        }
    }

    @Test
    fun theChangeTheWalkTheRoadToCrossAndTheCrowdingAreHeard() {
        val sentences =
            mapOf(
                "change-class" to
                    ("Catch the 09:23 K at PGP, change at Kent Vale to P, arrive 09:55" to "在 PGP 搭 09:23 的 K，在 Kent Vale 换乘 P，09:55 到达"),
                "class-walk" to ("Leave by 09:53. Walk there, arrive 09:57" to "09:53 前出发。走过去，09:57 到达"),
                "cross-road" to ("Opp KR MRT, cross the road, COM 3" to "Opp KR MRT，过马路"),
                "missed" to ("Missed it. Here's the next way there. " to "错过了。还可以这样去。"),
                "evening-home" to ("walking 15 min, crowding: high" to "步行要 15 分钟，拥挤程度：高"),
                "assumed-riding" to ("Estimated time" to "估计时间"),
            )
        for ((words, folder) in languages) {
            TestStrings.install(words)
            val all = answers(folder) { it }
            for ((name, said) in sentences) for (error in listOf(null, UPDATING, L.s(R.string.offline))) {
                val a = all.getValue(name)
                val heard = heard(a, a.card!!.staleAtMs!! - 1, error)
                assertTrue("$name, $error: $heard", (if (folder.isEmpty()) said.first else said.second) in heard)
            }
        }
    }

    @Test
    fun theBusTimeOfAnOldTripIsWholeOrLeftOutBesideItsBadge() {
        val wrong = mutableListOf<String>()
        val small = listOf(110f to 130f, 118f to 146f, 130f to 130f, 146f to 146f, 146f to 178f, 164f to 178f, 192f to 178f, 208f to 178f)
        for ((words, folder) in languages) for (is12 in listOf(false, true)) for (stop in
            listOf(null, "Opp KR MRT", "Coll of Design & Engrg")) {
            TestStrings.install(words)
            val trips =
                answers(folder, if (is12) twelveHour(folder) else { it -> it }).filterValues {
                    it.card?.phase != "riding" && it.card?.journey?.bus != null
                }
            for ((name, trip) in trips) {
                val journey = trip.card!!.journey!!
                val bus = journey.bus!!.let { it.copy(stop = stop ?: it.stop) }
                val a = trip.copy(card = trip.card.copy(journey = journey.copy(bus = bus)))
                val now = a.card!!.staleAtMs!!
                val f = face(a, now)
                if (f.headline != a.card.leaveBy) continue
                val figure = time.find(bus.board)!!.value
                for ((w, h) in small + squares + this.trips + days) for (font in listOf(1f, 1.3f, 1.5f, 2f)) {
                    val room = estimatedRoom(font)
                    val isSquare = WidgetShape.of(w, h) == WidgetShape.SQUARE
                    val texts = drawn(f, a, w, h, font).texts
                    val at = "$name, $w x $h at $font, $words: ${texts.map { it.text }}"
                    val i = texts.indexOfLast { figure in it.text && it.text != f.headline }
                    if (i < 0) {
                        if (font == 1f && h > 130f && w >= (if (is12) 164f else 146f)) wrong += "left out: $at"
                        continue
                    }
                    val isInHead = i < texts.indexOfFirst { it.text == f.headline }
                    val row = texts.subList(i, if (texts[i].text.endsWith(" · ")) i + 2 else i + 1)
                    val badge = room.wide(badgeText(bus.svc, bus.paid), texts[i - 1].style!!.fontSize!!.value, true) + 19f
                    val across = w - (if (isSquare) 24f else 28f) - (if (isInHead) 36f else 0f) - badge
                    if (row.map { room.wide(it.text, it.style!!.fontSize!!.value, false) }.sum() > across) wrong += "cut: $at"
                    if (WidgetShape.of(w, h) != WidgetShape.DAY && !isInHead) {
                        val isTall = row.any { room.tall(it.style!!.fontSize!!.value) > if (isSquare) 30f else 28f }
                        if (isTall) wrong += "too tall: $at"
                    }
                    if (isSquare && L.s(R.string.journey_from, bus.stop) in texts[i].text) wrong += "longer than a new trip's: $at"
                }
            }
        }
        assertEquals("${wrong.size} wrong", "", wrong.take(20).joinToString("\n"))
    }

    @Test
    fun aSmallSquareKeepsTheBusAndShortensTheWarning() = inEveryLanguage { words, answers ->
        val lost = mutableListOf<String>()
        for ((name, a) in answers.filterValues { it.card?.journey?.bus != null && it.card?.phase != "riding" }) {
            val bus = a.card!!.journey!!.bus!!
            for (error in listOf(UPDATING, L.s(R.string.offline), L.s(R.string.unexpected_answer))) {
                val f = face(a, a.card.staleAtMs!! - 1, error)
                for ((w, h) in squares) for (font in listOf(1f, 1.3f, 1.5f, 2f)) {
                    val drawn = drawn(f, a, w, h, font)
                    if (badgeText(bus.svc, bus.paid) !in drawn.words) lost += "$name, $error, $w x $h at $font, $words: ${drawn.words}"
                    val isMarked = drawn.icon(R.drawable.ic_warning) != null
                    val isSaid = drawn.words.any { it in f.notes || it == "…" }
                    if (isMarked == isSaid)
                        lost += "$name, $error, $w x $h at $font, $words: marked $isMarked, said $isSaid, ${drawn.words}"
                }
            }
        }
        assertEquals("${lost.size} lost", "", lost.take(20).joinToString("\n"))
    }

    @Test
    fun aBarDrawsWhatWasFittedItsBadgeItsMarkInTheLateColourAndItsRefreshButton() {
        TestStrings.install()
        val a = answers("") { it }.getValue("class-bus")
        val f = face(a, a.card!!.staleAtMs!! - 1, L.s(R.string.offline))
        for (w in listOf(110f, 118f, 150f, 373f)) {
            val room = estimatedRoom(1f)
            val fit = BarFit.of(room, f, w, 50f, 40f)
            val drawn = drawn(f, a, w, 50f)
            assertTrue("$w: ${drawn.words}", fit.headline in drawn.words.joinToString(""))
            assertEquals("$w", w > 200f, "Leave by" in fit.headline)
            assertEquals("$w", w > 200f, "Leave by" in drawn.words.joinToString(""))
            assertEquals("$w: one badge", 1, drawn.words.count { it == "R2" })
            assertEquals("$w", look.sky.late.takeIf { fit.isMarked }, drawn.icon(R.drawable.ic_warning))
            assertEquals("$w", look.sky.ink.takeIf { fit.hasButton }, drawn.icon(R.drawable.ic_refresh))
        }
        assertTrue(BarFit.of(estimatedRoom(1f), f, 110f, 50f, 40f).isMarked)
        assertTrue(BarFit.of(estimatedRoom(1f), f, 118f, 50f, 40f).hasButton)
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
