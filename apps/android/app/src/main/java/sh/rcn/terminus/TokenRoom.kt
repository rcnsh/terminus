package sh.rcn.terminus

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class TokenNotKept(val full: Boolean, cause: Throwable? = null) : Exception("the token cannot be kept", cause) {
    fun said(): String = L.s(if (full) DeviceKind.word(R.string.no_space_left) else R.string.something_wrong)
}

class TokenRoom(private val freeBytes: () -> Long, private val makeKey: () -> Unit) {
    suspend fun <T> before(ask: suspend () -> T): T {
        withContext(Dispatchers.IO) { check() }
        return ask()
    }

    private fun check() {
        if (full()) throw TokenNotKept(full = true)
        try {
            makeKey()
        } catch (e: Exception) {
            throw TokenNotKept(full(), e)
        }
    }

    private fun full() = freeBytes() < NEEDED_BYTES

    private companion object {
        const val NEEDED_BYTES = 256 * 1024L
    }
}
