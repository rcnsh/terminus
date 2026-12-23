package sh.rcn.terminus

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope

internal interface AccountPhone {
    val current: Boolean

    suspend fun me(): Me

    suspend fun profile(): Tagged

    fun show(me: Me)

    fun show(profile: Tagged)

    suspend fun signedOut(by: Exception): Boolean

    fun noProfile(why: Exception)
}

internal suspend fun readAccount(phone: AccountPhone): Boolean = coroutineScope {
    val asked = async { reply { phone.me() } }
    val beside = async { reply { phone.profile() } }
    val me = asked.await()
    val refused = me.exceptionOrNull() as? Exception
    if (refused != null) {
        if (phone.signedOut(by = refused)) {
            beside.cancel()
            return@coroutineScope false
        }
    } else if (phone.current) phone.show(me.getOrThrow())
    val profile = if ((refused as? ApiError)?.status == 401) Result.failure(refused) else beside.await()
    beside.cancel()
    if (!phone.current) return@coroutineScope false
    val failed = profile.exceptionOrNull() as? Exception
    if (failed == null) phone.show(profile.getOrThrow())
    else {
        if (phone.signedOut(by = failed)) return@coroutineScope false
        phone.noProfile(failed)
    }
    true
}

private suspend fun <T> reply(ask: suspend () -> T): Result<T> =
    try {
        Result.success(ask())
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Result.failure(e)
    }
