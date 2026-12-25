package sh.rcn.terminus

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.runBlocking

internal fun <P> onScope(make: (CoroutineScope) -> P, test: suspend P.() -> Unit): Unit = runBlocking {
    val job = Job(coroutineContext[Job])
    make(CoroutineScope(coroutineContext + job)).test()
    job.cancel()
}
