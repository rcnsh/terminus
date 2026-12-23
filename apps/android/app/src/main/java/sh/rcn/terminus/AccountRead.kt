package sh.rcn.terminus

import kotlinx.coroutines.CancellationException

internal interface AccountPhone {
    suspend fun me(): Me

    suspend fun profile(): Tagged

    fun show(me: Me)

    fun show(profile: Tagged)

    suspend fun signedOut(by: Exception): Boolean

    fun noProfile(why: Exception)
}

internal suspend fun readAccount(phone: AccountPhone): Boolean {
    try {
        phone.show(phone.me())
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        if (phone.signedOut(by = e)) return false
    }
    try {
        phone.show(phone.profile())
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        if (phone.signedOut(by = e)) return false
        phone.noProfile(e)
    }
    return true
}
