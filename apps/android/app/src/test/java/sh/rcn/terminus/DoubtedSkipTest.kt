package sh.rcn.terminus

import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DoubtedSkipTest {
    private val day = DayPlan.parse(JSONObject(File("../../../fixtures/answers/day.json").readText()))
    private val item = day.items.first()
    private val without = day.copy(items = day.items - item)
    private val doubted = DoubtedSkip()

    @Test
    fun aListWithoutTheClassSaysTheServerTookIt() {
        doubted.failed(item.key)
        assertTrue(doubted.taken(without))
        assertFalse("only once", doubted.taken(without))
    }

    @Test
    fun aListThatStillHasTheClassLeavesTheMessage() {
        doubted.failed(item.key)
        assertFalse(doubted.taken(day))
        assertFalse("settled by that list", doubted.taken(without))
    }

    @Test
    fun aListWithNothingInDoubtAsksForNothing() {
        assertFalse(doubted.taken(without))
        doubted.failed(item.key)
        doubted.clear()
        assertFalse(doubted.taken(without))
    }

    @Test
    fun theListAfterAFailureDropsTheMessageAndAsksForTheCard() {
        val source = File("src/main/java/sh/rcn/terminus/ui/MainViewModel.kt").readText()
        val remove = source.substringAfter("fun removeFromToday(").substringBefore("\n    }\n")
        assertTrue(remove.indexOf("doubted.failed(item.key)") in 0 until remove.lastIndexOf("newList()"))
        val load = source.substringAfter("private fun loadDay(place: Fix?)").substringBefore("\n    }\n")
        assertTrue("if (doubted.taken(kept.plan)) skipWasTaken(token)" in load)
        val taken = source.substringAfter("private fun skipWasTaken(").substringBefore("\n    }\n")
        assertTrue("_lostPress.value = null" in taken)
        assertTrue("askPlan(token)" in taken)
        val ask = source.substringAfter("private fun askPlan(").substringBefore("\n    }\n")
        assertEquals("one card and no list", 1, Regex("""\bApi\(|\bload\w*\(""").findAll(taken + ask).count())
    }
}
