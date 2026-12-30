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

    private val drawn = Regex("""\bText\(\s*(?:text\s*=\s*)?"|\bcontentDescription\s*=\s*"""")

    private fun afterTemplate(code: String, open: Int): Int {
        var i = open
        var depth = 1
        while (depth > 0) {
            when (code[i]) {
                '{' -> depth++
                '}' -> depth--
                '"' -> i = literal(code, i + 1).second - 1
            }
            i++
        }
        return i
    }

    private fun literal(code: String, start: Int): Pair<String, Int> {
        val words = StringBuilder()
        var i = start
        while (code[i] != '"') {
            val name = if (code[i] == '$') code.drop(i + 1).takeWhile { it.isLetterOrDigit() || it == '_' } else ""
            when {
                code[i] == '\\' -> i += 2
                code.startsWith("\${", i) -> i = afterTemplate(code, i + 2)
                name.isNotEmpty() -> i += 1 + name.length
                else -> words.append(code[i++])
            }
        }
        return words.toString() to i + 1
    }

    private fun writtenIn(code: String): List<String> {
        val allowed = setOf("terminus", "English", "中文")
        return drawn
            .findAll(code)
            .map { literal(code, it.range.last + 1).first }
            .filter { words -> words.any(Char::isLetter) && words !in allowed && !words.startsWith("http") }
            .toList()
    }

    @Test
    fun offCampusIsAStandaloneVenueLabel() {
        assertEquals("Off campus", en["off_campus_venue"])
        assertEquals("校外", zh["off_campus_venue"])
    }

    @Test
    fun remindersAreNotCalledLeaveAlerts() {
        for ((k, v) in en) assertFalse("$k: $v", "leave alert" in v.lowercase())
    }

    @Test
    fun nothingIsSaidOfAnAccountOrSigningIn() {
        val words = Regex("""\baccounts?\b|\bsign(ed|ing)?[ -](in|out)\b|\be?mail\b""", RegexOption.IGNORE_CASE)
        for ((k, v) in en) assertFalse("$k: $v", k != "email_copied" && words.containsMatchIn(v.replace("%1\$s/account", "")))
        for ((k, v) in zh) assertFalse("$k: $v", k != "email_copied" && listOf("账户", "登录", "邮箱", "邮件").any { it in v })
    }

    @Test
    fun theDeleteConfirmationAsksWhatItsButtonSaid() {
        assertEquals("Delete my data?", en["delete_data_title"])
        for (words in listOf(en, zh)) assertEquals(words["delete_data"], words["delete_data_title"]?.dropLast(1))
    }

    @Test
    fun aPairCodeIsForAnyDevice() {
        for (strings in listOf(en, zh)) assertFalse("Mac" in strings.getValue("on_new_device_enter"))
    }

    @Test
    fun noTextIsWrittenInTheCode() {
        val found =
            File("src/main/java").walk().filter { it.extension == "kt" }.flatMap { f -> writtenIn(f.readText()).map { "${f.name}: $it" } }
        assertEquals(emptyList<String>(), found.toList())
    }

    @Test
    fun textWrittenInTheCodeIsFoundHoweverItIsLaidOut() {
        assertEquals(listOf("Leave now"), writtenIn("""Text("Leave now")"""))
        assertEquals(listOf("Leave now"), writtenIn("Text(\n    \"Leave now\",\n    style = small,\n)"))
        assertEquals(listOf("Leave now"), writtenIn("Text(\n    text = \"Leave now\",\n)"))
        assertEquals(listOf("Close"), writtenIn("""Icon(cross, contentDescription = "Close")"""))
        assertEquals(listOf(" stops"), writtenIn("Text(\"\$n stops\")"))
        assertEquals(listOf(" stops"), writtenIn("Text(\"\${names.joinToString(\"} and \") { it }} stops\")"))
        assertEquals(listOf("出发"), writtenIn("""Text("出发")"""))
        assertEquals(emptyList<String>(), writtenIn("Text(\n    \"✓ \${stringResource(R.string.on_)} · \$name\",\n)"))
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
            val ride = Ride("D2", listOf("PGP", "KR MRT", "LT27", "UTown"), 0, 9 * 60_000, color = 0xFF000000)
            assertEquals("下一站：KR MRT · 还有 3 站", ride.nextText(0))
            assertEquals("上午 9:05", hhmm12(545))
            assertEquals("周一", dayShort(1))
        } finally {
            TestStrings.install()
        }
    }
}
