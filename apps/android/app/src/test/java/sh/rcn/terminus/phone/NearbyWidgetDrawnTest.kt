package sh.rcn.terminus.phone

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Composition
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Recomposer
import androidx.glance.Applier
import androidx.glance.Emittable
import androidx.glance.EmittableWithChildren
import androidx.glance.LocalContext
import androidx.glance.appwidget.RemoteViewsRoot
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.text.EmittableText
import kotlin.coroutines.EmptyCoroutineContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.BoardRow
import sh.rcn.terminus.NearHome
import sh.rcn.terminus.NearbyReply
import sh.rcn.terminus.NearbyStop
import sh.rcn.terminus.TestStrings
import sh.rcn.terminus.ui.Phase
import sh.rcn.terminus.widget.LocalTextRoom
import sh.rcn.terminus.widget.Mode
import sh.rcn.terminus.widget.NearbyControls
import sh.rcn.terminus.widget.NearbyLayout
import sh.rcn.terminus.widget.NearbyPair
import sh.rcn.terminus.widget.NearbyRefreshAction
import sh.rcn.terminus.widget.NearbyView
import sh.rcn.terminus.widget.UPDATING
import sh.rcn.terminus.widget.WidgetLook
import sh.rcn.terminus.widget.nearbySpoken

internal fun drawnWords(phone: App, font: Float, widget: @Composable () -> Unit): List<String> {
    val root = RemoteViewsRoot(50)
    val drawn = Composition(Applier(root), Recomposer(EmptyCoroutineContext))
    drawn.setContent {
        CompositionLocalProvider(LocalContext provides phone, LocalTextRoom provides estimatedRoom(font), content = widget)
    }
    fun read(e: Emittable): List<String> =
        when (e) {
            is EmittableText -> listOf(e.text)
            is EmittableWithChildren -> e.children.flatMap(::read)
            else -> emptyList()
        }
    return read(root).also { drawn.dispose() }
}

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
}
