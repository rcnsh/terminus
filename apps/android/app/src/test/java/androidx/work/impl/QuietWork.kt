@file:Suppress("RestrictedApi")

package androidx.work.impl

import android.content.Context
import androidx.work.*

class QuietWork(
    c: Context,
    k: Configuration,
    t: androidx.work.impl.utils.taskexecutor.TaskExecutor,
    d: WorkDatabase,
    s: List<Scheduler>,
    p: Processor,
    r: androidx.work.impl.constraints.trackers.Trackers,
) : WorkManagerImpl(c, k, t, d, s, p, r) {
    override fun enqueue(requests: List<WorkRequest>): Operation {
        queued += requests
        return none()
    }

    override fun enqueueUniqueWork(name: String, policy: ExistingWorkPolicy, requests: List<OneTimeWorkRequest>): Operation {
        if (name.startsWith(sh.rcn.terminus.Store.KEY_LOGOUT)) queued += requests
        return none()
    }

    override fun enqueueUniquePeriodicWork(name: String, policy: ExistingPeriodicWorkPolicy, request: PeriodicWorkRequest): Operation =
        none()

    override fun cancelUniqueWork(name: String): Operation = none()

    companion object {
        val queued = java.util.Collections.synchronizedList(mutableListOf<WorkRequest>())

        fun params(input: Data, attempts: Int = 0): WorkerParameters {
            val direct = java.util.concurrent.Executor { it.run() }
            return WorkerParameters(
                java.util.UUID.randomUUID(),
                input,
                emptyList(),
                WorkerParameters.RuntimeExtras(),
                attempts,
                0,
                direct,
                kotlin.coroutines.EmptyCoroutineContext,
                androidx.work.impl.utils.taskexecutor.WorkManagerTaskExecutor(direct),
                DefaultWorkerFactory,
                { _, _, _ -> throw UnsupportedOperationException() },
                { _, _, _ -> throw UnsupportedOperationException() },
            )
        }

        private fun none(): Operation =
            java.lang.reflect.Proxy.newProxyInstance(Operation::class.java.classLoader, arrayOf(Operation::class.java)) { _, _, _ -> null }
                as Operation

        fun install() {
            val u = Class.forName("sun.misc.Unsafe").getDeclaredField("theUnsafe").apply { isAccessible = true }.get(null)
            val made = u.javaClass.getMethod("allocateInstance", Class::class.java).invoke(u, QuietWork::class.java) as QuietWork
            setDelegate(made)
        }
    }
}
