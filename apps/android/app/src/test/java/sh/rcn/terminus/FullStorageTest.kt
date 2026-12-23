package sh.rcn.terminus

import androidx.work.Configuration
import androidx.work.RunnableScheduler
import org.junit.Assert.assertEquals
import org.junit.Test

class FullStorageTest {
    private object NoSchedule : RunnableScheduler {
        override fun scheduleWithDelay(delayInMillis: Long, runnable: Runnable) = Unit

        override fun cancel(runnable: Runnable) = Unit
    }

    @Test
    fun aStoreBackgroundWorkCannotOpenIsReportedAndNotThrown() {
        val told = mutableListOf<Throwable>()
        val full = IllegalStateException("The file system on the device is in a bad state.")
        val builder = Configuration.Builder().setRunnableScheduler(NoSchedule)
        builder.surviving { told += it }.initializationExceptionHandler?.accept(full)
        assertEquals(listOf<Throwable>(full), told)
    }
}
