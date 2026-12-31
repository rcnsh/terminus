package sh.rcn.terminus

import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SearchTest {
    @Test
    fun elsewhereMatchesShortcutNamesAndTheirDestinationsWithoutMergingHomeAndUTown() {
        val home = Place("_home", "Home")
        val profile = ProfileDoc(JSONObject())
        profile.setHomeStops(listOf("UTOWN", "PGP"))
        profile.addPlace("UTown", "UTOWN")
        profile.addPlace("Gym", "UHALL")
        val shortcuts = listOf(home) + profile.places.map { Place(it.key, it.label) }
        val campus =
            listOf(
                Destination("UTOWN", "UTown", "UTOWN", "stop", aliases = listOf("University Town")),
                Destination("UHALL", "UHall", "UHALL", "stop"),
                Destination("PGP", "PGP", "PGP", "stop"),
                Destination("GYM1", "Gymnasium", "UHALL", "building"),
            )
        fun results(query: String) = elsewhereResults(shortcuts, profile, campus, query)
        fun keys(query: String) = results(query).first.map { it.place.key }
        fun found(query: String) = results(query).second.flatMap { it.second }.map { it.code }
        assertEquals(listOf("_home"), keys(" home "))
        assertEquals(listOf("_home"), keys("pgp"))
        assertEquals(shortcuts.take(2).map { it.key }, keys("UTown"))
        assertEquals(keys("UTown"), keys("University Town"))
        assertEquals(listOf(shortcuts.last().key), keys("Gym"))
        assertEquals(keys("Gym"), keys("UHall"))
        assertEquals(listOf("GYM1"), found("Gym"))
        assertEquals(listOf("UHALL"), found("UHall"))
        assertEquals(emptyList<String>(), found("UTown"))
        assertEquals(emptyList<String>(), keys("GYM1"))
        assertEquals(listOf(shortcuts.last()), elsewhereResults(shortcuts, null, emptyList(), "gym").first.map { it.place })
    }

    private val spec =
        JSONObject(File(listOf("../../../fixtures", "../../fixtures").map(::File).first { it.isDirectory }, "search.json").readText())

    private fun JSONArray?.strings(): List<String> = if (this == null) emptyList() else (0 until length()).map { getString(it) }

    private val index =
        spec.getJSONObject("destinations").getJSONArray("index").let { a ->
            (0 until a.length()).map { i ->
                val x = a.getJSONObject(i)
                Destination(
                    x.getString("code"),
                    x.getString("label"),
                    x.getString("stopCode"),
                    x.getString("kind"),
                    aliases = x.optJSONArray("aliases").strings(),
                    codes = x.optJSONArray("codes").strings(),
                )
            }
        }

    @Test
    fun theDestinationSearchRanksEveryCaseAsTheWebDoes() {
        val d = spec.getJSONObject("destinations")
        val queries = d.getJSONArray("queries")
        for (i in 0 until queries.length()) {
            val c = queries.getJSONObject(i)
            val q = c.getString("q")
            val got = rankDestinations(index, q, d.getInt("limit")).map { "${it.kind}:${it.code}" }
            assertEquals("\"$q\": ${c.optString("why")}", c.getJSONArray("expect").strings(), got)
        }
    }

    @Test
    fun theResultsStandUnderTheSharedHeadings() {
        val queries = spec.getJSONObject("headings").getJSONArray("queries")
        for (i in 0 until queries.length()) {
            val c = queries.getJSONObject(i)
            val q = c.getString("q")
            val want = c.getJSONArray("expect").let { a -> (0 until a.length()).map { a.getJSONArray(it) } }
            val got = elsewhereResults(emptyList(), null, index, q).second
            assertEquals(
                "\"$q\": ${c.optString("why")}",
                want.map { it.getString(0) to it.getJSONArray(1).strings() },
                got.map { (heading, rows) -> heading to rows.map { "${it.kind}:${it.code}" } },
            )
        }
    }

    @Test
    fun theBusesTabSearchRanksEveryCaseAsTheWebDoes() {
        val b = spec.getJSONObject("busesTab")
        val campus = b.getJSONObject("campus")
        val stops =
            campus.getJSONArray("stops").let { a ->
                (0 until a.length()).map { i ->
                    val x = a.getJSONObject(i)
                    MapStop(x.getString("code"), x.getString("name"), 0.0, 0.0, emptyList(), x.optStringOrNull("longName"))
                }
            }
        val index =
            busesTabIndex(
                stops,
                CampusMap.serviceCodes(campus.getJSONObject("routes")),
                CampusMap.stopAliases(campus.optJSONArray("destinations")),
            )
        fun id(h: BusHit) =
            when (h) {
                is BusHit.Service -> "service:${h.svc}"
                is BusHit.Stop -> "stop:${h.code}"
            }
        assertEquals(b.getJSONArray("index").strings(), index.map(::id))
        val queries = b.getJSONArray("queries")
        for (i in 0 until queries.length()) {
            val c = queries.getJSONObject(i)
            val q = c.getString("q")
            assertEquals(
                "\"$q\": ${c.optString("why")}",
                c.getJSONArray("expect").strings(),
                searchBuses(q, index, b.getInt("limit")).map(::id),
            )
        }
    }

    @Test
    fun eachKindIsOneGroupInTheOrderOfItsBestResult() {
        val index =
            listOf(
                Destination("COM3", "COM 3", "COM3", "stop"),
                Destination("COM1", "COM1", "COM1", "building"),
                Destination("OPP-COM", "Opp COM", "OPP-COM", "stop"),
                Destination("LT27", "LT27", "S17", "landmark"),
            )
        val ranked = rankDestinations(index, "com")
        assertEquals(listOf("stop:COM3", "building:COM1", "stop:OPP-COM"), ranked.map { "${it.kind}:${it.code}" })
        assertEquals(
            listOf("stop:COM3", "stop:OPP-COM", "building:COM1"),
            SearchRank.grouped(ranked) { it.kind }.map { "${it.kind}:${it.code}" },
        )
        val buildingFirst = listOf("building:COM1", "stop:COM3", "building:COM2", "stop:OPP")
        assertEquals(
            listOf("building:COM1", "building:COM2", "stop:COM3", "stop:OPP"),
            SearchRank.grouped(buildingFirst) { it.substringBefore(':') },
        )
    }

    @Test
    fun aLandmarkIsDescribedByTheStopsThatServeIt() {
        TestStrings.install()
        val campus = Campus.parse(JSONObject(File("../../../fixtures/setup/campus-en.json").readText()))
        val deck = campus.destinations.first { it.code == "THE-DECK" }
        assertEquals(listOf("AS5", "NUSS-OPP"), deck.stops)
        assertEquals("${campus.stopName("AS5")} or ${campus.stopName("NUSS-OPP")} stop", campus.stopLine("THE-DECK"))
        assertEquals("${campus.stopName("COM3")} stop", campus.stopLine("COM3"))
        val bare = campus.copy(destinations = listOf(deck.copy(stops = emptyList())))
        assertEquals("The Deck", bare.stopLine("THE-DECK"))
    }

    @Test
    fun aStopAndABuildingWithOneCodeAreTwoResultsInTheWherePicker() {
        val stop = Destination("COM3", "COM3", "COM3", "stop")
        val building = Destination("COM3", "COM3", "COM3", "building")
        assertNotEquals(stop.id, building.id)
        val row = Destination("COM3", "COM3", "COM3", "timetable", detail = "CS2030")
        assertTrue(stop.isPlaceOf(row))
        assertFalse(building.isPlaceOf(row))
        assertFalse(row.isPlaceOf(row))
        val (top, rest) = whereResults(listOf(stop, building), listOf(row), "COM3")
        assertEquals(listOf("timetable:COM3"), top.map { it.id })
        assertEquals(listOf("building:COM3"), rest.map { it.id })
        assertEquals(listOf(row) to emptyList<Destination>(), whereResults(listOf(stop, building), listOf(row), " "))
    }
}
