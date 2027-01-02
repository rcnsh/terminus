@file:Suppress("INVISIBLE_MEMBER", "INVISIBLE_REFERENCE")

package sh.rcn.terminus.ui

import android.content.Context
import android.content.ContextWrapper
import android.content.res.Configuration
import android.content.res.Resources
import android.util.TypedValue
import androidx.compose.runtime.AbstractApplier
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Composition
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.currentComposer
import androidx.compose.runtime.tooling.CompositionData
import androidx.compose.runtime.tooling.CompositionGroup
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.node.Owner
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalImageVectorCache
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalOwner
import androidx.compose.ui.platform.LocalResourceIdCache
import androidx.compose.ui.res.ImageVectorCache
import androidx.compose.ui.res.ResourceIdCache
import androidx.compose.ui.semantics.SemanticsModifier
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.SemanticsPropertyKey
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import java.lang.ref.WeakReference
import java.lang.reflect.Proxy
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.Board
import sh.rcn.terminus.BoardRow
import sh.rcn.terminus.FakePrefs
import sh.rcn.terminus.L
import sh.rcn.terminus.StartDay
import sh.rcn.terminus.StartWords
import sh.rcn.terminus.Starts
import sh.rcn.terminus.TestStrings

class StartsListTest {
    init {
        TestStrings.install()
    }

    private class NoApplier : AbstractApplier<Any>(Any()) {
        override fun insertTopDown(index: Int, instance: Any) {}

        override fun insertBottomUp(index: Int, instance: Any) {}

        override fun remove(index: Int, count: Int) {}

        override fun move(from: Int, to: Int, count: Int) {}

        override fun onClear() {}
    }

    private val words =
        object : Resources(null, null, null) {
            override fun getString(id: Int) = L.s(id)

            override fun getString(id: Int, vararg args: Any) = L.s(id, *args)

            override fun getConfiguration() = Configuration()

            override fun getValue(id: Int, out: TypedValue, resolveRefs: Boolean) {
                out.string = "icon.xml"
            }
        }

    private val kept = mutableListOf<Any>()

    private val look =
        Resources.Theme::class.java.declaredConstructors.first().run {
            isAccessible = true
            newInstance(*arrayOfNulls<Any>(parameterCount).also { if (parameterCount > 0) it[0] = words }) as Resources.Theme
        }

    private val blank = ImageVector.Builder(defaultWidth = 1.dp, defaultHeight = 1.dp, viewportWidth = 1f, viewportHeight = 1f).build()

    private val icon = WeakReference(ImageVectorCache.ImageVectorEntry(blank, 0).also { kept += it })

    private val icons =
        ImageVectorCache().also { cache ->
            val always =
                object : HashMap<Any, Any>() {
                    override fun get(key: Any): Any = icon
                }
            ImageVectorCache::class.java.getDeclaredField("map").apply { isAccessible = true }.set(cache, always)
        }

    private val phone =
        object : ContextWrapper(null) {
            override fun getResources(): Resources = words

            override fun getTheme() = look

            override fun getApplicationContext(): Context = this

            override fun getSharedPreferences(name: String, mode: Int) = FakePrefs()
        }

    private fun <T> fake(type: Class<T>): T =
        type.cast(
            Proxy.newProxyInstance(javaClass.classLoader, arrayOf(type)) { _, method, _ ->
                val out = method.returnType
                when {
                    out == Boolean::class.java -> false
                    out == Int::class.java -> 0
                    out == Long::class.java -> 0L
                    out == Float::class.java -> 1f
                    out == Density::class.java -> Density(1f)
                    out.isInterface -> fake(out)
                    else -> null
                }
            }
        )

    private class Drawn(val groups: List<CompositionGroup>) {
        private val held = groups.flatMap { it.data.toList() }
        private val said =
            held
                .filterIsInstance<Modifier>()
                .flatMap { it.foldIn(emptyList<Modifier.Element>()) { all, one -> all + one } }
                .filterIsInstance<SemanticsModifier>()
                .map { it.semanticsConfiguration }

        fun says(words: String) = words in held

        fun <T> all(key: SemanticsPropertyKey<T>): List<T> = said.mapNotNull { it.getOrNull(key) }.distinct()
    }

    private fun CompositionGroup.all(): List<CompositionGroup> = listOf(this) + compositionGroups.flatMap { it.all() }

    private fun <T> composed(content: @Composable () -> Unit, read: (List<CompositionGroup>) -> T): T = runBlocking {
        lateinit var data: CompositionData
        val recomposer = Recomposer(coroutineContext + BroadcastFrameClock())
        val composition = Composition(NoApplier(), recomposer)
        try {
            composition.setContent {
                data = currentComposer.compositionData
                CompositionLocalProvider(
                    LocalContext provides phone,
                    LocalConfiguration provides Configuration(),
                    LocalDensity provides Density(1f),
                    LocalLayoutDirection provides LayoutDirection.Ltr,
                    LocalResourceIdCache provides ResourceIdCache(),
                    LocalImageVectorCache provides icons,
                    LocalOwner provides fake(Owner::class.java),
                    content = content,
                )
            }
            read(data.compositionGroups.flatMap { it.all() })
        } finally {
            composition.dispose()
            recomposer.cancel()
        }
    }

    private val title = "1 service starts later"
    private val starts = Starts("Service starts", listOf(StartWords(0, title, listOf(StartDay("Tomorrow", null)))))
    private val later = BoardRow("R1", null, "unknown", running = false, resumesAtMs = Long.MAX_VALUE / 2)
    private val running = BoardRow("D1", null, "unknown")

    @Test
    fun aStartListSaysWhatItLacksWhetherItIsOpenAndWhichServiceIsPicked() {
        val note = "No live data for some services"
        fun list(alone: Boolean, picked: Picked? = null) =
            composed({ StartsList(starts.copy(note = note), listOf(later), 0, alone, picked = picked) {} }, ::Drawn)
        val closed = list(alone = false)
        assertTrue(closed.says(note) && closed.says(title))
        assertEquals(listOf("Closed"), closed.all(SemanticsProperties.StateDescription))
        assertFalse("open by itself", list(alone = true).says(title))
        assertEquals(listOf(true), list(alone = true, Picked("R1")).all(SemanticsProperties.Selected))
        assertEquals(listOf(false), list(alone = true, Picked("D1")).all(SemanticsProperties.Selected))
    }

    @Test
    fun aStopsPageHasAListForEachStopSoItClosesAcrossTheRoad() {
        fun keyed(code: String) =
            composed({
                BoardCard(Board(code, code, null, true, listOf(running, later), null, starts = starts), false, emptyMap(), emptyList()) {}
            }) { groups ->
                groups.filter { it.key == code }.any { group -> Drawn(group.all()).says(title) }
            }
        assertTrue(keyed("COM3") && keyed("COM3-OPP"))
    }
}
