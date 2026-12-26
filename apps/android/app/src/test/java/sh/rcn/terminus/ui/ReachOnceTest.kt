package sh.rcn.terminus.ui

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReachOnceTest {
    private val place = MutableStateFlow(490)
    private val tried = mutableListOf<Int>()
    private val arrives = CompletableDeferred<Unit>()

    private suspend fun until(tries: Int) = withTimeout(5_000) { while (tried.size < tries) yield() }

    @Test
    fun aRowThatMovesOnTheWayIsFollowedToItsNewPlace() = runBlocking {
        val going =
            launch(start = CoroutineStart.UNDISPATCHED) {
                reachOnce(place) {
                    tried += it
                    arrives.await()
                }
            }
        until(tries = 1)
        place.value = 609
        until(tries = 2)
        assertTrue(going.isActive)
        arrives.complete(Unit)
        withTimeout(5_000) { going.join() }
        assertEquals(listOf(490, 609), tried)
    }

    @Test
    fun aRowThatMovesOnceReachedIsLeft() = runBlocking {
        withTimeout(5_000) { reachOnce(place) { tried += it } }
        place.value = 609
        yield()
        assertEquals(listOf(490), tried)
    }

    @Test
    fun aFingerOnThePageEndsIt() = runBlocking {
        withTimeout(5_000) {
            reachOnce(place) {
                tried += it
                throw CancellationException("dragged")
            }
        }
        place.value = 609
        yield()
        assertEquals(listOf(490), tried)
    }

    @Test
    fun aPageLeftOnTheWayHasNotReachedIt() = runBlocking {
        var reached = false
        val going =
            launch(start = CoroutineStart.UNDISPATCHED) {
                reachOnce(place) {
                    tried += it
                    arrives.await()
                }
                reached = true
            }
        until(tries = 1)
        going.cancel()
        going.join()
        assertFalse(reached)
    }
}
