package sh.rcn.terminus

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

private fun shipped(name: String): String =
    listOf("shared", "android").map { File("../../../licences/$it/$name") }.single { it.exists() }.readText()

class LicencesTest {
    @Test
    fun everyListedLicenceOpens() {
        val licences = licencesFrom(::shipped)
        assertTrue(licences.map { it.name }.containsAll(listOf("MapLibre Native", "MapLibre Compose")))
        assertEquals(licences.size, licences.map { it.name }.toSet().size)
        for (entry in licences) assertTrue(entry.name, licenceParagraphs(shipped(entry.file)).isNotEmpty())
    }

    @Test
    fun paragraphsAreSplitAtBlankLines() {
        assertEquals(listOf("One\ntwo", "Three"), licenceParagraphs("One\ntwo\n\n\n\nThree\n"))
    }
}
