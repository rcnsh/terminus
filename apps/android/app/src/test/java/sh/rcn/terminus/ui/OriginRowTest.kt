package sh.rcn.terminus.ui

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.NextAnswer
import sh.rcn.terminus.Origin
import sh.rcn.terminus.Target

class OriginRowTest {
    private fun answer(origin: String) = NextAnswer.parse(JSONObject("""{"label":"D2","searchFrom":"PGP","origin":$origin}"""))

    private val home = answer("""{"label":"KR MRT","text":"From KR MRT","trip":{"to":"COM3","label":"COM 3","arriveBy":1234}}""")
    private val none = answer("null")

    @Test
    fun theRowIsThereOnlyOnceLocationIsRefused() {
        assertTrue(hasOriginRow(refused = true, home, failed = false))
        assertFalse(hasOriginRow(refused = false, home, failed = false))
    }

    @Test
    fun anAnswerWithNoStartHasNoRowWhateverElsewhereStartsFrom() {
        assertFalse(hasOriginRow(refused = true, none, failed = false))
        assertEquals("PGP", none.searchFrom)
    }

    @Test
    fun theRowKeepsItsPlaceWhileTheFirstAnswerIsAwaitedAndNotOnceItFailed() {
        assertTrue(hasOriginRow(refused = true, null, failed = false))
        assertFalse(hasOriginRow(refused = true, null, failed = true))
        assertTrue("a saved answer offline", hasOriginRow(refused = true, home, failed = true))
    }

    @Test
    fun theTripToChangeIsReadFromTheAnswer() {
        val com3 = Target.Code("COM3", "COM 3")
        assertEquals(Origin("From KR MRT", Target.Search(com3, null, 1234)), home.origin)
        assertEquals(Target.SavedPlace("_home"), answer("""{"text":"From COM 3","trip":{"place":"_home","label":"Home"}}""").origin?.trip)
        assertEquals(com3, answer("""{"text":"From PGP","trip":{"to":"COM3","label":"COM 3"}}""").origin?.trip)
        assertNull(answer("""{"text":"From PGP"}""").origin?.trip)
        assertNull(answer("""{"label":"PGP"}""").origin)
    }
}
