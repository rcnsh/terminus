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
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import sh.rcn.terminus.widget.Refresher
import sh.rcn.terminus.widget.forgetWidgets

sealed interface SessionState {
    val generation: Int

    data class SignedOut(override val generation: Int, val reason: String? = null) : SessionState

    data class SettingUp(override val generation: Int) : SessionState {
        internal val edits = mutableSetOf<Job>()
    }

    data class Paired(override val generation: Int, val saving: List<Job> = emptyList()) : SessionState {
        internal var firstCard: Job? = null
        internal var firstDay: Job? = null
    }
}

object Session {
    suspend fun rejected(ctx: Context, token: String?): Boolean {
        if (token == null) return false
        val app = ctx.applicationContext
        val store = Store(app)
        return withContext(NonCancellable + Dispatchers.IO) {
            val generation =
                synchronized(Store) {
                    if (!store.signOutIf(token)) return@withContext false
                    Refresher.cancel(app)
                    store.lastError = L.s(R.string.device_removed)
                    store.session.value.generation
                }
            runCatching { forgetWidgets(app, generation) }
            true
        }
    }

    fun clearLocal(ctx: Context) {
        Store(ctx).forgetTicket()
        clearLeftovers(ctx)
    }

    fun clearLeftovers(ctx: Context) {
        val app = ctx.applicationContext
        val store = Store(app)
        val generation =
            synchronized(Store) {
                store.clear()
                Refresher.cancel(app)
                store.session.value.generation
            }
        CoroutineScope(Dispatchers.Default).launch { runCatching { forgetWidgets(app, generation) } }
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
