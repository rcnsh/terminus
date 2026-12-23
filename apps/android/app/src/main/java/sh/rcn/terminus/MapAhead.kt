package sh.rcn.terminus

import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.delay

internal object Asking {
    private val open = AtomicInteger()

    val now: Boolean
        get() = open.get() > 0

    suspend fun <T> during(ask: suspend () -> T): T {
        open.incrementAndGet()
        try {
            return ask()
        } finally {
            open.decrementAndGet()
        }
    }
}

internal interface MapPhone {
    val ready: Boolean
    val asking: Boolean
    val metered: Boolean
    val savingBattery: Boolean

    suspend fun mapDue(): Boolean

    fun fetch()
}

internal class MapAhead(
    private val phone: MapPhone,
    private val begun: AtomicBoolean = BEGUN,
    private val cardMs: Long = 10_000,
    private val againMs: Long = 1_000,
) {
    suspend fun whileCardShows() {
        if (begun.get()) return
        delay(cardMs)
        if (!phone.ready || !phone.mapDue()) return
        while (phone.asking) delay(againMs)
        if (phone.metered || phone.savingBattery) return
        if (begun.compareAndSet(false, true)) phone.fetch()
    }

    private companion object {
        val BEGUN = AtomicBoolean()
    }
}
