package sh.rcn.terminus.phone

import androidx.glance.GlanceId
import androidx.glance.appwidget.state.updateAppWidgetState
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.junit.Assert.assertEquals
import org.junit.Test
import sh.rcn.terminus.NearbyReply
import sh.rcn.terminus.Store
import sh.rcn.terminus.widget.Mode
import sh.rcn.terminus.widget.NearbyShared
import sh.rcn.terminus.widget.UPDATING
import sh.rcn.terminus.widget.WidgetModes

internal fun widgetId(id: Int): GlanceId =
    Class.forName("androidx.glance.appwidget.AppWidgetId")
        .getDeclaredConstructor(Int::class.javaPrimitiveType)
        .apply { isAccessible = true }
        .newInstance(id) as GlanceId

class NearbyOrderTest {
    private enum class End {
        Works,
        Fails,
        Stops,
    }

    private data class Try(val tapped: Boolean, val end: End)

    private val kinds = listOf(false, true).flatMap { tapped -> End.entries.map { Try(tapped, it) } }

    private fun tries(n: Int): List<List<Try>> = if (n == 0) listOf(emptyList()) else tries(n - 1).flatMap { t -> kinds.map { t + it } }

    private fun orders(n: Int, begun: Int = 0, out: Set<Int> = emptySet()): List<List<Int>> {
        if (begun == n && out.isEmpty()) return listOf(emptyList())
        val begins = if (begun < n) orders(n, begun + 1, out + begun).map { listOf(begun) + it } else emptyList()
        return begins + out.flatMap { i -> orders(n, begun, out - i).map { listOf(i) + it } }
    }

    private fun expected(tries: List<Try>, steps: List<Int>): Pair<String?, String?> {
        val ours = steps.drop(steps.lastIndexOf(SWITCH) + 1)
        val begun = ours.filter { i -> steps.count { it == i } == 1 || ours.count { it == i } == 2 }.toSet()
        val ended = begun.filter { i -> ours.count { it == i } == 2 }
        val heard = ended.filter { tries[it].end != End.Stops }
        val board = heard.filter { tries[it].end == End.Works }.maxOrNull()
        val newest = heard.maxOrNull()
        val tapHeard = heard.filter { tries[it].tapped }.maxOrNull() ?: -1
        val waits = begun.any { it !in ended && tries[it].tapped && it > tapHeard }
        return board?.let { "S$it" } to if (waits) UPDATING else newest?.takeIf { tries[it].end == End.Fails }?.let { "Failed $it." }
    }

    private val p = RealPhone()
    private val service = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val store = Store(p.app)
    private var accounts = 0

    private val combined = widgetId(77)

    private suspend fun refreshes(tapped: Boolean, isCombined: Boolean) =
        when {
            !isCombined -> NearbyShared.refresh(p.app, fresh = false, tapped = tapped)
            tapped -> WidgetModes.show(p.app, combined, Mode.Nearby, fresh = false)
            else -> {
                updateAppWidgetState(p.app, combined) { it[WidgetModes.MODE] = Mode.Nearby.id }
                WidgetModes.refresh(p.app, listOf(combined), Mode.Nearby)
            }
        }

    private fun shown() = NearbyReply.kept(store.nearbyJson)?.stops?.single()?.code to NearbyShared.says(store)

    private fun wrong(tries: List<Try>, order: List<Int>, isCombined: Boolean): String? {
        store.pairWith("account ${accounts++}")
        val jobs = mutableMapOf<Int, Job>()
        val asks = mutableMapOf<Int, FakeConn>()
        var wrong: String? = null
        order.forEachIndexed { at, i ->
            val before = Net.open()
            val ask = asks[i]
            when {
                i == SWITCH -> store.pairWith("account ${accounts++}")
                ask == null -> jobs[i] = service.launch { refreshes(tries[i].tapped, isCombined) }
                tries[i].end == End.Works ->
                    ask.reply.complete(Reply(200, """{"stops":[{"stop":{"code":"S$i","name":"S$i"},"board":[]}]}"""))
                tries[i].end == End.Fails -> ask.reply.complete(Reply(500, """{"error":"Failed $i"}"""))
                else -> jobs.getValue(i).cancel()
            }
            Net.settle()
            if (i != SWITCH && ask == null) asks[i] = Net.open().single { it !in before }
            val steps = order.take(at + 1)
            val (want, got) = expected(tries, steps) to shown()
            if (wrong == null && want != got) wrong = "$tries after $steps: $got, not $want"
        }
        return wrong
    }

    private fun everyOrder(name: String, all: List<Pair<List<Try>, List<Int>>>, isCombined: Boolean) {
        val wrong = all.mapNotNull { (tries, order) -> wrong(tries, order, isCombined) }
        println("ORDERS $name: ${wrong.size} of ${all.size} wrong")
        assertEquals("${wrong.size} of ${all.size} orders", "", wrong.take(20).joinToString("\n"))
    }

    private fun run(name: String, n: Int, orders: List<List<Int>>, isCombined: Boolean = false) =
        try {
            everyOrder(name, tries(n).flatMap { t -> orders.map { t to it } }, isCombined)
        } finally {
            service.cancel()
            close(p.vm)
        }

    @Test fun twoRefreshesInEveryOrder() = run("two", 2, orders(2))

    @Test fun threeRefreshesInEveryOrder() = run("three", 3, orders(3))

    @Test
    fun twoRefreshesInEveryOrderWithAnotherAccountSigningIn() =
        run("two, another account", 2, orders(2).flatMap { o -> (0..o.size).map { o.take(it) + SWITCH + o.drop(it) } })

    @Test fun theCombinedWidgetInEveryOrderOfTwo() = run("combined, two", 2, orders(2), isCombined = true)

    @Test fun theCombinedWidgetInEveryOrderOfThree() = run("combined, three", 3, orders(3), isCombined = true)

    private companion object {
        const val SWITCH = -1
    }
}
