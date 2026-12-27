package sh.rcn.terminus

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class StringsTest {
    private val en = TestStrings.read("values")
    private val zh = TestStrings.read("values-zh")

    @Test
    fun everyStringIsTranslated() {
        assertEquals(en.keys.sorted(), zh.keys.sorted())
    }

    @Test
    fun translationsHaveTheSameBlanks() {
        val blank = Regex("""%\d\$[sd]""")
        for ((k, v) in en) {
            assertEquals(k, blank.findAll(v).map { it.value }.toSet(), blank.findAll(zh.getValue(k)).map { it.value }.toSet())
        }
    }

    @Test
    fun theChineseIsChinese() {
        for ((k, v) in zh) assertTrue("$k: $v", v.any { it in '\u4e00'..'\u9fff' || it in '\u3000'..'\u303f' || it in '\uff00'..'\uffef' })
    }

    @Test
    fun offCampusStandsApartFromTheVenue() {
        assertEquals(" (off campus)", en["off_campus_paren"])
    }

    @Test
    fun remindersAreNotCalledLeaveAlerts() {
        for ((k, v) in en) assertFalse("$k: $v", "leave alert" in v.lowercase())
    }

    @Test
    fun aPairCodeIsForAnyDevice() {
        for (strings in listOf(en, zh)) assertFalse("Mac" in strings.getValue("on_new_device_enter"))
    }

    @Test
    fun noTextIsWrittenInTheCode() {
        val allowed = setOf("terminus", "English", "中文")
        val text = Regex("""\bText\("([^"$]*[A-Za-z][^"]*)"""")
        val found =
            File("src/main/java")
                .walk()
                .filter { it.extension == "kt" }
                .flatMap { f ->
                    text
                        .findAll(f.readText())
                        .map { it.groupValues[1] }
                        .filter { it !in allowed && !it.startsWith("http") }
                        .map { "${f.name}: $it" }
                }
                .toList()
        assertEquals(emptyList<String>(), found)
    }

    @Test
    fun theLeaveTimeIsInsideTheHeadline() {
        for (strings in listOf(en, zh)) {
            fun f(key: String, vararg args: Int) = String.format(java.util.Locale.ROOT, strings.getValue(key), *args.toTypedArray())
            assertTrue(f("leave_in_min", 6).contains(f("n_min", 6)))
            assertTrue(f("leave_in_min_s", 1, 5).contains(f("dur_min_s", 1, 5)))
            assertTrue(f("leave_in_s", 45).contains(f("dur_s", 45)))
        }
    }

    @Test
    fun theRideSaysWhereYouAreInChinese() {
        TestStrings.install("values-zh")
        try {
            val ride = Ride("D2", listOf("PGP", "KR MRT", "LT27", "UTown"), 0, 9 * 60_000)
            assertEquals("下一站：KR MRT · 还有 3 站", ride.nextText(0))
            assertEquals("上午 9:05", hhmm12(545))
            assertEquals("周一", dayShort(1))
        } finally {
            TestStrings.install()
        }
    }
}
