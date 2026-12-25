@file:Suppress("INVISIBLE_MEMBER", "INVISIBLE_REFERENCE")
@file:OptIn(kotlinx.coroutines.InternalCoroutinesApi::class)

package kotlinx.coroutines.test.internal

import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.MainCoroutineDispatcher
import kotlinx.coroutines.internal.MainDispatcherFactory

object Pump : MainCoroutineDispatcher() {
    val queue = LinkedBlockingQueue<Runnable>()
    @Volatile var thread: Thread? = null
    override val immediate: MainCoroutineDispatcher = Now

    override fun dispatch(context: CoroutineContext, block: Runnable) {
        queue.add(block)
    }

    fun run(waitMs: Long): Boolean {
        val r = queue.poll(waitMs, TimeUnit.MILLISECONDS) ?: return false
        r.run()
        return true
    }

    object Now : MainCoroutineDispatcher() {
        override val immediate: MainCoroutineDispatcher
            get() = this

        override fun isDispatchNeeded(context: CoroutineContext) = Thread.currentThread() !== thread

        override fun dispatch(context: CoroutineContext, block: Runnable) {
            queue.add(block)
        }
    }
}

class TestMainDispatcherFactory : MainDispatcherFactory {
    override val loadPriority
        get() = Int.MAX_VALUE

    override fun createDispatcher(allFactories: List<MainDispatcherFactory>): MainCoroutineDispatcher = Pump
}
