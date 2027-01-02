package sh.rcn.terminus.ui

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test

class LineScrollTest {
    private val scroll = LineScroll()
    private var at = 0
    private val went = mutableListOf<Int>()

    private suspend fun follow(stopped: Boolean?, failure: LineFailure?) =
        scroll.follow(LineAim.of(stopped, failure), { at }, flowOf(490)) {
            went += it
            at = it
        }

    @Test
    fun aLineNotReachedShowsItsMessageThenYourStopOnceItArrives() = runBlocking {
        follow(stopped = null, failure = null)
        follow(stopped = null, failure = LineFailure.Unreached)
        assertEquals("the message is at the top", listOf(490, 0), went)
        follow(stopped = false, failure = null)
        assertEquals(listOf(490, 0, 490), went)
    }

    @Test
    fun aFailureOnTheWayToYourStopStillShowsItsMessage() = runBlocking {
        val going =
            launch(start = CoroutineStart.UNDISPATCHED) {
                scroll.follow(LineAim.YourStop, { at }, flowOf(490)) {
                    at = 200
                    CompletableDeferred<Unit>().await()
                }
            }
        going.cancel()
        going.join()
        follow(stopped = null, failure = LineFailure.Unreached)
        assertEquals(listOf(0), went)
    }

    @Test
    fun aPageScrolledByHandAfterTheMessageIsLeftWhereItIs() = runBlocking {
        follow(stopped = null, failure = LineFailure.Unreached)
        at = 300
        follow(stopped = null, failure = LineFailure.Unreached)
        follow(stopped = false, failure = null)
        assertEquals(listOf(0), went)
    }

    @Test
    fun aLineAlreadyDrawnIsNotMovedByALaterFailure() = runBlocking {
        follow(stopped = false, failure = null)
        follow(stopped = false, failure = LineFailure.Unreached)
        follow(stopped = true, failure = LineFailure.Unreached)
        assertEquals(listOf(490), went)
    }
}
