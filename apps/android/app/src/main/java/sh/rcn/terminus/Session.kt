package sh.rcn.terminus

import android.content.Context
import androidx.annotation.StringRes
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import sh.rcn.terminus.widget.Refresher
import sh.rcn.terminus.widget.forgetWidgets

object Session {
    private val ended = MutableSharedFlow<Unit>(extraBufferCapacity = 1)

    val signedOut: SharedFlow<Unit> = ended

    private val replaced = MutableSharedFlow<Unit>(extraBufferCapacity = 1)

    val paired: SharedFlow<Unit> = replaced

    fun nowPaired() = replaced.tryEmit(Unit)

    suspend fun rejected(ctx: Context, token: String?): Boolean {
        if (token == null) return false
        val app = ctx.applicationContext
        val store = Store(app)
        if (!withContext(Dispatchers.IO) { store.signOutIf(token) }) return false
        Refresher.cancel(app)
        store.lastError = L.s(R.string.device_removed)
        runCatching { forgetWidgets(app) }
        ended.tryEmit(Unit)
        return true
    }

    suspend fun signedIn(ctx: Context) {
        val app = ctx.applicationContext
        withContext(Dispatchers.IO) { Store(app).forgetAnswers() }
        runCatching { forgetWidgets(app) }
    }

    fun clearLocal(ctx: Context) {
        Store(ctx).forgetTicket()
        clearLeftovers(ctx)
    }

    fun clearLeftovers(ctx: Context) {
        val app = ctx.applicationContext
        Store(app).clear()
        Refresher.cancel(app)
        CoroutineScope(Dispatchers.Default).launch { runCatching { forgetWidgets(app) } }
    }

    fun resumeLogouts(ctx: Context) {
        for (id in Store(ctx).pendingLogouts()) giveBack(ctx, id)
    }

    fun giveBack(ctx: Context, id: String) {
        val work =
            OneTimeWorkRequestBuilder<LogoutWorker>()
                .setInputData(LogoutWorker.input(id))
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .build()
        runCatching { WorkManager.getInstance(ctx).enqueueUniqueWork(id, ExistingWorkPolicy.KEEP, work) }
    }

    @StringRes
    fun message(reason: String?): Int? =
        when (reason) {
            Store.SIGNED_OUT_REMOVED -> DeviceKind.word(R.string.signed_out_removed)
            Store.SIGNED_OUT_KEY_LOST -> DeviceKind.word(R.string.signed_out_key_lost)
            else -> null
        }
}

internal class Logout(val token: String, val server: String, val replaced: Boolean)

class LogoutWorker(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
    override suspend fun doWork(): Result {
        val id = inputData.getString(PENDING)
        val store = Store(applicationContext)
        try {
            val session =
                if (id != null) store.logout(id)
                else inputData.getString(TOKEN)?.let { Logout(it, inputData.getString(SERVER) ?: BuildConfig.SITE, replaced = false) }
            if (session != null && Servers.ofSession(session.server) != null)
                Api(session.token).logout(session.server, session.replaced, discard = id != null && !session.replaced)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (e !is ApiError || e.status == 429 || e.status >= 500)
                return if (runAttemptCount < MAX_TRIES) Result.retry() else Result.success()
        }
        if (id != null) store.finishedLogout(id)
        return Result.success()
    }

    companion object {
        const val TOKEN = "token"
        const val SERVER = "server"
        const val PENDING = "pending"
        private const val MAX_TRIES = 10

        fun input(id: String) = workDataOf(PENDING to id)
    }
}
