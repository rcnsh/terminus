package sh.rcn.terminus

import java.io.File
import java.util.Properties
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element

class WiringTest {
    private fun source(name: String) = File("src/main/java/sh/rcn/terminus/$name.kt").readText()

    @Test
    fun aRequestThatIsNotHarmlessTwiceGoesOnce() {
        val sends = Regex("""Http\.status\(conn, body.*\)""").findAll(source("Api")).map { it.value }.toList()
        assertTrue(sends.toString(), sends.size == 1 && sends.single().endsWith("once = !harmlessTwice(method, path))"))
    }

    @Test
    fun aListOnItsWayIsKeptUntilThePhoneHasMoved() {
        val load = source("ui/MainViewModel").substringAfter("private fun loadDay(place: Fix?)").substringBefore("viewModelScope.launch")
        val kept = load.indexOf("if (dayJobLang == lang && DayAsk.samePlace(dayJobPlace, place)) return")
        assertTrue(kept in 0 until load.indexOf("dayJob?.cancel()"))
        assertTrue("dayJobPlace = place" in load)
    }

    @Test
    fun workManagerDoesNotStartItself() {
        val config =
            Properties().apply { WiringTest::class.java.getResourceAsStream("/com/android/tools/test_config.properties").use(::load) }
        val doc = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(File(config.getProperty("android_merged_manifest")))
        val all = doc.getElementsByTagName("meta-data")
        val started =
            (0 until all.length)
                .map { all.item(it) as Element }
                .filter { it.getAttribute("android:value") == "androidx.startup" }
                .map { it.getAttribute("android:name") }
        assertFalse("androidx.work.WorkManagerInitializer" in started)
        assertTrue("the others still start: $started", "androidx.lifecycle.ProcessLifecycleInitializer" in started)
    }

    @Test
    fun theAppTellsWorkManagerWhatToDoWithAStoreItCannotOpen() {
        val app = source("Push").substringAfter("class TerminusApp")
        assertTrue(app.startsWith(" : Application(), WorkConfiguration.Provider"))
        assertTrue("get() = WorkConfiguration.Builder().surviving { CrashReports.caught(this, it) }" in app)
        assertTrue("WorkManager.getInstance(this)" in app.substringAfter("onCreate").substringBefore("\n    }\n"))
    }
}
