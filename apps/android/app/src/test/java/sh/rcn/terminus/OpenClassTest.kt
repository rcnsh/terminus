package sh.rcn.terminus

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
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

    @Test
    fun aKeyThatNamesNoClassOpensNothing() {
        assertNull(profile().classWithKey("t1"))
        assertNull(profile().classWithKey(""))
        assertNull(profile().classKey(imported = true, 3))
        assertNull(profile(emptyList()).classWithKey(profile().classKey(imported = true, 0)!!))
    }
}
