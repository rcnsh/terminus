package sh.rcn.terminus

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async

sealed interface NewAccount {
    data object Making : NewAccount

    data class Failed(val why: String, val outdated: Boolean = false) : NewAccount
}

internal class AccountMaker(
    private val scope: CoroutineScope,
    private val make: suspend () -> Unit,
    private val why: (Exception) -> NewAccount.Failed,
    private val show: (NewAccount?) -> Unit,
) {
    private var call: Deferred<Boolean>? = null

    fun start(): Deferred<Boolean> =
        call?.takeIf { it.isActive }
            ?: scope
                .async {
                    show(NewAccount.Making)
                    try {
                        make()
                        show(null)
                        true
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        show(why(e))
                        false
                    }
                }
                .also { call = it }

    fun forget() {
        call?.cancel()
        call = null
    }
}
