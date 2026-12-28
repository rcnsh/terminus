package sh.rcn.terminus.widget

import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.TestStrings

class WidgetPreviewTest {
    private val stops = JSONObject(listOf("../../api/data/stops.json", "../api/data/stops.json").map(::File).first { it.isFile }.readText())

    @Test
    fun theD2InThePickerGoesFromTheStopNamedToCom3InTwoStops() {
        val all = stops.getJSONArray("stops")
        val codes = (0 until all.length()).map(all::getJSONObject).associate { it.getString("name") to it.getString("code") }
        val route = stops.getJSONObject("routes").getJSONArray("D2").let { r -> (0 until r.length()).map(r::getString) }
        for (words in listOf("values", "values-zh")) {
            val detail = TestStrings.read(words).getValue("preview_detail")
            val from = route.indexOf(codes.getValue(detail.substringBefore(" · ")))
            assertTrue(words, from >= 0 && "COM3" in detail)
            assertEquals(words, 2, route.withIndex().first { (i, code) -> i > from && code == "COM3" }.index - from)
        }
    }

    @Test
    fun theTripPreviewWritesItsTimesOneWay() {
        for (words in listOf("values", "values-zh")) {
            val text = TestStrings.read(words)
            for (key in listOf("preview_leave", "preview_arrive")) assertTrue(
                "$words $key",
                Regex("(?<!\\d)\\d{2}:\\d{2}").containsMatchIn(text.getValue(key)),
            )
        }
    }
}
