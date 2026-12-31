package sh.rcn.terminus

import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class VisibleAreaTest {
    private val shared =
        JSONObject(File(listOf("../../../fixtures", "../../fixtures").map(::File).first { it.isDirectory }, "visible-area.json").readText())
    private val cases = shared.getJSONArray("cases")

    @Test
    fun everySharedCaseSaysWhetherTheWordsCoverTheMarkerOrItsNameAndWhereTheyGo() {
        val counts = shared.getJSONArray("counts")
        for (i in 0 until counts.length()) {
            val c = counts.getJSONObject(i)
            val (left, top, right, bottom) = c.getJSONArray("count").doubles().toList()
            val (x, y) = c.getJSONArray("at").doubles().toList()
            val keep = Keep.named(c.getString("stop"), c.getDouble("text"))
            val free = c.getJSONArray("free").doubles().let { Free(it[0], it[1], it[2]) }
            val aside = c.optJSONArray("aside")?.doubles()?.let { it[0] to it[1] }
            assertEquals(c.getString("name"), aside, keep.stepAside(Cover(left, top, right, bottom), x to y, free))
        }
    }

    private fun JSONArray.doubles() = DoubleArray(length()) { getDouble(it) }

    private fun JSONArray.arrays() = (0 until length()).map { getJSONArray(it).doubles() }

    private fun camera(o: JSONObject) = o.getJSONArray("center").doubles().let { MapCamera(it[1], it[0], o.getDouble("zoom")) }

    @Test
    fun everySharedCasePutsTheCameraWhereTheOtherClientsDo() {
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            val name = c.getString("name")
            val size = c.getJSONArray("size").doubles()
            val area = VisibleArea(size[0], size[1], c.getJSONArray("covers").arrays().map { Cover(it[0], it[1], it[2], it[3]) })
            val point = c.optJSONArray("point")?.doubles()
            val keep = if (c.has("stop")) Keep.named(c.getString("stop"), c.getDouble("text")) else Keep.MARK
            val got =
                when (c.getString("does")) {
                    "show" -> area.show(point!![1], point[0], camera(c.getJSONObject("camera")), keep)
                    "centre" -> area.centre(point!![1], point[0], c.getDouble("zoom"), keep)
                    else -> {
                        val (sw, ne) = c.getJSONArray("bounds").arrays()
                        val mark = if (c.has("stop")) Marked(point!![1], point[0], keep) else null
                        area.fit(sw + ne, c.getDouble("minZoom"), c.getDouble("maxZoom"), mark)
                    }
                }
            if (c.isNull("gives")) {
                assertNull(name, got)
                continue
            }
            val want = camera(c.getJSONObject("gives"))
            assertEquals(name, want.lat, got!!.lat, 1e-6)
            assertEquals(name, want.lon, got.lon, 1e-6)
            assertEquals(name, want.zoom, got.zoom, 1e-4)
        }
    }
}
