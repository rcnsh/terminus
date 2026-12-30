package sh.rcn.terminus

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OpenClassTest {
    private val cs2030 = """{"day":1,"arriveByMin":600,"to":"COM3","label":"CS2030","venue":"COM1-0204"}"""
    private val gea1000 = """{"day":3,"arriveByMin":540,"to":"UTOWN","label":"GEA1000","venue":"UT-AUD1"}"""
    private val ma1521 = """{"day":2,"arriveByMin":480,"to":"LT27","label":"MA1521","venue":"LT27"}"""
    private val gym = """{"day":4,"arriveByMin":1080,"to":"UTOWN","label":"Gym","venue":""}"""
    private val choir = """{"day":5,"arriveByMin":1140,"to":"KR-MRT","label":"Choir","venue":""}"""

    private fun profile(trips: List<String> = listOf(cs2030, gea1000, ma1521)) =
        ProfileDoc(JSONObject("""{"trips":[${trips.joinToString(",")}],"manual":[$gym,$choir]}"""))

    private fun ProfileDoc.without(imported: Boolean, index: Int) =
        copy().also { it.removeClass(imported, index, classAt(imported, index)!!) }

    private fun ProfileDoc.open(key: String) = classWithKey(key)?.let { (imported, i) -> (if (imported) trips else manual)[i].label }

    @Test
    fun movingAClassAfterAnEarlierRowDisappearsKeepsTheOtherChoice() {
        val picked = JSONObject(cs2030).put("to", "UTOWN").put("chosenStop", true).toString()
        val before = profile(listOf(gea1000, cs2030, picked))
        val after = profile(listOf(cs2030, picked))
        after.setClassStop(true, 1, before.classAt(true, 1)!!, "KR-MRT")
        assertEquals(listOf("KR-MRT", "UTOWN"), after.trips.map { it.to })
    }

    @Test
    fun removingAnAutomaticClassTwiceLeavesItsExplicitlyPlacedTwin() {
        val picked = JSONObject(cs2030).put("chosenStop", true).toString()
        val before = profile(listOf(cs2030, picked))
        val after = profile(listOf(picked))
        after.removeClass(true, 0, before.classAt(true, 0)!!)
        assertTrue(after.classAt(true, 0)!!.getBoolean("chosenStop"))
    }

    @Test
    fun thePickerStaysWithItsClassWhenOneBeforeItIsRemoved() {
        val before = profile()
        val key = before.classKey(imported = true, 1)!!
        assertEquals("GEA1000", before.open(key))
        val after = before.without(imported = true, 0)
        assertEquals(true to 0, after.classWithKey(key))
        assertEquals("GEA1000", after.open(key))
    }

    @Test
    fun removingTheOpenClassClosesItsPicker() {
        val before = profile()
        val key = before.classKey(imported = true, 1)!!
        assertNull(before.without(imported = true, 1).classWithKey(key))
        val last = before.classKey(imported = false, 0)!!
        assertNull(before.without(imported = false, 0).classWithKey(last))
    }

    @Test
    fun aClassRemovedFromTheOtherListOrAfterItLeavesThePickerWhereItIs() {
        val before = profile()
        val key = before.classKey(imported = false, 1)!!
        assertEquals("Choir", before.without(imported = true, 0).open(key))
        assertEquals("Choir", before.without(imported = false, 0).open(key))
        val first = before.classKey(imported = true, 0)!!
        assertEquals(true to 0, before.without(imported = true, 2).classWithKey(first))
    }

    @Test
    fun ofTwoClassesAlikeTheOneOpenedIsOpen() {
        val twice = profile(listOf(cs2030, cs2030, ma1521))
        assertEquals(true to 0, twice.classWithKey(twice.classKey(imported = true, 0)!!))
        assertEquals(true to 1, twice.classWithKey(twice.classKey(imported = true, 1)!!))
    }

    @Test
    fun aStopChangedElsewhereLeavesThePickerOpen() {
        val before = profile()
        val key = before.classKey(imported = true, 1)!!
        val after = before.copy().also { it.setClassStop(imported = true, 1, before.classAt(imported = true, 1)!!, "KR-MRT") }
        assertEquals("GEA1000", after.open(key))
    }

    private fun gymAt(stop: String) = """{"day":4,"arriveByMin":1080,"to":"$stop","label":"Gym","venue":""}"""

    private fun gyms(vararg stops: String) =
        ProfileDoc(JSONObject("""{"trips":[],"manual":[${stops.joinToString(",", transform = ::gymAt)}]}"""))

    private fun ProfileDoc.openAt(index: Int, removing: Int): String? {
        val key = classKey(imported = false, index)!!
        val left = without(imported = false, removing)
        return classKeyWithout(key, imported = false, removing)?.let(left::classWithKey)?.let { (_, i) -> "${left.manual[i].to} at $i" }
    }

    @Test
    fun thePickerStaysOpenWhenTheOtherClassAlikeButForTheStopIsRemoved() {
        assertEquals("KR-MRT at 0", gyms("UTOWN", "KR-MRT").openAt(1, removing = 0))
        assertEquals("UTOWN at 0", gyms("UTOWN", "KR-MRT").openAt(0, removing = 1))
    }

    @Test
    fun thePickerStaysWithItsClassWhenOneOfSeveralAlikeButForTheStopIsRemoved() {
        assertEquals("KR-MRT at 0", gyms("UTOWN", "KR-MRT", "COM3").openAt(1, removing = 0))
        assertEquals("COM3 at 1", gyms("UTOWN", "KR-MRT", "COM3").openAt(2, removing = 0))
        assertEquals("COM3 at 1", gyms("UTOWN", "KR-MRT", "COM3").openAt(2, removing = 1))
        assertEquals("UTOWN at 0", gyms("UTOWN", "KR-MRT", "COM3").openAt(0, removing = 1))
        assertEquals("KR-MRT at 1", gyms("UTOWN", "KR-MRT", "COM3").openAt(1, removing = 2))
    }

    @Test
    fun thePickerStaysWithItsClassWhenItsTwinIsRemoved() {
        assertEquals("UTOWN at 0", gyms("UTOWN", "UTOWN").openAt(1, removing = 0))
        assertEquals("UTOWN at 0", gyms("UTOWN", "UTOWN").openAt(0, removing = 1))
        assertEquals("UTOWN at 1", gyms("UTOWN", "UTOWN", "UTOWN").openAt(2, removing = 0))
    }

    @Test
    fun thePickerStaysWithItsClassWhenARemovalFails() {
        val before = gyms("UTOWN", "KR-MRT")
        val moved = before.classKeyWithout(before.keys()[1], imported = false, 0)!!
        assertEquals(false to 0, before.without(imported = false, 0).openClass(moved, "KR-MRT"))
        assertEquals(false to 1, before.openClass(moved, "KR-MRT"))
        val again = before.openKeyWithout(moved, "KR-MRT", imported = false, 0)!!
        assertEquals("removed again", false to 0, before.without(imported = false, 0).openClass(again, "KR-MRT"))
        assertEquals("the stop changed elsewhere", false to 0, gyms("COM3").openClass(moved, "KR-MRT"))
        assertNull("no telling which", gyms("UTOWN", "COM3").openClass(moved, "KR-MRT"))
        val twins = gyms("UTOWN", "UTOWN")
        assertEquals(false to 1, twins.openClass(twins.keys()[1], "UTOWN"))
        assertNull(before.openClass("t1", "UTOWN"))
    }

    @Test
    fun removingTheOpenClassClosesItsPickerThoughOthersAreAlike() {
        assertNull(gyms("UTOWN", "KR-MRT", "COM3").openAt(1, removing = 1))
        assertNull(gyms("UTOWN", "UTOWN").openAt(0, removing = 0))
        assertNull(gyms("UTOWN", "UTOWN").openAt(1, removing = 1))
    }

    @Test
    fun aClassRemovedFromTheOtherListLeavesTheKeyAsItIs() {
        val before = profile()
        val key = before.classKey(imported = false, 1)!!
        assertEquals(key, before.classKeyWithout(key, imported = true, 0))
        assertEquals("Choir", before.without(imported = true, 0).open(key))
        assertNull(before.classKeyWithout("t1", imported = true, 0))
    }

    @Test
    fun aKeyThatNamesNoClassOpensNothing() {
        assertNull(profile().classWithKey("t1"))
        assertNull(profile().classWithKey(""))
        assertNull(profile().classKey(imported = true, 3))
        assertNull(profile(emptyList()).classWithKey(profile().classKey(imported = true, 0)!!))
    }

    @Test
    fun aClassKeepsItsKeyWhenItsStopOrTheOrderOfItsFieldsChanges() {
        val before = profile()
        val key = before.classKey(imported = true, 1)
        val moved = before.copy().also { it.setClassStop(imported = true, 1, before.classAt(imported = true, 1)!!, "KR-MRT") }
        assertEquals(key, moved.classKey(imported = true, 1))
        val saved = """{"venue":"UT-AUD1","label":"GEA1000","to":"UTOWN","arriveByMin":540,"day":3}"""
        assertEquals(key, profile(listOf(cs2030, saved)).classKey(imported = true, 1))
    }

    @Test
    fun theClassesLeftKeepTheirRowsWhenOneAlikeIsRemoved() {
        val before = gyms("UTOWN", "KR-MRT", "COM3")
        val (_, second, third) = before.keys()
        val left = before.without(imported = false, 0)
        val rows = before.rowsWithout(emptyMap(), imported = false, 0)
        assertEquals(listOf(second, third), left.keys().map(rows::get))
        val last = left.rowsWithout(rows, imported = false, 0)
        assertEquals(listOf(third), left.without(imported = false, 0).keys().map(last::get))
    }

    private fun ProfileDoc.keys() = manual.indices.map { classKey(imported = false, it)!! }

    private fun added(label: String) = gyms().apply { addManual(TimetableClass(4, 1080, null, "UTOWN", label, "")) }

    @Test
    fun aClassAddedKeepsItsKeyOnceTheServerHasTidiedItsName() {
        assertEquals("Gym A", added(" Gym  \u3000A ").manual.single().label)
        assertEquals(added("Gym A").keys(), added(" Gym  \u3000A ").keys())
    }

    @Test
    fun aRemovalWhoseClassIsGoneSaysSoAndTakesNoOther() {
        val third = gyms("UTOWN", "KR-MRT", "COM3").keys()[2]
        val gone = gyms("UTOWN", "KR-MRT").also { it.removal(third, "COM3")(it) }
        assertTrue(gone.missed)
        assertEquals(listOf("UTOWN", "KR-MRT"), gone.manual.map { it.to })
        val first = gyms("UTOWN", "KR-MRT").keys()[0]
        val movedUp = gyms("KR-MRT").also { it.removal(first, "UTOWN")(it) }
        assertTrue(movedUp.missed)
        assertEquals(listOf("KR-MRT"), movedUp.manual.map { it.to })
    }

    @Test
    fun aRemovalTakesTheClassItNames() {
        val three = gyms("UTOWN", "KR-MRT", "COM3")
        three.removal(three.keys()[1], "KR-MRT")(three)
        assertFalse(three.missed)
        assertEquals(listOf("UTOWN", "COM3"), three.manual.map { it.to })
    }

    @Test
    fun aRemovalMadeAgainOnANewerCopyTakesNoLookAlike() {
        val seen = gyms("UTOWN", "KR-MRT")
        val alreadyGone = gyms("KR-MRT").also(seen.removal(seen.keys()[0], "UTOWN"))
        assertTrue(alreadyGone.missed)
        assertEquals(listOf("KR-MRT"), alreadyGone.manual.map { it.to })
        val afterTheFirst = gyms("KR-MRT", "COM3")
        val firstRefused = gyms("UTOWN", "KR-MRT", "COM3").also(afterTheFirst.removal(afterTheFirst.keys()[0], "KR-MRT"))
        assertFalse(firstRefused.missed)
        assertEquals(listOf("UTOWN", "COM3"), firstRefused.manual.map { it.to })
    }

    @Test
    fun aClassStillToBeRemovedWaitsForItsTurnThoughItWasChangedElsewhere() {
        val before = profile()
        val removed = before.classKey(imported = true, 1)!!
        val renamed = gyms("COM3").keys().single().replace("Gym", "Gym 2")
        assertNull(before.classWithKey(renamed))
        val leaving = mapOf(removed to "UTOWN", renamed to "COM3")
        assertEquals(mapOf(renamed to "COM3"), before.leavingWithout(leaving, imported = true, 1))
    }

    @Test
    fun noTwoClassesShareARowWhenOneAlikeIsAddedAfterARemoval() {
        fun ProfileDoc.ids(rows: Map<String, String>) = keys().map { rowId(rows, it) }
        val rows = gyms("UTOWN", "KR-MRT").rowsWithout(emptyMap(), imported = false, 0)
        val again = gyms("KR-MRT", "COM3")
        val (kept, new) = again.ids(rows)
        assertEquals(gyms("UTOWN", "KR-MRT").keys()[1], kept)
        assertNotEquals(kept, new)
        assertEquals(listOf(new), gyms("COM3").ids(again.rowsWithout(rows, imported = false, 0)))
    }
}
