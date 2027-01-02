package sh.rcn.terminus.phone

import android.content.res.Configuration
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.BoardRow
import sh.rcn.terminus.LaterBus
import sh.rcn.terminus.NearHome
import sh.rcn.terminus.NearbyReply
import sh.rcn.terminus.NearbyStop
import sh.rcn.terminus.TestStrings
import sh.rcn.terminus.parseInstant
import sh.rcn.terminus.ui.Phase
import sh.rcn.terminus.widget.BarText
import sh.rcn.terminus.widget.Line
import sh.rcn.terminus.widget.MiniText
import sh.rcn.terminus.widget.NearbyPair
import sh.rcn.terminus.widget.NearbyView
import sh.rcn.terminus.widget.NotedHead
import sh.rcn.terminus.widget.NotedRow
import sh.rcn.terminus.widget.StopBus
import sh.rcn.terminus.widget.TextRoom
import sh.rcn.terminus.widget.Tone
import sh.rcn.terminus.widget.UPDATING
import sh.rcn.terminus.widget.WidgetLook
import sh.rcn.terminus.widget.headNotes
import sh.rcn.terminus.widget.homeWithoutBuses
import sh.rcn.terminus.widget.labelledNote
import sh.rcn.terminus.widget.nextLine
import sh.rcn.terminus.widget.oldNotes
import sh.rcn.terminus.widget.subLines
import sh.rcn.terminus.widget.timeRowHolds
import sh.rcn.terminus.widgetsDrawnFor

internal val List<Line>.words: String
    get() = joinToString("") { it.text }

internal fun List<List<Line>>.words(): String = joinToString("\n") { it.words }

internal fun estimatedRoom(font: Float): TextRoom {
    val dp = { sp: Float -> if (sp > 12f) minOf(sp * font, 12f * font + (sp - 12f) * 1.25f) else sp * font }
    return TextRoom(dp) { text, sp, bold ->
        text.sumOf { if (it.code > 0x2E80) 1.0 else if (bold) 0.58 else 0.54 }.toFloat() * dp(sp)
    }
}

class NearbyWidgetMatrixTest {
    init {
        TestStrings.install()
    }

    private val phone = App()
    private val now = parseInstant("2027-01-01T15:50:00Z")!!
    private val tomorrow = parseInstant("2027-01-01T23:15:00Z")!!
    private val monday = parseInstant("2027-01-03T23:40:00Z")!!
    private val names = listOf("Prince George's Park Foyer", "PGP Foyer")

    private val bars = listOf(220f to 50f, 220f to 102f, 276f to 51f, 300f to 60f, 373f to 100f, 412f to 129f)
    private val minis = listOf(110f to 50f, 110f to 102f, 130f to 102f, 160f to 102f, 200f to 70f)
    private val shortMinis =
        listOf(110f, 130f, 160f, 180f, 200f, 219f).flatMap { w -> listOf(50f, 60f, 70f, 80f, 102f, 129f).map { h -> w to h } }
    private val fonts = listOf(0.85f, 1f, 1.15f, 1.3f, 1.5f, 1.8f, 2f)

    private fun live(svc: String, etaS: Int, paid: Boolean = false) =
        BoardRow(
            svc,
            etaS,
            "live",
            towards = listOf("University Hall"),
            later = listOf(LaterBus(etaS + 600, "live"), LaterBus(etaS + 1_300, "live")),
            paid = paid,
        )

    private fun first(svc: String, at: Long) =
        BoardRow(svc, null, "", running = false, resumesAtMs = at, towards = listOf("University Hall"))

    private val withBuses =
        mapOf(
            "one live" to listOf(live("D2", 240)),
            "two live" to listOf(live("D2", 240), live("A2", 420)),
            "two paid" to listOf(live("95", 240, paid = true), live("151", 420, paid = true)),
            "one tomorrow" to listOf(first("D2", tomorrow)),
            "tomorrow and Monday" to listOf(first("D2", tomorrow), first("R1", monday)),
        )

    private fun view(zh: Boolean, home: Boolean, rows: List<BoardRow>, fetched: Long = now, error: String? = null): NearbyView {
        val from = NearHome(if (zh) "家附近" else "Near home", "", "").takeIf { home }
        val stop = NearbyStop("PGPR", names[1], null, true, rows, longName = names[0])
        return NearbyView.of(true, NearbyReply(listOf(stop), from), null, fetched, error, 0, now)
    }

    private fun room(font: Float) = estimatedRoom(font)

    private fun each(sizes: List<Pair<Float, Float>>, check: (at: String, w: Float, h: Float, room: TextRoom, zh: Boolean) -> Unit) {
        for (zh in listOf(false, true)) {
            TestStrings.install(if (zh) "values-zh" else "values")
            for ((w, h) in sizes) for (font in fonts) check("$w x $h at $font, zh=$zh", w, h, room(font), zh)
        }
        TestStrings.install()
    }

    private fun day(b: StopBus, zh: Boolean): List<String> =
        when {
            !b.first -> emptyList()
            b.atMs == tomorrow -> if (zh) listOf("明天开始运营", "明天", "周六") else listOf("Starts tomorrow", "Tomorrow", "Sat")
            else -> if (zh) listOf("星期一开始运营", "星期一", "周一") else listOf("Starts Monday", "Monday", "Mon")
        }

    private fun wholeOnMain(
        room: TextRoom,
        start: Float,
        lines: List<Pair<String, Float>>,
        width: Float,
        h: Float,
    ): Pair<Boolean, List<String>> {
        val filled = lines.filter { it.first.isNotEmpty() }
        val tall = start + filled.map { room.tall(it.second) }.sum()
        var y = start
        val whole = filled.filter { (text, sp) ->
            y += room.tall(sp)
            y <= h && room.holds(text, sp, width)
        }
        return (tall <= h) to whole.map { it.first }
    }

    @Test
    fun aBarShowsTheLabelTheDayAndNoLessThanMain() =
        each(bars) { size, w, h, room, zh ->
            for ((state, rows) in withBuses) for (home in listOf(false, true)) {
                val at = "$state, home=$home, $size"
                val v = view(zh, home, rows)
                val shown = v.buses(now).take(2)
                val text = BarText.of(phone, room, w, h, v, shown, now)
                val across = w - (if (home) 8f else 4f) - 38f
                val column = across / shown.size - 16f - (shown.size - 1)
                val head = text.heads.size * room.tall(11f * text.words)
                assertTrue(at, head + text.columnsTall <= h)
                if (home) {
                    val words = text.heads.single().words
                    assertTrue(at, words.startsWith(v.home!!.label) && room.holds(words, 11f * text.words, across - 16f))
                } else assertTrue(at, text.heads.isEmpty())
                shown.forEachIndexed { i, b ->
                    val under = text.under[i]
                    assertTrue(at, room.timeRowHolds(phone, b, text.time, column))
                    if (b.first) assertTrue(at, under.last().text in day(b, zh))
                    if (home) return@forEachIndexed
                    val main = listOf(nextLine(b, shown) to 12f, subLines(phone, b, now)[0] to 11f)
                    val (fits, whole) = wholeOnMain(room, room.digitsTall(20f) + 2f, main, (w - 42f) / 2f - 17f, h)
                    if (fits) assertTrue("$at: ${under.map { it.text }} for $whole", under.map { it.text }.containsAll(whole))
                    else assertTrue("$at: ${under.map { it.text }} for $whole", under.size >= whole.size)
                }
            }
        }

    @Test
    fun aSmallWidgetShowsTheLabelTheDayAndNoLessThanMain() =
        each(minis) { size, w, h, room, zh ->
            for ((state, rows) in withBuses) for (home in listOf(false, true)) {
                val at = "$state, home=$home, $size"
                val v = view(zh, home, rows)
                val b = v.buses(now).first()
                val text = MiniText.of(phone, room, w, h, v, b, now)
                val small = text.heads.size + if (text.under == null) 0 else 1
                assertTrue(at, 8f + room.digitsTall(20f * text.time) + small * room.tall(11f * text.words) <= h)
                assertTrue(at, room.timeRowHolds(phone, b, text.time, w - 24f))
                if (b.first) assertTrue(at, text.under!!.text in day(b, zh))
                if (home) {
                    val words = text.heads[0].words
                    assertTrue(at, words.startsWith(v.home!!.label) && room.holds(words, 11f * text.words, w - 24f))
                    if (h > 100f) assertTrue(at, names[1] in text.heads.words())
                } else {
                    assertEquals(at, names[0], text.heads.words())
                    val main = (if (b.first) subLines(phone, b, now)[0] else nextLine(b, listOf(b))) to 11f
                    val (fits) = wholeOnMain(room, 8f + room.tall(11f) + room.digitsTall(20f), listOf(main), w - 24f, h)
                    if (fits) assertTrue(at, text.under != null)
                }
            }
        }

    @Test
    fun aTimeThatIsTooWideDoesNotShrinkTheLinesUnderIt() {
        val v = view(zh = false, home = true, withBuses.getValue("two paid"))
        val text = BarText.of(phone, room(1f), 220f, 102f, v, v.buses(now), now)
        assertTrue(text.time < 1f)
        assertEquals(1f, text.words)
    }

    @Test
    fun aHomeWidgetWithNoBusesKeepsItsLabelAndItsWarning() =
        each(minis + bars) { size, w, h, room, zh ->
            for (isOld in listOf(false, true)) {
                val at = "old=$isOld, $size"
                val v = view(zh, home = true, emptyList(), fetched = if (isOld) now - 600_000 else now)
                val isBar = w >= 220f
                val across = if (isBar) w - 62f else w - 24f
                val notes = if (v.old(now)) oldNotes(phone, v) else emptyList()
                val message = v.problem(now).takeIf { isBar || !isOld }
                val lines = homeWithoutBuses(room, v, notes, message, across, if (isBar) h else h - 8f)!!
                assertTrue(at, lines[0].text.startsWith(v.home!!.label))
                assertTrue(at, lines.map { room.tall(it.sp) * it.rows }.sum() <= if (isBar) h else h - 8f)
                for (line in lines) assertTrue(at, room.holds(line.text, line.sp, across * line.rows, line.bold))
                assertTrue(at, lines.any { if (isOld) it.text in notes else it.text == message })
            }
        }

    private val headers =
        listOf(110f to 130f, 130f to 200f, 146f to 178f, 160f to 160f, 178f to 300f, 230f to 140f, 300f to 158f, 412f to 315f)
    private val errors = listOf(null, "Offline", UPDATING)

    private fun eachNoted(check: (at: String, w: Float, room: TextRoom, label: String, notes: List<Line>) -> Unit) =
        each(headers) { size, w, _, room, zh ->
            for (error in errors) {
                val v = view(zh, home = true, withBuses.getValue("two live"), if (error == null) now - 200_000 else now, error)
                val notes = headNotes(phone, v, v.buses(now), v.old(now))
                assertTrue(size, notes.isNotEmpty())
                check("$error, $size", w, room, v.home!!.label, notes)
            }
        }

    private val warned =
        mapOf(
            "old" to (now - 200_000 to null),
            "offline" to (now to "Offline"),
            "old and offline" to (now - 200_000 to "Offline"),
            "a long error" to (now to "Unexpected response from terminus"),
            "updating" to (now to UPDATING),
        )

    private fun eachWarned(
        sizes: List<Pair<Float, Float>>,
        check: (at: String, w: Float, h: Float, room: TextRoom, v: NearbyView) -> Unit,
    ) =
        each(sizes) { size, w, h, room, zh ->
            for ((state, rows) in withBuses) for ((why, asked) in warned) for (home in listOf(false, true)) {
                val v = view(zh, home, rows, asked.first, asked.second)
                if (headNotes(phone, v, v.buses(now), v.old(now)).isNotEmpty()) check("$why, $state, home=$home, $size", w, h, room, v)
                else assertTrue("$why, $state", asked.second == null && v.buses(now).all { it.first })
            }
        }

    private fun saysBoth(at: String, v: NearbyView, heads: List<List<Line>>, room: TextRoom, width: Float) {
        val notes = headNotes(phone, v, v.buses(now), v.old(now))
        assertTrue("$at: $heads", heads.any { row -> notes.any { it.text == row.last().text && it.tone == row.last().tone } })
        v.home?.let { assertTrue("$at: $heads", heads.words().startsWith(it.label)) }
        for (row in heads) if (row.none { it.canCut }) {
            assertTrue("$at: $row", row.map { room.wide(it.text, it.sp, it.bold) }.sum() <= width)
        }
    }

    @Test
    fun aBarSaysItsTimesAreOldBesideTheLabelAndTheDay() =
        eachWarned(bars) { at, w, h, room, v ->
            val shown = v.buses(now).take(2)
            val text = BarText.of(phone, room, w, h, v, shown, now)
            saysBoth(at, v, text.heads, room, w - 62f)
            assertTrue(at, text.heads.size * room.tall(11f * text.words) + text.columnsTall <= h)
            shown.forEachIndexed { i, b -> if (b.first) assertTrue(at, text.under[i].last().text in subLines(phone, b, now)) }
        }

    @Test
    fun aSmallWidgetSaysItsTimesAreOldBesideTheLabelAndTheDay() =
        eachWarned(minis) { at, w, h, room, v ->
            val b = v.buses(now).first()
            val text = MiniText.of(phone, room, w, h, v, b, now)
            saysBoth(at, v, text.heads, room, w - 24f)
            val small = text.heads.size + if (text.under == null) 0 else 1
            assertTrue(at, 8f + room.digitsTall(20f * text.time) + small * room.tall(11f * text.words) <= h)
            if (b.first) assertTrue(at, text.under!!.text in subLines(phone, b, now))
        }

    private fun scales(room: TextRoom, smallest: Float, drawn: Float): List<Float> {
        val readable = minOf(9.5f, room.dp(11f) * 0.9f)
        return (20 downTo 4).map { it / 20f }.filter { k -> k >= drawn || (k >= smallest && room.dp(11f * k) >= readable) }
    }

    private fun rowsNaming(room: TextRoom, v: NearbyView, note: String, k: Float, width: Float): Int? {
        val said = listOfNotNull(v.home?.label, names[1], note)
        val splits =
            (0 until (1 shl (said.size - 1))).map { cuts ->
                said.drop(1).foldIndexed(listOf(said[0])) { i, rows, words ->
                    if (cuts shr i and 1 == 1) rows + words else rows.dropLast(1) + "${rows.last()} · $words"
                }
            }
        return splits.filter { rows -> rows.all { room.holds(it, 11f * k, width) } }.minOfOrNull { it.size }
    }

    private fun isNamed(heads: List<List<Line>>) = names.any { it in heads.words() }

    @Test
    fun aSmallWidgetDropsTheStopsNameOnlyWhereItDoesNotFit() {
        val lost = mutableListOf<String>()
        eachWarned(minis + shortMinis) { at, w, h, room, v ->
            val b = v.buses(now).first()
            val text = MiniText.of(phone, room, w, h, v, b, now)
            if (isNamed(text.heads)) return@eachWarned
            val note = headNotes(phone, v, v.buses(now), v.old(now)).last().text
            val under = if (text.under == null) 0 else 1
            val widest = (20 downTo 4).map { it / 20f }.firstOrNull { room.timeRowHolds(phone, b, it, w - 24f) } ?: 0.2f
            val fits =
                scales(room, 0.6f, text.words).filter { k ->
                    val rows = rowsNaming(room, v, note, k, w - 24f) ?: return@filter false
                    8f + room.digitsTall(20f * minOf(k, widest)) + (rows + under) * room.tall(11f * k) <= h
                }
            if (fits.isNotEmpty()) lost += "$at: ${text.heads.words()} at ${text.words}, though the name fits at ${fits.first()}"
        }
        assertEquals("${lost.size} lost", "", lost.joinToString("\n"))
    }

    @Test
    fun aBarNearHomeDropsTheStopsNameOnlyWhereItDoesNotFit() {
        val lost = mutableListOf<String>()
        eachWarned(bars) { at, w, h, room, v ->
            val shown = v.buses(now).take(2)
            val text = BarText.of(phone, room, w, h, v, shown, now)
            if (v.home == null || isNamed(text.heads)) return@eachWarned
            val note = headNotes(phone, v, v.buses(now), v.old(now)).last().text
            val column = (w - 46f) / shown.size - 16f - (shown.size - 1)
            val widest = (20 downTo 4).map { it / 20f }.firstOrNull { k -> shown.all { room.timeRowHolds(phone, it, k, column) } } ?: 0.2f
            val fits =
                scales(room, 0.8f, text.words).filter { k ->
                    val rows = rowsNaming(room, v, note, k, w - 62f) ?: return@filter false
                    val under =
                        text.under.maxOf { lines ->
                            lines.map { room.tall(it.sp / text.words * k) }.sum() + if (lines.firstOrNull()?.tone == Tone.Ink) 2f else 0f
                        }
                    rows * room.tall(11f * k) + room.digitsTall(20f * minOf(k, widest)) + under <= h
                }
            if (fits.isNotEmpty()) lost += "$at: ${text.heads.words()} at ${text.words}, though the name fits at ${fits.first()}"
        }
        assertEquals("${lost.size} lost", "", lost.joinToString("\n"))
    }

    @Test
    fun aHomeWidgetWithNoBusesDropsTheStopsNameOnlyWhereItDoesNotFit() {
        val lost = mutableListOf<String>()
        each(minis + shortMinis + bars) { size, w, h, room, zh ->
            val v = view(zh, home = true, emptyList(), fetched = now - 600_000)
            val isBar = w >= 220f
            val (across, tall) = if (isBar) w - 62f to h else w - 24f to h - 8f
            val notes = oldNotes(phone, v)
            val lines = homeWithoutBuses(room, v, notes, v.problem(now).takeIf { isBar }, across, tall)!!
            if (isNamed(listOf(lines))) return@each
            val message = lines.filter { it.sp > lines[0].sp }
            val drawn = lines[0].sp / 11f
            val fits =
                scales(room, 0.3f, drawn).filter { k ->
                    val rows = rowsNaming(room, v, notes.last(), k, across) ?: return@filter false
                    val said = message.map { it.copy(sp = it.sp / drawn * k) }
                    said.all { room.holds(it.text, it.sp, across * if (it.rows > 1) it.rows * 0.85f else 1f) } &&
                        rows * room.tall(11f * k) + said.map { room.tall(it.sp) * it.rows }.sum() <= tall
                }
            if (fits.isNotEmpty()) lost += "$size: ${lines.map { it.text }} at $drawn, though the name fits at ${fits.first()}"
        }
        assertEquals("${lost.size} lost", "", lost.joinToString("\n"))
    }

    @Test
    fun theCombinedWidgetDropsTheStopsNameOnlyWhereItDoesNotFit() {
        val lost = mutableListOf<String>()
        eachWarned((180..500 step 20).map { it.toFloat() to 300f }) { at, w, _, room, v ->
            val notes = headNotes(phone, v, v.buses(now), v.old(now))
            val label = v.home?.label
            val heads = label?.let { listOf("$it · ${names[1]}") } ?: names
            val row = labelledNote(room, heads, label, notes, w - 32f)
            if (isNamed(listOf(row))) return@eachWarned
            val whole = listOfNotNull(label, names[1], notes.last().text).joinToString(" · ")
            val fits = scales(room, 0.8f, row[0].sp / 11f).filter { room.holds(whole, 11f * it, w - 32f) }
            if (fits.isNotEmpty()) lost += "$at: ${row.words}, though the name fits at ${fits.first()}"
        }
        assertEquals("${lost.size} lost", "", lost.joinToString("\n"))
    }

    @Test
    fun aWarningCostsTheStopsNameBeforeTheLaterTimes() {
        fun bar(w: Float, h: Float, font: Float, home: Boolean = true): Pair<String, List<String>> {
            val v = view(zh = false, home, withBuses.getValue("two live"), now - 200_000)
            val text = BarText.of(phone, room(font), w, h, v, v.buses(now), now)
            return text.heads.words() to text.under[0].map { it.text }
        }
        val whole = listOf("Next University Hall", "then 12:00, 12:12")
        assertEquals("Near home · PGP Foyer · Times may be old · 11:46" to whole, bar(373f, 100f, 1f))
        assertEquals("Times may be old · 11:46" to whole, bar(373f, 100f, 1f, home = false))
        assertEquals("Near home · PGP Foyer\nTimes may be old · 11:46" to listOf("Next University Hall", "then 12:00"), bar(220f, 102f, 1f))
        assertEquals("Near home · PGP Foyer · Times may be old" to whole.take(1), bar(300f, 60f, 1f))
        assertEquals("Near home · Times may be old" to whole.take(1), bar(373f, 100f, 2f))
        assertEquals("Near home · Times may be old" to emptyList<String>(), bar(300f, 60f, 2f))
    }

    @Test
    fun aSmallWidgetWithRoomKeepsTheStopAndTheNextStopBesideAWarning() {
        val v = view(zh = false, home = true, withBuses.getValue("two live"), now - 200_000)
        for (font in listOf(0.85f, 1f, 1.3f, 2f)) {
            val text = MiniText.of(phone, room(font), 110f, 102f, v, v.buses(now).first(), now)
            assertEquals("Near home\nPGP Foyer\nTimes may be old", text.heads.words())
            assertEquals("Next University Hall", text.under?.text)
        }
    }

    @Test
    fun aShortSmallWidgetAwayFromHomeNamesTheStopBesideTheWarning() {
        fun mini(w: Float, h: Float, error: String?): MiniText {
            val v = view(zh = false, home = false, withBuses.getValue("two live"), if (error == null) now - 200_000 else now, error)
            return MiniText.of(phone, room(1f), w, h, v, v.buses(now).first(), now)
        }
        assertEquals("PGP Foyer · Offline", mini(160f, 60f, "Offline").heads.words())
        assertEquals("PGP Foyer · Times may be old", mini(200f, 60f, null).heads.words())
        assertEquals("PGP Foyer · Offline", mini(160f, 70f, "Offline").heads.words())
        assertEquals("Next University Hall", mini(160f, 70f, "Offline").under?.text)
        assertEquals("Prince George's Park Foyer\nOffline", mini(160f, 102f, "Offline").heads.words())
    }

    @Test
    fun aShortSmallWidgetNearHomeGivesUpItsClockBeforeTheStop() {
        val v = view(zh = false, home = true, withBuses.getValue("two live"), error = "Offline")
        val text = MiniText.of(phone, room(1f), 219f, 60f, v, v.buses(now).first(), now)
        assertEquals("Near home · PGP Foyer · Offline", text.heads.words())
        assertFalse(text.clock)
    }

    @Test
    fun aSmallWidgetKeepsTheClockBesideAFailedRefreshButNotBesideOldTimes() {
        for (home in listOf(false, true)) for ((why, asked) in warned) {
            val v = view(zh = false, home, withBuses.getValue("two live"), asked.first, asked.second)
            assertEquals(why, !v.old(now), MiniText.of(phone, room(1f), 200f, 102f, v, v.buses(now).first(), now).clock)
        }
    }

    @Test
    fun aHeaderKeepsTheLabelBesideAWarning() = eachNoted { size, w, room, label, notes ->
        for (buttons in listOf(32f, 66f)) {
            val at = "$buttons of buttons, $size"
            val head = NotedHead.of(room, names, label, notes, w - 28f - buttons, w - 28f, 38f)
            val all = listOfNotNull(head.top) + head.under
            assertTrue(at, all.any { it.text.startsWith(label) })
            assertTrue(at, all.any { line -> notes.any { it.text == line.text && it.tone == line.tone } })
            assertTrue(at, all.any { names[1] in it.text || names[0] in it.text })
            head.top?.let { assertTrue(at, room.holds(it.text, it.sp, w - 28f - buttons, it.bold) && room.tall(it.sp) <= 30f) }
            for (line in head.under) assertTrue("$at: $line", room.holds(line.text, line.sp, w - 28f, line.bold))
            assertTrue(at, head.under.map { room.tall(it.sp) }.sum() <= 38f)
        }
    }

    @Test
    fun aHeaderInOneRowKeepsTheLabelBesideAWarning() = eachNoted { at, w, room, label, notes ->
        if (w < 220f) return@eachNoted
        val row = NotedRow.of(room, names, label, notes, w - 60f)
        val wide = row.beside.map { room.wide(it.text, it.sp, it.bold) }
        val left = w - 66f - if (row.isStacked) wide.max() else wide.sum()
        assertTrue(at, row.beside[0].text.startsWith(label))
        assertTrue(at, notes.any { it.text == row.beside[1].text && it.tone == row.beside[1].tone })
        assertTrue("$at: $row", room.holds(row.name.text, row.name.sp, left, bold = true))
        assertTrue(at, row.beside.map { room.tall(it.sp) }.let { if (row.isStacked) it.sum() else it.max() } <= 30f)
    }

    @Test
    fun theCombinedWidgetKeepsTheLabelBesideAWarning() = eachNoted { at, w, room, label, notes ->
        if (w < 220f) return@eachNoted
        val line = labelledNote(room, listOf("$label · ${names[1]}"), label, notes, w - 32f)
        assertTrue(at, line[0].text == "$label · " || line[0].text == "$label · ${names[1]} · ")
        assertTrue(at, notes.any { it.text == line[1].text })
        assertTrue(at, room.holds(line[0].text + line[1].text, line[1].sp, w - 32f))
    }

    @Test
    fun theCombinedWidgetGivesUpTheWarningsTimeThenTheStop() {
        val buses = withBuses.getValue("two live")
        fun head(w: Float, home: Boolean): String {
            val v = view(zh = false, home, buses, now - 200_000)
            return drawnWords(phone, 1f) { NearbyPair(v, w, WidgetLook(Phase.entries.first(), dark = false).ground, now) }
                .take(2)
                .joinToString("")
        }
        assertEquals("Next buses · Prince George's Park Foyer · Times may be old · 11:46", head(500f, home = false))
        assertEquals("PGP Foyer · Times may be old · 11:46", head(220f, home = false))
        assertEquals("PGP Foyer · Times may be old", head(155f, home = false))
        assertEquals("Times may be old", head(100f, home = false).removeSuffix("D2"))
        assertEquals("Near home · PGP Foyer · Times may be old · 11:46", head(300f, home = true))
        assertEquals("Near home · PGP Foyer · Times may be old", head(220f, home = true))
        assertEquals("Near home · Times may be old", head(150f, home = true))
    }

    @Test
    fun aNewTextSizeRedrawsTheWidgets() {
        val at = { scale: Float -> widgetsDrawnFor(Configuration().apply { fontScale = scale }) }
        assertEquals(at(1f), at(1f))
        assertNotEquals(at(1f), at(1.3f))
    }

    @Test
    fun aWideEnoughHeaderKeepsTheWarningWhereItWas() {
        val v = view(zh = false, home = true, withBuses.getValue("two live"), now - 200_000)
        val head = NotedHead.of(room(1f), names, "Near home", headNotes(phone, v, v.buses(now), true), 280f, 312f, 38f)
        assertEquals("Times may be old · 11:46", head.top?.text)
        assertEquals(Tone.Late, head.top?.tone)
        assertEquals(listOf("Near home · PGP Foyer"), head.under.map { it.text })
    }
}
