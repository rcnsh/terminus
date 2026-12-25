package sh.rcn.terminus

import java.io.File
import java.io.IOException
import kotlin.random.Random
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TimingsTest {
    private var now = 1_000_000L
    private var allowed = true
    private var lookups = 0
    private val queue =
        TimingQueue(
            { now },
            Random(7),
            { allowed },
            {
                lookups++
                "wifi"
            },
        )

    private fun add(n: Int, from: Int = 0) = repeat(n) { queue.add(Metric.TabSwitch, (from + it).toLong(), warm = true) }

    @Test
    fun nothingIsSentBeforeTheServerHasSaidOn() {
        add(3)
        assertTrue(queue.take().isEmpty())
        queue.heard(null)
        assertTrue(queue.take().isEmpty())
        assertEquals(0, lookups)
        queue.heard("on")
        assertEquals(listOf("wifi", "wifi", "wifi"), queue.take().map { it.connection })
    }

    @Test
    fun offDropsWhatWaitsAndKeepsNothingMore() {
        queue.heard("on")
        add(3)
        queue.heard("off")
        lookups = 0
        add(3)
        repeat(100) { queue.addRequest(5, warm = true) }
        assertEquals(0, lookups)
        queue.heard("on")
        assertTrue(queue.take().isEmpty())
    }

    @Test
    fun anAnswerWithNoHeaderChangesNothing() {
        queue.heard("on")
        queue.heard(null)
        add(1)
        assertEquals(1, queue.take().size)
    }

    @Test
    fun oneBatchAMinuteAtMost() {
        queue.heard("on")
        add(1)
        assertEquals(1, queue.take().size)
        now += TimingQueue.GAP_MS - 1
        add(2)
        assertTrue(queue.take().isEmpty())
        now += 1
        assertEquals(2, queue.take().size)
    }

    @Test
    fun aBatchTakenIsGoneWhateverBecomesOfIt() {
        queue.heard("on")
        add(5)
        queue.take()
        now += TimingQueue.GAP_MS
        assertTrue(queue.take().isEmpty())
    }

    @Test
    fun ofMoreThanTwentyARandomTwentyAreKept() {
        queue.heard("on")
        val counts = IntArray(100)
        repeat(2_000) {
            add(100)
            val batch = queue.take()
            assertEquals(20, batch.map { it.ms }.toSet().size)
            batch.forEach { counts[it.ms.toInt()]++ }
            now += TimingQueue.GAP_MS
        }
        assertTrue(counts.all { it in 300..500 })
    }

    @Test
    fun oneRequestInTenIsKept() {
        queue.heard("on")
        var kept = 0
        repeat(5_000) {
            queue.addRequest(5, warm = true)
            kept += queue.take().size
            now += TimingQueue.GAP_MS
        }
        assertTrue("$kept", kept in 400..600)
    }

    @Test
    fun turningCrashReportsOffSilencesThem() {
        queue.heard("on")
        add(2)
        allowed = false
        assertTrue(queue.take().isEmpty())
        allowed = true
        assertTrue(queue.take().isEmpty())
    }

    @Test
    fun aTimeTheServerWouldRefuseIsLeftOut() {
        queue.heard("on")
        queue.add(Metric.LaunchFirstCard, 120_001, warm = false)
        queue.add(Metric.LaunchFirstCard, -1, warm = false)
        assertTrue(queue.take().isEmpty())
    }

    @Test
    fun onlyALiveAnswerAboutTheAccountSaysWhetherToSend() {
        assertTrue(Timings.countsForSwitch("/api/me", cached = false))
        assertTrue(Timings.countsForSwitch("/api/me/next?lat=1.29", cached = false))
        assertFalse(Timings.countsForSwitch("/api/me/next", cached = true))
        assertFalse(Timings.countsForSwitch("/api/lines", cached = false))
        assertFalse(Timings.countsForSwitch("/api/menu", cached = false))
    }

    @Test
    fun aSampleSaysWhichHttpTheLastAnswerCameBy() {
        queue.heard("on")
        add(1)
        queue.cameBy("http2")
        add(1)
        queue.cameBy("http3")
        add(1)
        queue.cameBy(null)
        add(1)
        assertEquals(listOf(null, "http2", "http3", "http3"), queue.take().map { it.protocol })
    }

    @Test
    fun whatTheContractDoesNotNameIsNotSent() {
        queue.heard("on")
        queue.cameBy("http9")
        add(1)
        assertEquals(listOf(null), queue.take().map { it.protocol })
    }

    @Test
    fun aBatchHoldsOnlyWhatTheContractNames() {
        val o = Timings.body(listOf(Timing(Metric.LaunchFirstCard, 690, warm = false, connection = "wifi", protocol = "http3")), "3.13.0")
        assertEquals(setOf("client", "version", "samples"), o.keys().asSequence().toSet())
        assertEquals("android", o.getString("client"))
        val sample = o.getJSONArray("samples").getJSONObject(0)
        assertEquals(setOf("metric", "ms", "start", "connection", "protocol"), sample.keys().asSequence().toSet())
        assertEquals(
            listOf("launch_first_card", "cold", "wifi", "http3"),
            listOf("metric", "start", "connection", "protocol").map(sample::getString),
        )
        val before = Timings.body(listOf(Timing(Metric.LaunchFirstFrame, 90, warm = false)), "3.13.0")
        assertEquals("unknown", before.getJSONArray("samples").getJSONObject(0).getString("protocol"))
    }

    @Test
    fun theMetricsAreTheServersList() {
        val contract = File("../../api/src/timings-contract.ts").readText()
        val list = contract.substringAfter("TIMING_METRICS = [").substringBefore("]")
        assertEquals(Regex("'([a-z_]+)'").findAll(list).map { it.groupValues[1] }.toList(), Metric.entries.map { it.wire })
        assertTrue("MAX_TIMING_SAMPLES = ${TimingQueue.MAX_SAMPLES};" in contract)
        val protocols = contract.substringAfter("TIMING_PROTOCOLS = [").substringBefore("]")
        assertEquals(Regex("'([a-z0-9]+)'").findAll(protocols).map { it.groupValues[1] }.toSet(), TimingQueue.PROTOCOLS + "unknown")
    }

    private val inFront = InFront()
    private val asked = mutableListOf<Pair<Long, Boolean>>()

    private fun ask(during: suspend () -> Unit = {}, answer: suspend () -> String = { "{}" }) = runBlocking {
        runCatching {
            timedAnswer({ now }, inFront, { ms, stayed -> asked += ms to stayed }) {
                now += 50
                during()
                answer()
            }
        }
    }

    @Test
    fun aRequestAnsweredInFrontOfTheUserIsTimed() {
        inFront.entered()
        assertEquals("{}", ask().getOrNull())
        assertTrue(ask { throw NotModified() }.isFailure)
        assertEquals(listOf(50L to true, 50L to true), asked)
    }

    @Test
    fun aRequestThatNeverFinishedIsNotTimed() {
        inFront.entered()
        ask { throw IOException("cut off") }
        ask { throw CancellationException("given up") }
        ask { throw ApiError(500, "broken") }
        ask { throw ParseError("not JSON") }
        assertTrue(asked.isEmpty())
    }

    @Test
    fun aRequestTheAppWasNotInFrontForThroughoutIsMarkedSo() {
        ask()
        ask(during = { inFront.entered() })
        ask(during = { inFront.left() })
        inFront.entered()
        ask(
            during = {
                inFront.left()
                inFront.entered()
            }
        )
        assertEquals(List(4) { false }, asked.map { it.second })
    }

    @Test
    fun beingShownTwiceIsOneStayInFront() {
        inFront.entered()
        ask(during = { inFront.entered() })
        assertEquals(listOf(true), asked.map { it.second })
    }
}
