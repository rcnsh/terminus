package sh.rcn.terminus

import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ResidenceTest {
    private val campus = Campus.parse(JSONObject(File("../../../fixtures/setup/campus-en.json").readText()))

    private fun residence(code: String) = campus.residences.first { it.code == code }

    private fun read(json: String) = ProfileDoc(JSONObject(json))

    private fun shown(json: String) = campus.residenceOf(read(json))?.name

    private fun stops(of: Residence) = JSONArray(of.stops).toString()

    private val sharing = listOf("TEMBUSU" to "UTR", "SHEARES" to "KRH")

    @Test
    fun `a residence that shares its stops is shown and saved as the one picked`() {
        for ((code, first) in sharing) {
            val picked = residence(code)
            assertEquals("$code shares its stops", residence(first).stops, picked.stops)
            val doc = read("""{"home":{"stops":${stops(picked)},"residence":"$first"},"homeWalkMin":9}""")
            doc.setResidence(picked)
            assertEquals("before the server answers", picked, campus.residenceOf(doc))
            val home = doc.json.getJSONObject("home")
            assertEquals(code, home.getString("residence"))
            assertEquals(picked.stops, home.getJSONArray("stops").stringList())
            assertEquals("with its walk", picked.minutes, doc.homeWalkMin)
        }
    }

    @Test
    fun `the residence the profile names stays the one shown when it is read again`() {
        assertEquals("Tembusu College", shown("""{"home":{"stops":["UTOWN"],"residence":"TEMBUSU"},"homeWalkMin":4}"""))
        assertEquals("Sheares Hall", shown("""{"home":{"stops":["HSSML-OPP","BIZ2"],"residence":"SHEARES"},"homeWalkMin":3}"""))
        assertEquals(
            "in either order of its stops",
            "Sheares Hall",
            shown("""{"home":{"stops":["BIZ2","HSSML-OPP"],"residence":"SHEARES"}}"""),
        )
        assertEquals("UTown Residence", shown("""{"home":{"stops":["UTOWN"],"residence":"UTR"}}"""))
    }

    @Test
    fun `stops chosen by hand are saved with no residence`() {
        val doc = read("""{"home":{"stops":["UTOWN"],"residence":"TEMBUSU"},"homeWalkMin":4}""")
        doc.setHomeStops(listOf("COM3", "UTOWN"))
        val home = doc.json.getJSONObject("home")
        assertTrue("the key is sent, as null", home.has("residence") && home.isNull("residence"))
        assertEquals(listOf("COM3", "UTOWN"), doc.homeStops)
        assertNull(campus.residenceOf(doc))
        doc.setHomeStops(listOf("UTOWN"))
        assertTrue(doc.json.getJSONObject("home").isNull("residence"))
        assertNull("the server says which residence these stops are, not the phone", campus.residenceOf(doc))
    }

    @Test
    fun `no residence, or one this list lacks, shows none whatever the stops`() {
        assertNull(shown("""{"home":{"stops":["UTOWN"],"residence":null}}"""))
        assertNull(shown("""{"home":{"stops":["UTOWN"],"residence":"NEW-HALL"}}"""))
        assertNull(shown("""{"home":null}"""))
        assertNull(shown("""{}"""))
    }

    @Test
    fun `a profile whose home has no residence key shows the first residence with its stops`() {
        assertEquals("UTown Residence", shown("""{"home":{"stops":["UTOWN"]}}"""))
        assertEquals("Kent Ridge Hall", shown("""{"home":{"stops":["HSSML-OPP","BIZ2"]}}"""))
        assertEquals("Prince George's Park (PGP)", shown("""{"home":{"stops":["PGPR","PGP"]}}"""))
        assertNull(shown("""{"home":{"stops":["COM3"]}}"""))
    }

    @Test
    fun `a class or a place set to a food court is named as the food court, not by its code`() {
        for ((code, name) in listOf("THE-DECK" to "The Deck", "TECHNO-EDGE" to "Techno Edge", "FRONTIER-FOOD" to "Frontier")) {
            assertEquals(name, campus.placeName(code))
            assertEquals("it is no stop", code, campus.stopName(code))
        }
        assertEquals("COM 3", campus.placeName("COM3"))
        assertEquals("a building is not where a class is saved", "E1", campus.placeName("E1"))
        assertEquals("NEW-PLACE", campus.placeName("NEW-PLACE"))
    }

    private fun saved(sent: String, kept: String) = isSaved(JSONObject(sent), JSONObject(kept), "2026-10-07")

    @Test
    fun `a save read back counts as saved when the server names the residence itself`() {
        val byHand = """{"home":{"stops":["UTOWN"],"residence":null},"homeWalkMin":4}"""
        val tembusu = """{"home":{"stops":["UTOWN"],"residence":"TEMBUSU"},"homeWalkMin":4}"""
        assertTrue(saved(tembusu, tembusu))
        assertTrue(
            "the first residence with stops chosen by hand",
            saved(byHand, """{"home":{"stops":["UTOWN"],"residence":"UTR"},"homeWalkMin":4}"""),
        )
        assertTrue(saved(byHand, byHand))
        assertTrue("a server from before the field", saved(tembusu, """{"home":{"stops":["UTOWN"]},"homeWalkMin":4}"""))
        assertTrue("a server from before the field", saved(byHand, """{"home":{"stops":["UTOWN"]},"homeWalkMin":4}"""))
        assertFalse("another residence", saved(tembusu, """{"home":{"stops":["UTOWN"],"residence":"UTR"},"homeWalkMin":4}"""))
        assertFalse("no residence", saved(tembusu, byHand))
        assertFalse("other stops", saved(tembusu, """{"home":{"stops":["COM3"],"residence":"TEMBUSU"},"homeWalkMin":4}"""))
        assertFalse("other stops", saved(byHand, """{"home":{"stops":["COM3"],"residence":null},"homeWalkMin":4}"""))
        assertFalse("no home", saved(tembusu, """{"home":null,"homeWalkMin":4}"""))
    }
}
