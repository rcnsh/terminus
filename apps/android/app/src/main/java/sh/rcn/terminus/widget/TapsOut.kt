package sh.rcn.terminus.widget

import android.content.Context
import sh.rcn.terminus.Store

internal class Tap(private val ctx: Context, askedAt: Long = System.currentTimeMillis(), private val onEnd: () -> Unit = {}) {
    private val limit = TapsOut.begin(ctx, askedAt)
    private var isOut = true

    fun end(): Boolean {
        if (!isOut) return false
        isOut = false
        onEnd()
        TapsOut.end(ctx, limit)
        return true
    }
}

internal object TapsOut {
    const val LONGEST_MS = 17_000L

    var armEnd: (Context, Long?) -> Unit = Refresher::armTapEnd

    fun isOut(askedAt: Long?, now: Long): Boolean = askedAt != null && now - askedAt in 0 until LONGEST_MS

    fun begin(ctx: Context, askedAt: Long): Long {
        var limit = askedAt + LONGEST_MS
        keep(ctx) { out ->
            while (limit in out) limit++
            out + limit
        }
        return limit
    }

    fun end(ctx: Context, limit: Long) = keep(ctx) { it - limit }

    fun forget(ctx: Context) = keep(ctx) { emptySet() }

    suspend fun redraw(ctx: Context) {
        val now = System.currentTimeMillis()
        redrawWidgets(ctx)
        keep(ctx, now) { it }
    }

    suspend fun redrawIfAnyEnded(ctx: Context) {
        if (Store(ctx).tapLimits.any { it <= System.currentTimeMillis() }) redraw(ctx)
    }

    private fun keep(ctx: Context, now: Long = System.currentTimeMillis(), change: (Set<Long>) -> Set<Long>) =
        synchronized(this) {
            val store = Store(ctx)
            val out = change(store.tapLimits.filter { it - now in 1..2 * LONGEST_MS }.toSet())
            store.tapLimits = out
            armEnd(ctx, out.minOrNull())
        }
}
