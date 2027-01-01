package sh.rcn.terminus.widget

import android.content.Context

internal class Tap(private val ctx: Context, val askedAt: Long = System.currentTimeMillis(), private val onEnd: () -> Unit = {}) {
    private var isOut = true

    init {
        TapsOut.begin(ctx, this)
    }

    fun end(): Boolean {
        if (!isOut) return false
        isOut = false
        onEnd()
        TapsOut.end(ctx, this)
        return true
    }
}

internal object TapsOut {
    const val LONGEST_MS = 17_000L

    var armEnd: (Context, Long?) -> Unit = Refresher::armTapEnd

    private val limits = mutableMapOf<Tap, Long>()

    fun isOut(askedAt: Long?, now: Long): Boolean = askedAt != null && now - askedAt in 0 until LONGEST_MS

    fun begin(ctx: Context, tap: Tap) =
        synchronized(this) {
            limits[tap] = tap.askedAt + LONGEST_MS
            armEnd(ctx, limits.values.max())
        }

    fun end(ctx: Context, tap: Tap) =
        synchronized(this) {
            limits -= tap
            armEnd(ctx, limits.values.maxOrNull())
        }

    fun forget(ctx: Context) =
        synchronized(this) {
            limits.clear()
            armEnd(ctx, null)
        }
}
