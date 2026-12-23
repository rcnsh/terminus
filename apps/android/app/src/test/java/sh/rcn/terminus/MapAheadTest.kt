package sh.rcn.terminus

import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class MapAheadTest {
    private class Phone(
        override val ready: Boolean = true,
        override var asking: Boolean = false,
        override val metered: Boolean = false,
        override val savingBattery: Boolean = false,
        private val due: Boolean = true,
    ) : MapPhone {
        var fetched = 0

        override suspend fun mapDue() = due

        override fun fetch() {
            fetched++
        }
    }

    private val begun = AtomicBoolean()

    private fun ahead(phone: Phone) = MapAhead(phone, begun, cardMs = 40, againMs = 5)

    private fun fetched(phone: Phone): Int = runBlocking {
        ahead(phone).whileCardShows()
        phone.fetched
    }

    @Test fun theMapIsFetchedOnceEverythingHolds() = assertEquals(1, fetched(Phone()))

    @Test fun notSignedInOrStillInSetupFetchesNothing() = assertEquals(0, fetched(Phone(ready = false)))

    @Test fun aKeptRecentMapFetchesNothing() = assertEquals(0, fetched(Phone(due = false)))

    @Test fun aMeteredConnectionFetchesNothing() = assertEquals(0, fetched(Phone(metered = true)))

    @Test fun batterySaverFetchesNothing() = assertEquals(0, fetched(Phone(savingBattery = true)))

    @Test
    fun whatStoppedItOnceDoesNotStopItForGood() {
        fetched(Phone(metered = true))
        assertFalse(begun.get())
        assertEquals(1, fetched(Phone()))
    }

    @Test
    fun aCardLeftBeforeItsTimeFetchesNothing(): Unit = runBlocking {
        val phone = Phone()
        val card = launch { ahead(phone).whileCardShows() }
        delay(15)
        assertEquals("not before the card has been up a while", 0, phone.fetched)
        card.cancel()
        delay(60)
        assertEquals(0, phone.fetched)
    }

    @Test
    fun aRequestOnItsWayGoesFirst(): Unit = runBlocking {
        val phone = Phone(asking = true)
        val card = launch { ahead(phone).whileCardShows() }
        delay(80)
        assertEquals(0, phone.fetched)
        phone.asking = false
        card.join()
        assertEquals(1, phone.fetched)
    }

    @Test
    fun itHappensOnceAProcess(): Unit = runBlocking {
        val phone = Phone()
        ahead(phone).whileCardShows()
        ahead(phone).whileCardShows()
        assertEquals(1, phone.fetched)
    }
}
