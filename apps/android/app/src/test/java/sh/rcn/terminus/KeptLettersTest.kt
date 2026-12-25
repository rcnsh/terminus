package sh.rcn.terminus

import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class KeptLettersTest {
    @get:Rule val folder = TemporaryFolder()

    private val range = LetterRange("Noto Sans Regular", 0x4F00)
    private val file = made(range)
    private val kept
        get() = File(folder.root, "kept")

    private fun made(range: LetterRange, letters: Int = 40): ByteArray {
        val shape = Coverage(12, 9, ByteArray(12 * 9) { if (it % 5 < 2) -1 else 0 })
        return MapLetters.file(range, List(letters) { Letter(range.first + it, left = -1, above = 20, advance = 24, shape = shape) })
    }

    private var drawings = 0

    private fun load() = runBlocking {
        keptLetters(kept, range) {
            drawings++
            file
        }
    }

    private fun keep(bytes: ByteArray) = File(kept.apply { mkdirs() }, range.fileName).writeBytes(bytes)

    @Test
    fun aWholeFileIsDrawnOnceAndKept() {
        repeat(3) { assertArrayEquals(file, load()) }
        assertEquals(1, drawings)
        assertEquals("nothing half made is left", listOf(range.fileName), kept.list()!!.toList())
    }

    @Test
    fun aDamagedFileIsDrawnAgainAndReplaced() {
        val damaged =
            mapOf(
                "cut short" to file.copyOf(file.size / 2),
                "empty" to ByteArray(0),
                "of another range" to made(LetterRange(range.font, 0x5000)),
                "of another weight" to made(LetterRange("Noto Sans Medium", range.first)),
                "zeros from halfway, at its full size" to file.copyOf(file.size / 2).copyOf(file.size),
                "two files in one" to file + file,
            )
        for ((what, bytes) in damaged) {
            drawings = 0
            keep(bytes)
            assertArrayEquals(what, file, load())
            assertArrayEquals("$what, the next time", file, load())
            assertEquals(what, 1, drawings)
        }
    }

    @Test
    fun aFileCutAnywhereIsNotWhole() {
        assertTrue(MapLetters.isWhole(file, range))
        for (size in file.indices) assertFalse("$size of ${file.size} bytes", MapLetters.isWhole(file.copyOf(size), range))
    }

    @Test
    fun lettersThatCannotBeKeptAreStillShown() {
        File(kept, range.fileName).apply { mkdirs() }.resolve("in the way").writeText("x")
        assertArrayEquals(file, load())
        assertEquals("nothing half made is left", listOf(range.fileName), kept.list()!!.toList())
    }
}
