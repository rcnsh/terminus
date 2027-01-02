package sh.rcn.terminus.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.BoardRow
import sh.rcn.terminus.LaterBus
import sh.rcn.terminus.NearHome
import sh.rcn.terminus.NearbyReply
import sh.rcn.terminus.NearbyStop
import sh.rcn.terminus.TestStrings
import sh.rcn.terminus.parseInstant
import sh.rcn.terminus.widget.BarText
import sh.rcn.terminus.widget.HomeTitle
import sh.rcn.terminus.widget.HomeWords
import sh.rcn.terminus.widget.MiniText
import sh.rcn.terminus.widget.NearbyView
import sh.rcn.terminus.widget.TextRoom
import sh.rcn.terminus.widget.homeUnderTitleScale
import sh.rcn.terminus.widget.homeWords

class NearbyHomeFitTest {
    init {
        TestStrings.install()
    }

    private val phone = App()
    private val night = parseInstant("2027-01-01T15:50:00Z")!!
    private val morning = parseInstant("2027-01-01T23:15:00Z")!!
    private val monday = parseInstant("2027-01-03T23:40:00Z")!!

    private fun first(svc: String, at: Long) = BoardRow(svc, null, "", running = false, resumesAtMs = at, towards = listOf("TCOMS"))

    private fun live(svc: String, etaS: Int) =
        BoardRow(
            svc,
            etaS,
            "live",
            towards = listOf("TCOMS"),
            later = listOf(LaterBus(etaS + 600, "live"), LaterBus(etaS + 1_300, "live")),
        )

    private fun board(home: Boolean, zh: Boolean, vararg rows: BoardRow): NearbyView {
        val from = NearHome(if (zh) "家附近" else "Near home", "", "").takeIf { home }
        val stop = NearbyStop("PGPR", "PGP Foyer", null, true, rows.toList(), longName = "Prince George's Park Foyer")
        return NearbyView.of(true, NearbyReply(listOf(stop), from), null, night, null, 0, night)
    }

    private fun room(font: Float): TextRoom {
        val dp = { sp: Float -> minOf(sp * font, 12f * font + (sp - 12f) * 1.25f).takeIf { sp > 12f } ?: (sp * font) }
        return TextRoom(dp) { text, sp, _ -> text.sumOf { if (it.code > 0x2E80) 1.0 else 0.58 }.toFloat() * dp(sp) }
    }

    private fun bar(v: NearbyView, w: Float, h: Float, font: Float = 1f) =
        BarText.of(phone, room(font), w, h, v, v.buses(night).take(2), night)

    private fun mini(v: NearbyView, w: Float, h: Float, font: Float = 1f) =
        MiniText.of(phone, room(font), w, h, v, v.buses(night).first(), night)

    private fun inEachLanguage(check: (zh: Boolean) -> Unit) {
        for (zh in listOf(false, true)) {
            TestStrings.install(if (zh) "values-zh" else "values")
            check(zh)
        }
        TestStrings.install()
    }

    private val bars = listOf(220f to 50f, 220f to 102f, 276f to 51f, 373f to 100f)
    private val fonts = listOf(0.85f, 1f, 1.3f, 2f)

    @Test
    fun aHomeBarWithOneServiceSaysItsFirstBusIsTomorrow() {
        val v = board(home = true, zh = false, first("D2", morning))
        val text = bar(v, 373f, 100f)
        assertEquals("Near home · PGP Foyer", text.heads.words())
        assertEquals(listOf("Next TCOMS", "Starts tomorrow"), text.under.single().map { it.text })
        assertEquals(1f to 1f, text.time to text.words)
    }

    @Test
    fun aHomeBarKeepsTheDayAndTheLabelAtEverySize() = inEachLanguage { zh ->
        val one = board(home = true, zh, first("D2", morning))
        val two = board(home = true, zh, first("D2", morning), first("R1", monday))
        for ((w, h) in bars) for (font in fonts) for (v in listOf(one, two)) {
            val at = "$w x $h at $font, zh=$zh"
            val text = bar(v, w, h, font)
            assertTrue(at, text.heads.words().startsWith(v.home!!.label))
            assertTrue(
                at,
                text.under[0].last().text in if (zh) listOf("明天开始运营", "明天", "周六") else listOf("Starts tomorrow", "Tomorrow", "Sat"),
            )
            if (v === two)
                assertTrue(
                    at,
                    text.under[1].last().text in if (zh) listOf("星期一开始运营", "星期一", "周一") else listOf("Starts Monday", "Monday", "Mon"),
                )
            assertTrue(at, room(font).tall(11f * text.words) + text.columnsTall <= h)
        }
    }

    @Test
    fun aHomeBarKeepsTheLaterTimesOfEveryBus() {
        val v = board(home = true, zh = false, live("D2", 240), live("A2", 420))
        val text = bar(v, 373f, 100f)
        assertEquals("Near home · PGP Foyer", text.heads.words())
        assertEquals(listOf("then 12:04, 12:15", "then 12:07, 12:18"), text.under.map { it.last().text })
        val short = bar(v, 220f, 50f)
        assertEquals("Near home · PGP Foyer", short.heads.words())
        assertEquals(listOf(listOf("Next TCOMS"), listOf("Next TCOMS")), short.under.map { u -> u.map { it.text } })
    }

    @Test
    fun aBarMeasuredFromHereHasNoLabel() {
        val text = bar(board(home = false, zh = false, live("D2", 240)), 373f, 100f)
        assertTrue(text.heads.isEmpty())
        assertEquals(listOf("Next TCOMS", "then 12:04, 12:15"), text.under.single().map { it.text })
    }

    @Test
    fun aSmallHomeWidgetKeepsTheDayAndGivesTheStopItsOwnLine() = inEachLanguage { zh ->
        val v = board(home = true, zh, first("D2", morning))
        for ((w, h) in listOf(110f to 50f, 110f to 102f, 160f to 102f)) for (font in fonts) {
            val at = "$w x $h at $font, zh=$zh"
            val text = mini(v, w, h, font)
            assertTrue(at, text.heads.words().startsWith(v.home!!.label))
            assertTrue(at, room(font).holds(text.heads[0].words, 11f * text.words, w - 24f))
            assertTrue(at, text.under!!.text in if (zh) listOf("明天开始运营", "明天", "周六") else listOf("Starts tomorrow", "Tomorrow", "Sat"))
            if (h > 100f) assertTrue(at, "PGP Foyer" in text.heads.words())
        }
    }

    @Test
    fun aNarrowHeaderGivesUpTheClockBeforeTheLabel() {
        val words = { width: Float -> homeWords(room(1f), "Near home", "11:50", width) }
        assertEquals(
            listOf(HomeWords.NowAndClock, HomeWords.Clock, HomeWords.Label, HomeWords.UnderTitle),
            listOf(200f, 130f, 84f, 16f).map(words),
        )
        for (font in fonts) assertTrue(room(font).holds("Near home", 11f * homeUnderTitleScale(room(font), "Near home", 82f, 38f), 82f))
    }

    @Test
    fun aHomeTitleShortensBeforeItIsCut() {
        val names = listOf("Prince George's Park Foyer", "PGP Foyer")
        val title = { width: Float -> HomeTitle.of(room(1f), names, "Near home", "11:50", width) }
        assertEquals(HomeTitle(names[0], HomeWords.NowAndClock), title(420f))
        assertEquals(HomeTitle(names[1], HomeWords.NowAndClock), title(300f))
        assertEquals(HomeTitle(names[1], HomeWords.Label), title(160f))
    }
}
