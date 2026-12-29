package sh.rcn.terminus

import android.content.Context
import java.io.File
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

internal class TicketFile(private val file: File) {
    fun read(server: String): String? {
        val lines = runCatching { file.readLines() }.getOrNull() ?: return null
        return lines.getOrNull(1)?.takeIf { lines[0] == server && it.isNotBlank() }
    }

    fun keep(server: String, ticket: String): Boolean {
        val next = File(file.path + ".new")
        return try {
            file.parentFile?.mkdirs()
            next.writeText("$server\n$ticket\n")
            next.renameTo(file)
        } catch (_: IOException) {
            next.delete()
            false
        }
    }

    fun forget() {
        file.delete()
    }

    companion object {
        const val PATH = "restore/ticket"

        fun of(ctx: Context) = TicketFile(File(ctx.filesDir, PATH))
    }
}

object RestoreTicket {
    private val asking = Mutex()

    @Volatile
    var revision = 0L
        private set

    suspend fun keep(ctx: Context, token: String? = Store(ctx).token, missingAt: Long? = null) {
        if (token == null) return
        val store = Store(ctx.applicationContext)
        asking.withLock {
            if (missingAt != null && missingAt != revision) return
            if (!withContext(Dispatchers.IO) { store.needsTicket(token, consumed = missingAt != null) }) return
            try {
                val ticket = Api(token).restoreTicket()
                withContext(Dispatchers.IO) { store.keepTicket(ticket, givenTo = token) }
                revision++
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {}
        }
    }
}
