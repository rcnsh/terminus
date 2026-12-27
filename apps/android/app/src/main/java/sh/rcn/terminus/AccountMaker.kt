package sh.rcn.terminus

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

sealed interface NewAccount {
    data object Making : NewAccount

    data class Failed(val why: String, val outdated: Boolean = false) : NewAccount
}

internal class AccountMaker(
    private val scope: CoroutineScope,
    private val make: suspend () -> Boolean,
    private val why: (Exception) -> NewAccount.Failed,
    private val show: (NewAccount?) -> Unit,
    private val late: (Boolean) -> Unit,
    private val lateMs: Long = 3_000,
) {
    private var call: Deferred<Boolean>? = null

    fun start(): Deferred<Boolean> =
        call?.takeIf { it.isActive }
            ?: scope
                .async {
                    show(NewAccount.Making)
                    try {
                        make().also { show(null) }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        show(why(e))
                        false
                    }
                }
                .also { call = it }

    suspend fun awaitCurrent() = call?.await()

    suspend fun made(): Boolean {
        val going = start()
        val timer = scope.launch {
            delay(lateMs)
            late(true)
        }
        try {
            return going.await()
        } finally {
            timer.cancel()
            late(false)
        }
    }

    fun forget() {
        call?.cancel()
        call = null
    }
}

enum class Leaving {
    SKIP,
    LAST_BUTTON,
}

internal class SetupLeave(
    private val scope: CoroutineScope,
    private val account: suspend () -> Boolean,
    private val show: (Leaving?) -> Unit,
) {
    private var going = false

    fun start(from: Leaving, left: () -> Unit, stayed: () -> Unit) {
        if (going) return
        going = true
        show(from)
        scope.launch {
            var has = false
            try {
                has = account()
            } finally {
                if (!has) over()
            }
            if (has) left() else stayed()
        }
    }

    fun over() {
        going = false
        show(null)
    }
}
