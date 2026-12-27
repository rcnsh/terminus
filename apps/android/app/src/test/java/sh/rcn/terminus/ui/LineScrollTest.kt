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

    private suspend fun follow(running: Boolean?, failure: LineFailure?) =
        scroll.follow(LineAim.of(running, failure), { at }, flowOf(490)) {
            went += it
            at = it
        }

    @Test
    fun aLineNotReachedShowsItsMessageThenYourStopOnceItArrives() = runBlocking {
        follow(running = null, failure = null)
        follow(running = null, failure = LineFailure.Unreached)
        assertEquals("the message is at the top", listOf(490, 0), went)
        follow(running = true, failure = null)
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
        follow(running = null, failure = LineFailure.Unreached)
        assertEquals(listOf(0), went)
    }

    @Test
    fun aPageScrolledByHandAfterTheMessageIsLeftWhereItIs() = runBlocking {
        follow(running = null, failure = LineFailure.Unreached)
        at = 300
        follow(running = null, failure = LineFailure.Unreached)
        follow(running = true, failure = null)
        assertEquals(listOf(0), went)
    }

    @Test
    fun aLineAlreadyDrawnIsNotMovedByALaterFailure() = runBlocking {
        follow(running = true, failure = null)
        follow(running = true, failure = LineFailure.Unreached)
        follow(running = false, failure = LineFailure.Unreached)
        assertEquals(listOf(490), went)
    }
}
