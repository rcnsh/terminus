package sh.rcn.terminus

import java.io.ByteArrayOutputStream
import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.sqrt

internal class Coverage(val width: Int, val height: Int, val alpha: ByteArray)

internal class Letter(val code: Int, val left: Int, val above: Int, val advance: Int, val shape: Coverage)

internal class LetterSheet(private val alpha: ByteArray, private val rowBytes: Int) {
    fun letter(code: Int, cell: Int, advance: Int): Letter? {
        val top = cell / ACROSS * CELL
        val start = cell % ACROSS * CELL
        var first = CELL
        var last = -1
        var highest = CELL
        var lowest = -1
        for (y in 0 until CELL) {
            val row = (top + y) * rowBytes + start
            for (x in 0 until CELL) {
                if (alpha[row + x].toInt() == 0) continue
                if (x < first) first = x
                if (x > last) last = x
                if (y < highest) highest = y
                lowest = y
            }
        }
        if (last < 0) return null
        val width = last - first + 1
        val height = lowest - highest + 1
        val shape = ByteArray(width * height)
        for (y in 0 until height) {
            val from = (top + highest + y) * rowBytes + start + first
            alpha.copyInto(shape, y * width, from, from + width)
        }
        return Letter(code, first - LEFT, BASELINE - highest, advance, Coverage(width, height, shape))
    }

    companion object {
        const val ACROSS = 16
        const val CELL = 48
        const val LEFT = 12
        const val BASELINE = 36
        const val SIDE = ACROSS * CELL
    }
}

internal data class LetterRange(val font: String, val first: Int) {
    val medium: Boolean
        get() = font.endsWith("Medium")

    val last: Int
        get() = first + SIZE - 1

    val numbers: String
        get() = "$first-$last"

    val samples: IntProgression
        get() = first..minOf(last, LAST_EVERYDAY) step SAMPLE_STEP

    val fileName: String
        get() = "${font.replace(' ', '-')}-$first.pbf"

    companion object {
        const val SIZE = 256
        private const val LAST_EVERYDAY = 0x9FA5
        private const val SAMPLE_STEP = 15
        private val CHINESE = 0x4E00..LAST_EVERYDAY
        private val URL = Regex("/map/fonts/([^/?]+)/(\\d+)-(\\d+)\\.pbf")

        fun chinese(url: String): LetterRange? {
            val (font, from, to) = URL.find(url)?.destructured ?: return null
            val first = from.toIntOrNull()?.takeIf { it in CHINESE && it % SIZE == 0 } ?: return null
            return LetterRange(font.replace("%20", " "), first).takeIf { it.last == to.toIntOrNull() }
        }
    }
}

internal object MapLetters {
    const val SIZE_PX = 24
    private const val BORDER = 3
    private const val RADIUS = 8f
    private const val CUTOFF = 0.25f
    private const val ASCENT = 27
    private const val FAR = 1e10f
    private const val LONGEST = LetterSheet.CELL + 2 * BORDER

    fun file(range: LetterRange, letters: List<Letter>): ByteArray {
        val stack = Fields().text(1, range.font).text(2, range.numbers)
        val line = Line()
        for (letter in letters) stack.bytes(3, glyph(letter, line))
        return Fields().bytes(1, stack.done()).done()
    }

    fun isWhole(file: ByteArray, range: LetterRange): Boolean =
        try {
            val all = Reading(file)
            val stack = all.inside(1)
            require(all.done && stack.text(1) == range.font && stack.text(2) == range.numbers)
            while (!stack.done) stack.inside(3).let { require(isGlyph(it, range)) }
            true
        } catch (_: IllegalArgumentException) {
            false
        }

    private fun isGlyph(glyph: Reading, range: LetterRange): Boolean {
        val inRange = glyph.number(1) in range.first..range.last
        val size = glyph.inside(2).size
        val width = glyph.number(3)
        val height = glyph.number(4)
        for (field in 5..7) glyph.number(field)
        val fits = width in 1..LetterSheet.CELL && height in 1..LetterSheet.CELL && size == (width + 2 * BORDER) * (height + 2 * BORDER)
        return inRange && fits && glyph.done
    }

    private fun glyph(letter: Letter, line: Line): ByteArray =
        Fields()
            .number(1, letter.code)
            .bytes(2, distances(letter.shape, line))
            .number(3, letter.shape.width)
            .number(4, letter.shape.height)
            .signed(5, letter.left)
            .signed(6, letter.above - ASCENT)
            .number(7, letter.advance)
            .done()

    fun distances(shape: Coverage, line: Line = Line()): ByteArray {
        val width = shape.width + 2 * BORDER
        val height = shape.height + 2 * BORDER
        val outside = FloatArray(width * height) { FAR }
        val inside = FloatArray(width * height)
        for (y in 0 until shape.height) for (x in 0 until shape.width) {
            val a = (shape.alpha[y * shape.width + x].toInt() and 0xFF) / 255f
            if (a == 0f) continue
            val at = (y + BORDER) * width + x + BORDER
            outside[at] = max(0f, 0.5f - a).let { it * it }
            inside[at] = if (a == 1f) FAR else max(0f, a - 0.5f).let { it * it }
        }
        spread(outside, width, height, line)
        spread(inside, width, height, line)
        return ByteArray(width * height) {
            val away = sqrt(outside[it]) - sqrt(inside[it])
            (255 - 255 * (away / RADIUS + CUTOFF)).roundToInt().coerceIn(0, 255).toByte()
        }
    }

    private fun spread(grid: FloatArray, width: Int, height: Int, line: Line) {
        for (x in 0 until width) line.spread(grid, x, width, height)
        for (y in 0 until height) line.spread(grid, y * width, 1, width)
    }

    class Line {
        private val from = FloatArray(LONGEST)
        private val lowest = IntArray(LONGEST)
        private val starts = FloatArray(LONGEST + 1)

        fun spread(grid: FloatArray, offset: Int, step: Int, length: Int) {
            for (i in 0 until length) from[i] = grid[offset + i * step]
            var k = 0
            lowest[0] = 0
            starts[0] = -FAR
            starts[1] = FAR
            for (i in 1 until length) {
                var meet = meets(lowest[k], i)
                while (k > 0 && meet <= starts[k]) meet = meets(lowest[--k], i)
                if (meet > starts[k]) k++
                lowest[k] = i
                starts[k] = if (k == 0) -FAR else meet
                starts[k + 1] = FAR
            }
            k = 0
            for (i in 0 until length) {
                while (starts[k + 1] < i) k++
                val gap = i - lowest[k]
                grid[offset + i * step] = from[lowest[k]] + gap * gap
            }
        }

        private fun meets(a: Int, b: Int) = (from[b] - from[a] + b * b - a * a) / (2 * (b - a))
    }

    private class Reading(private val file: ByteArray, private var at: Int = 0, private val end: Int = file.size) {
        val size = end - at

        val done: Boolean
            get() = at == end

        fun number(field: Int): Int {
            require(varint() == field shl 3)
            return varint()
        }

        fun inside(field: Int): Reading {
            require(varint() == field shl 3 or 2)
            val size = varint()
            require(size in 0..end - at)
            return Reading(file, at, at + size).also { at += size }
        }

        fun text(field: Int) = inside(field).let { String(file, it.at, it.size) }

        private fun varint(): Int {
            var value = 0
            for (shift in 0..28 step 7) {
                require(at < end)
                val next = file[at++].toInt()
                value = value or (next and 0x7F shl shift)
                if (next >= 0) return value
            }
            throw IllegalArgumentException("a number too long")
        }
    }

    private class Fields {
        private val out = ByteArrayOutputStream()

        fun number(field: Int, value: Int) = apply {
            varint(field shl 3)
            varint(value)
        }

        fun signed(field: Int, value: Int) = number(field, (value shl 1) xor (value shr 31))

        fun bytes(field: Int, value: ByteArray) = apply {
            varint(field shl 3 or 2)
            varint(value.size)
            out.write(value)
        }

        fun text(field: Int, value: String) = bytes(field, value.toByteArray())

        fun done(): ByteArray = out.toByteArray()

        private fun varint(value: Int) {
            var rest = value
            while (rest and 0x7F.inv() != 0) {
                out.write(rest and 0x7F or 0x80)
                rest = rest ushr 7
            }
            out.write(rest)
        }
    }
}
