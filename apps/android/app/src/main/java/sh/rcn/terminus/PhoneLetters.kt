package sh.rcn.terminus

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import android.os.Build
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.maplibre.compose.map.DefaultMapRuntime
import org.maplibre.compose.resource.MapResourceKind
import org.maplibre.compose.resource.MapResourceLoad
import org.maplibre.compose.resource.MapResourceLoadRequest
import org.maplibre.compose.resource.MapResourceProvider
import org.maplibre.compose.resource.MapResourceRequest

internal suspend fun keptLetters(kept: File, range: LetterRange, draw: () -> ByteArray): ByteArray {
    val file = File(kept, range.fileName)
    withContext(Dispatchers.IO) { runCatching { file.readBytes() }.getOrNull()?.takeIf { MapLetters.isWhole(it, range) } }
        ?.let {
            return it
        }
    val drawn = withContext(Dispatchers.Default) { draw() }
    withContext(Dispatchers.IO) {
        try {
            kept.mkdirs()
            MapFiles.writeWhole(file, drawn)
        } catch (_: IOException) {}
    }
    return drawn
}

internal class PhoneLetters(private val kept: File) : MapResourceProvider {
    private val drawable = ConcurrentHashMap<LetterRange, Boolean>()

    override fun accepts(request: MapResourceRequest): Boolean {
        if (request.kind != MapResourceKind.Glyphs) return false
        val range = LetterRange.chinese(request.url) ?: return false
        return drawable.getOrPut(range) { paint(range).let { paint -> range.samples.all { paint.hasGlyph(text(it)) } } }
    }

    override suspend fun load(request: MapResourceLoadRequest): MapResourceLoad {
        val range = checkNotNull(LetterRange.chinese(request.url))
        return MapResourceLoad.Bytes(keptLetters(kept, range) { MapLetters.file(range, draw(range)) })
    }

    private fun draw(range: LetterRange): List<Letter> {
        val paint = paint(range)
        val bitmap = Bitmap.createBitmap(LetterSheet.SIDE, LetterSheet.SIDE, Bitmap.Config.ALPHA_8)
        val canvas = Canvas(bitmap)
        val codes = (range.first..range.last).filter { paint.hasGlyph(text(it)) }
        for ((cell, code) in codes.withIndex()) {
            val x = cell % LetterSheet.ACROSS * LetterSheet.CELL + LetterSheet.LEFT
            val y = cell / LetterSheet.ACROSS * LetterSheet.CELL + LetterSheet.BASELINE
            canvas.drawText(text(code), x.toFloat(), y.toFloat(), paint)
        }
        val alpha = ByteArray(bitmap.byteCount)
        bitmap.copyPixelsToBuffer(ByteBuffer.wrap(alpha))
        val sheet = LetterSheet(alpha, bitmap.rowBytes)
        return codes.mapIndexedNotNull { cell, code -> sheet.letter(code, cell, paint.measureText(text(code)).roundToInt()) }
    }

    private fun text(code: Int) = code.toChar().toString()

    private fun paint(range: LetterRange) =
        Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply {
            textSize = MapLetters.SIZE_PX.toFloat()
            textLocale = Locale.SIMPLIFIED_CHINESE
            typeface = Typeface.create(Typeface.DEFAULT, if (range.medium) 500 else 400, false)
            hinting = Paint.HINTING_OFF
        }

    companion object {
        private val used = AtomicBoolean()

        fun use(ctx: Context) {
            if (!used.compareAndSet(false, true)) return
            val all = File(ctx.cacheDir, "map-letters")
            val kept = File(all, "${BuildConfig.VERSION_CODE}-${Build.FINGERPRINT.hashCode()}")
            Thread { all.listFiles()?.filter { it != kept }?.forEach { it.deleteRecursively() } }.start()
            DefaultMapRuntime.configure { resourceProvider = PhoneLetters(kept) }
        }
    }
}
