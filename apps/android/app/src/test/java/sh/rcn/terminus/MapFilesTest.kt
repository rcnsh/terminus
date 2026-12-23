package sh.rcn.terminus

import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MapFilesTest {
    private fun header(version: Int) = "PMTiles".toByteArray(Charsets.US_ASCII) + byteArrayOf(version.toByte())

    @Test
    fun aWholeVersion3MapFileIsKept() {
        assertTrue(MapFiles.isPmTiles(header(3), 3_000_000))
    }

    @Test
    fun anythingElseIsNot() {
        assertFalse(MapFiles.isPmTiles(header(2), 3_000_000))
        assertFalse(MapFiles.isPmTiles("<!doctype".toByteArray(), 3_000_000))
        assertFalse(MapFiles.isPmTiles(header(3), MapFiles.MIN_TILES_BYTES - 1))
        assertFalse(MapFiles.isPmTiles("PMTil".toByteArray(), 3_000_000))
        assertFalse(MapFiles.isPmTiles(ByteArray(0), 3_000_000))
    }

    @Test
    fun eachDownloadHasANameOfItsOwn() {
        val a = MapFiles.tilesName("\"abc\"", 1_000)
        assertTrue(a.matches(Regex("campus-[0-9a-f]{12}\\.pmtiles")))
        assertEquals(a, MapFiles.tilesName("\"abc\"", 1_000))
        assertNotEquals(a, MapFiles.tilesName("\"abd\"", 1_000))
        assertNotEquals(a, MapFiles.tilesName("\"abc\"", 2_000))
        assertNotEquals(a, MapFiles.tilesName(null, 1_000))
    }

    @Test
    fun aStyleCutShortIsNotKept() {
        assertTrue(MapFiles.isJson("""{"version": 8, "layers": []}"""))
        assertFalse(MapFiles.isJson("""{"version": 8, "lay"""))
        assertFalse(MapFiles.isJson(""))
    }

    @Test
    fun theStyleReadsTheKeptFile() {
        val style =
            """{"version": 8, "sources": {"protomaps": {"type": "vector", "url": "pmtiles://https://terminus.run/map/campus.pmtiles"}}, "layers": [{"id": "bg", "type": "background"}, {"id": "roads", "type": "line", "source": "protomaps"}]}"""
        val local = MapFiles.localTiles(style, "/data/map/campus-0123456789ab.pmtiles")
        assertEquals(
            "pmtiles://file:///data/map/campus-0123456789ab.pmtiles",
            JSONObject(local).getJSONObject("sources").getJSONObject("protomaps").getString("url"),
        )
        val plain = MapFiles.withoutBaseMap(style)
        assertFalse(plain.contains("roads"))
        assertTrue(plain.contains("background"))
    }
}

class MapFilesKeepTest {
    private val dir: File = Files.createTempDirectory("map").toFile()
    private val meta = File(dir, "campus.pmtiles.json")
    private val day = 24 * 3_600_000L
    private val now = 1_790_000_000_000L

    private fun map(label: String): ByteArray {
        val head = header(3) + label.toByteArray()
        return head + ByteArray((MapFiles.MIN_TILES_BYTES - head.size).toInt())
    }

    private fun header(version: Int) = "PMTiles".toByteArray(Charsets.US_ASCII) + byteArrayOf(version.toByte())

    private fun keptLabel(path: String?): String? {
        val bytes = File(path ?: return null).readBytes()
        return String(bytes, 8, bytes.drop(8).indexOfFirst { it == 0.toByte() })
    }

    private inner class Server(
        val code: Int,
        val body: ByteArray = ByteArray(0),
        val etag: String? = "\"v2\"",
        val length: Long? = body.size.toLong(),
    ) {
        var asked = 0
        var askedWith: String? = null

        fun fetch(e: String?, into: File, stop: () -> Boolean): MapFiles.Fetched {
            asked++
            askedWith = e
            if (code == 200) into.outputStream().use { MapFiles.copy(body.inputStream(), it, null, stop) }
            return MapFiles.Fetched(code, etag, length)
        }
    }

    private fun keep(server: Server, at: Long = now, metered: Boolean = false, waitedFor: Boolean = true) =
        MapFiles.keepTiles(dir, at, waitedFor, { metered }, server::fetch)

    private fun kept(checked: Long, etag: String = "\"v1\"") {
        File(dir, "campus.pmtiles").writeBytes(map("old map"))
        meta.writeText(JSONObject().put("etag", etag).put("checked", checked).toString())
    }

    @Test
    fun theFirstMapIsDownloaded() {
        val s = Server(200, map("new map"))
        val path = keep(s, metered = true)
        assertNull("nothing to ask about", s.askedWith)
        assertEquals("new map", keptLabel(path))
        assertEquals("\"v2\"", JSONObject(meta.readText()).getString("etag"))
        assertEquals(now, JSONObject(meta.readText()).getLong("checked"))
    }

    @Test
    fun aMapCheckedThisWeekIsNotAskedAbout() {
        kept(now - 6 * day)
        val s = Server(200, map("new map"))
        val path = keep(s)
        assertEquals(0, s.asked)
        assertEquals("old map", keptLabel(path))
    }

    @Test
    fun anUnchangedMapIsKeptAndCheckedAgainInAWeek() {
        kept(now - 8 * day)
        val s = Server(304, etag = null)
        val path = keep(s)
        assertEquals("\"v1\"", s.askedWith)
        assertEquals("old map", keptLabel(path))
        assertEquals(now, JSONObject(meta.readText()).getLong("checked"))
        assertEquals("\"v1\"", JSONObject(meta.readText()).getString("etag"))
    }

    @Test
    fun aCutOffDownloadLeavesTheOldMap() {
        kept(now - 8 * day)
        val whole = map("new map")
        val path = keep(Server(200, whole.copyOf(whole.size - 10), length = whole.size.toLong()))
        assertEquals("old map", keptLabel(path))
        assertEquals(now - 8 * day, JSONObject(meta.readText()).getLong("checked"))
    }

    @Test
    fun aTapDuringADownloadWaitsForItAndMakesNoOther() = runBlocking {
        val server = Server(200, map("new map"))
        val started = CountDownLatch(1)
        val go = CountDownLatch(1)
        val ahead =
            async(Dispatchers.IO) {
                MapFiles.keepTilesOnce(dir, waitedFor = false, { false }) { etag, into, stop ->
                    started.countDown()
                    go.await(5, TimeUnit.SECONDS)
                    server.fetch(etag, into, stop)
                }
            }
        started.await(5, TimeUnit.SECONDS)
        val tap = async(Dispatchers.IO) { MapFiles.keepTilesOnce(dir, waitedFor = true, { false }, server::fetch) }
        delay(50)
        assertFalse(tap.isCompleted)
        go.countDown()
        assertEquals("new map", keptLabel(tap.await()))
        assertEquals(ahead.await(), tap.await())
        assertEquals(1, server.asked)
    }

    private fun <T> withNoRoom(work: () -> T): T {
        val before = dir.listFiles()!!.associate { it.name to it.readBytes().toList() }
        dir.setWritable(false)
        try {
            return work()
        } finally {
            dir.setWritable(true)
            assertEquals("nothing half-written is left", before, dir.listFiles()!!.associate { it.name to it.readBytes().toList() })
        }
    }

    @Test
    fun setupsListIsReadWhenItCannotBeKept() {
        val campus = withNoRoom { MapFiles.keptOrBundledCampus(dir, "en") { File("../../../fixtures/setup/$it").readBytes() } }
        assertTrue(campus.residences.isNotEmpty())
    }

    @Test
    fun aStyleIsDrawnWhenItCannotBeKept() {
        assertEquals("{}", withNoRoom { runBlocking { MapFiles.keptStyle(File(dir, "style-light-en.json")) { "{}" } } })
    }

    @Test
    fun aDamagedMapThatCannotBeReplacedIsNoMap() {
        kept(checked = now)
        File(dir, "campus.pmtiles").writeBytes(ByteArray(100))
        assertNull(withNoRoom { keep(Server(200, map("new map"))) })
    }

    @Test
    fun aStyleAskedForTwiceAtOnceIsFetchedOnce() = runBlocking {
        val file = File(dir, "style-light-en.json")
        var asked = 0
        val get: suspend () -> String = {
            asked++
            delay(30)
            "{}"
        }
        assertEquals(listOf("{}", "{}"), List(2) { async { MapFiles.keptStyle(file, get) } }.awaitAll())
        assertEquals(1, asked)
    }

    private fun keptStyle(text: String, ageMs: Long): File =
        File(dir, "style-light-en.json").apply {
            writeText(text)
            setLastModified(System.currentTimeMillis() - ageMs)
        }

    private suspend fun until(done: suspend () -> Boolean) = withTimeout(5_000) { while (!done()) delay(5) }

    @Test
    fun anOldStyleIsUsedAtOnceAndTheNewOneNextTime(): Unit = runBlocking {
        for (age in listOf(2 * 3_600_000L, 30 * day)) {
            val file = keptStyle("""{"name":"old"}""", age)
            val answer = CompletableDeferred<String>()
            val asked = AtomicInteger()
            val get: suspend () -> String = {
                asked.incrementAndGet()
                answer.await()
            }
            repeat(2) { assertEquals("""{"name":"old"}""", withTimeout(5_000) { MapFiles.keptStyle(file, get) }) }
            answer.complete("""{"name":"new"}""")
            until { file.readText() == """{"name":"new"}""" }
            assertEquals("""{"name":"new"}""", MapFiles.keptStyle(file, get))
            assertEquals("one check at a time, and none for an hour after it", 1, asked.get())
        }
    }

    @Test
    fun aStyleUnderAnHourOldIsNotAskedAbout() = runBlocking {
        val file = keptStyle("{}", 59 * 60_000L)
        assertEquals("{}", MapFiles.keptStyle(file) { error("asked") })
    }

    @Test
    fun aStyleIsWaitedForOnlyWhenNoneIsKept() = runBlocking {
        val file = File(dir, "style-light-en.json")
        assertNull(MapFiles.keptStyle(file) { throw IOException("timed out") })
        assertEquals("{}", MapFiles.keptStyle(file) { "{}" })
    }

    @Test
    fun aCheckThatFailsOrBringsNoStyleLeavesTheKeptOneAndTheNextOpeningAsksAgain() = runBlocking {
        val file = keptStyle("{}", 2 * 3_600_000L)
        for (answer in listOf<suspend () -> String>({ throw IOException("offline") }, { "<html>" }, { """{"name":"new"}""" })) {
            val asked = AtomicBoolean()
            assertEquals("{}", file.readText())
            until {
                MapFiles.keptStyle(file) {
                    asked.set(true)
                    answer()
                }
                asked.get()
            }
        }
        until { file.readText() == """{"name":"new"}""" }
    }

    @Test
    fun theMapIsDueWithNoneKeptOrItsWeekUp() {
        assertTrue(MapFiles.tilesDue(dir, now))
        kept(checked = now - 6 * day)
        assertFalse(MapFiles.tilesDue(dir, now))
        assertTrue(MapFiles.tilesDue(dir, now + 2 * day))
    }

    @Test
    fun aNewerMapWaitsForWifi() {
        kept(now - 8 * day)
        val s = Server(200, map("new map"))
        keep(s, metered = true)
        assertEquals(0, s.asked)
        assertEquals("new map", keptLabel(keep(s, metered = false)))
    }

    private fun meteredAfter(asks: Int): () -> Boolean {
        var asked = 0
        return { ++asked > asks }
    }

    @Test
    fun theFirstMapFetchedAheadIsNotFetchedOnAMeteredNetwork() {
        val s = Server(200, map("new map"))
        assertNull(keep(s, metered = true, waitedFor = false))
        assertEquals(0, s.asked)
    }

    @Test
    fun aMapNobodyWaitsForStopsWhenTheNetworkBecomesMetered() {
        val s = Server(200, map("new map"))
        assertNull(MapFiles.keepTiles(dir, now, false, meteredAfter(2), s::fetch))
        assertEquals(1, s.asked)
        assertEquals("no part of it is kept", 0, dir.listFiles()!!.size)
        assertEquals("new map", keptLabel(keep(s, waitedFor = true, metered = true)))
    }

    @Test
    fun aRenewalStopsWhenTheNetworkBecomesMeteredAndTheOldMapStays() {
        kept(now - 8 * day)
        assertEquals("old map", keptLabel(MapFiles.keepTiles(dir, now, true, meteredAfter(2), Server(200, map("new map"))::fetch)))
    }

    @Test
    fun anErrorKeepsTheOldMap() {
        kept(now - 8 * day)
        assertEquals("old map", keptLabel(keep(Server(503))))
    }

    @Test
    fun somethingThatIsntAMapKeepsTheOldOne() {
        kept(now - 8 * day)
        val page = "<!doctype html><title>Sign in to Wi-Fi</title>".toByteArray()
        assertEquals("old map", keptLabel(keep(Server(200, page))))
    }

    @Test
    fun aNewerMapHasANewNameAndTheOldOneGoesAtTheNextCheck() {
        kept(now - 8 * day)
        val path = keep(Server(200, map("new map")))!!
        assertNotEquals("campus.pmtiles", File(path).name)
        assertTrue(File(dir, "campus.pmtiles").exists())
        keep(Server(304), at = now + 8 * day)
        assertFalse(File(dir, "campus.pmtiles").exists())
        assertTrue(File(path).exists())
    }

    private val shipped = File("../../../fixtures/setup/campus-en.json").readText()

    private fun keptCampus(ageMs: Long) =
        File(dir, "campus-en.json").apply {
            writeText(shipped)
            setLastModified(System.currentTimeMillis() - ageMs)
        }

    @Test
    fun searchHasTheKeptListWithNoConnectionAndAsksNothingForAnHour() = runBlocking {
        val asked = AtomicInteger()
        val offline: GetCampus = {
            asked.incrementAndGet()
            throw IOException("offline")
        }
        keptCampus(ageMs = 0)
        val listed = MapFiles.destinations(MapFiles.keptCampus(dir, "en", {}, offline)!!)
        assertEquals(0, asked.get())
        assertEquals(JSONObject(shipped).getJSONArray("destinations").length(), listed.size)
        assertEquals("COM3", rankDestinations(listed, "com3").first().stopCode)
        keptCampus(ageMs = 30 * day)
        assertEquals(listed, MapFiles.destinations(MapFiles.keptCampus(dir, "en", {}, offline)!!))
        until { asked.get() == 1 }
    }

    @Test
    fun anOldCampusIsUsedWhileItsCheckIsOnItsWayAndThePhoneSignsOutOnlyOnA401(): Unit = runBlocking {
        for (status in listOf(401, 500)) {
            keptCampus(ageMs = 2 * 3_600_000L)
            val answer = CompletableDeferred<Pair<JSONObject, String?>?>()
            val asked = AtomicInteger()
            val signedOut = AtomicInteger()
            val refused: suspend () -> Unit = { signedOut.incrementAndGet() }
            repeat(2) {
                withTimeout(5_000) {
                    MapFiles.keptCampus(dir, "en", refused) {
                        asked.incrementAndGet()
                        answer.await()
                    }
                }
            }
            until { asked.get() == 1 }
            answer.completeExceptionally(ApiError(status, "no"))
            if (status == 401) until { signedOut.get() == 1 }
            else {
                delay(50)
                assertEquals(0, signedOut.get())
            }
            assertEquals("one check at a time", 1, asked.get())
        }
    }

    @Test
    fun aKeptCampusIsUsedAtOnceWhateverItsAge() {
        val hour = 3_600_000L
        assertEquals(MapFiles.CampusStep.KEPT, MapFiles.campusStep(kept = true, ageMs = 0))
        assertEquals(MapFiles.CampusStep.KEPT, MapFiles.campusStep(kept = true, ageMs = hour - 1))
        assertEquals(MapFiles.CampusStep.KEPT_THEN_CHECK, MapFiles.campusStep(kept = true, ageMs = hour))
        assertEquals(MapFiles.CampusStep.KEPT_THEN_CHECK, MapFiles.campusStep(kept = true, ageMs = 30L * 24 * hour))
        assertEquals(MapFiles.CampusStep.KEPT_THEN_CHECK, MapFiles.campusStep(kept = true, ageMs = -1))
        assertEquals(MapFiles.CampusStep.FETCH, MapFiles.campusStep(kept = false, ageMs = 0))
        assertEquals(MapFiles.CampusStep.FETCH, MapFiles.campusStep(kept = false, ageMs = 30L * 24 * hour))
    }
}
