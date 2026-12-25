package sh.rcn.terminus

import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.sqrt
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class MapLettersTest {
    private fun url(font: String, range: String) = "https://terminus.run/map/fonts/$font/$range.pbf?v=2"

    @Test
    fun onlyTheEverydayChineseRangesAreThePhones() {
        assertEquals(LetterRange("Noto Sans Medium", 0x5900), LetterRange.chinese(url("Noto%20Sans%20Medium", "22784-23039")))
        assertEquals(LetterRange("Noto Sans Regular", 0x4E00), LetterRange.chinese(url("Noto%20Sans%20Regular", "19968-20223")))
        assertEquals(LetterRange("Noto Sans Regular", 0x9F00), LetterRange.chinese(url("Noto%20Sans%20Regular", "40704-40959")))
        for (other in
            listOf("0-255", "8192-8447", "12288-12543", "19712-19967", "40960-41215", "65280-65535", "22785-23040", "22784-23040")) {
            assertNull(other, LetterRange.chinese(url("Noto%20Sans%20Regular", other)))
        }
        assertNull(LetterRange.chinese("https://terminus.run/map/sprites/v4/light.json"))
    }

    @Test
    fun aRangePastTheEverydayCharactersNeedsOnlyThoseOfThePhonesFont() {
        assertEquals(0x9F00..0x9FA5 step 15, LetterRange("Noto Sans Regular", 0x9F00).samples)
        assertEquals(0x5900..0x59FF step 15, LetterRange("Noto Sans Regular", 0x5900).samples)
    }

    @Test
    fun eachFontKeepsItsOwnFile() {
        assertEquals("Noto-Sans-Medium-22784.pbf", LetterRange("Noto Sans Medium", 0x5900).fileName)
    }

    @Test
    fun aLetterIsCutToItsInkAndPlacedFromTheBaseline() {
        val rowBytes = LetterSheet.SIDE + 8
        val alpha = ByteArray(rowBytes * LetterSheet.SIDE)
        val top = LetterSheet.CELL
        val start = 2 * LetterSheet.CELL
        alpha[(top + 20) * rowBytes + start + 14] = 10
        alpha[(top + 22) * rowBytes + start + 13] = -1
        val sheet = LetterSheet(alpha, rowBytes)
        val letter = sheet.letter(0x5927, cell = 18, advance = 24)!!
        assertEquals(listOf(1, 16, 24), listOf(letter.left, letter.above, letter.advance))
        assertEquals(listOf(2, 3), listOf(letter.shape.width, letter.shape.height))
        assertArrayEquals(byteArrayOf(0, 10, 0, 0, -1, 0), letter.shape.alpha)
        assertNull(sheet.letter(0x5927, cell = 17, advance = 24))
        assertNull(sheet.letter(0x5927, cell = 34, advance = 24))
    }

    @Test
    fun theDistancesAreThoseToTheNearestEdge() {
        val shape = blob()
        val width = shape.width + 6
        val height = shape.height + 6
        fun ink(x: Int, y: Int): Boolean {
            val inX = x - 3
            val inY = y - 3
            return inX in 0 until shape.width && inY in 0 until shape.height && shape.alpha[inY * shape.width + inX].toInt() != 0
        }
        fun nearest(x: Int, y: Int, inked: Boolean): Float {
            var least = Float.MAX_VALUE
            for (v in 0 until height) for (u in 0 until width) if (ink(u, v) == inked)
                least = minOf(least, ((u - x) * (u - x) + (v - y) * (v - y)).toFloat())
            return sqrt(least)
        }
        val expected =
            IntArray(width * height) {
                val away = nearest(it % width, it / width, true) - nearest(it % width, it / width, false)
                (255 - 255 * (away / 8 + 0.25f)).roundToInt().coerceIn(0, 255)
            }
        assertArrayEquals(expected, MapLetters.distances(shape).map { it.toInt() and 0xFF }.toIntArray())
    }

    @Test
    fun aHalfCoveredPixelIsTheEdgeItself() {
        val edge = MapLetters.distances(Coverage(1, 1, byteArrayOf(-128)))
        assertEquals(191, edge[3 * 7 + 3].toInt() and 0xFF)
    }

    @Test
    fun theFileIsTheOneTheMapReads() {
        val letter = Letter(0x5927, left = -1, above = 20, advance = 24, shape = blob())
        val file = fields(MapLetters.file(LetterRange("Noto Sans Medium", 0x5900), listOf(letter))).single()
        assertEquals(1, file.first)
        val stack = fields(file.second as ByteArray)
        assertEquals("Noto Sans Medium", String(stack[0].second as ByteArray))
        assertEquals("22784-23039", String(stack[1].second as ByteArray))
        val glyph = fields(stack.single { it.first == 3 }.second as ByteArray).toMap()
        assertEquals(listOf(0x5927, 12, 9, 1, 13, 24), listOf(1, 3, 4, 5, 6, 7).map { glyph[it] })
        assertArrayEquals(MapLetters.distances(blob()), glyph[2] as ByteArray)
    }

    private fun blob(): Coverage {
        val width = 12
        val height = 9
        val alpha = ByteArray(width * height) { if ((it % width + it / width) % 5 < 2 || it % width == 6) -1 else 0 }
        return Coverage(width, height, alpha)
    }

    private fun fields(bytes: ByteArray): List<Pair<Int, Any>> {
        var at = 0
        fun varint(): Int {
            var value = 0
            var shift = 0
            while (true) {
                val b = bytes[at++].toInt()
                value = value or (b and 0x7F shl shift)
                if (b >= 0) return value
                shift += 7
            }
        }
        return buildList {
            while (at < bytes.size) {
                val key = varint()
                add(
                    (key shr 3) to
                        if (key and 7 == 0) varint()
                        else {
                            val size = varint()
                            bytes.copyOfRange(at, at + size).also { at += max(0, size) }
                        }
                )
            }
        }
    }
}
