package sh.rcn.terminus

import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class HomeStopsTest {
    private val fixtures = File("../../../fixtures")
    private val spec = JSONObject(File(fixtures, "home-stops.json").readText())
    private val campus = Campus.parse(JSONObject(File(fixtures, "setup/campus-en.json").readText()))
    private val groups = homeStops(campus)

    private fun JSONArray.strings() = (0 until length()).map { getString(it) }

    private fun found(query: String) = findHomeStops(groups, query).map { g -> g.map { it.code } }

    @Test
    fun everyStopHasTheNamesEveryClientShows() {
        val names = spec.getJSONObject("names")
        assertEquals(
            names.keys().asSequence().associateWith { names.getJSONArray(it).strings() },
            groups.flatten().associate { it.code to listOfNotNull(it.name, it.short) },
        )
    }

    @Test
    fun eachSearchFindsWhatEveryClientFinds() {
        val queries = spec.getJSONArray("queries")
        for (i in 0 until queries.length()) {
            val x = queries.getJSONObject(i)
            val expect = x.getJSONArray("expect")
            assertEquals(x.getString("why"), (0 until expect.length()).map { expect.getJSONArray(it).strings() }, found(x.getString("q")))
        }
    }

    @Test
    fun everyStopIsFoundFirstByItsOwnNamesAndCodeWithTheStopAcrossItsRoad() {
        assertEquals(campus.stops.map { it.code }.sorted(), groups.flatten().map { it.code }.sorted())
        for (s in campus.stops) {
            val shown = groups.flatten().first { it.code == s.code }
            for (q in
                listOf(s.name, s.fullName, s.code, shown.name, s.name.uppercase(), " ${s.fullName.replace(" ", "  ")} ")) assertEquals(
                q,
                listOfNotNull(s.code, s.opposite),
                found(q).first(),
            )
            assertEquals(s.code, s.name.startsWith("Opp "), shown.name.startsWith("Opposite "))
        }
    }
}
