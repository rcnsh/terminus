package sh.rcn.terminus.ui

import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.Card
import sh.rcn.terminus.NextAnswer
import sh.rcn.terminus.R

class WalkButtonTest {
    private val dir = listOf("../../../fixtures/answers", "../../fixtures/answers").map(::File).first { it.isDirectory }

    private fun card(name: String): Card = NextAnswer.parse(JSONObject(File(dir, "$name.json").readText())).card!!

    private fun press(card: Card, hasMaps: Boolean): List<String> {
        val opened = mutableListOf<String>()
        val maps = { to: sh.rcn.terminus.WalkTo ->
            if (hasMaps) opened += to.mapsUrl
            hasMaps
        }
        walkOn(card.onFoot!!, card.walkTo, maps) { opened += "stop $it" }
        return opened
    }

    @Test
    fun theButtonOpensTheEndTheServerSentInWalkingMode() {
        for (lang in listOf("", "zh/")) {
            val home = card(lang + "after-last-bus")
            assertEquals(
                listOf("https://www.google.com/maps/dir/?api=1&destination=1.291765,103.780419&travelmode=walking"),
                press(home, hasMaps = true),
            )
        }
        assertEquals("Walking directions to PGP", card("after-last-bus").onFoot!!.button)
        assertEquals("到 PGP 的步行路线", card("zh/after-last-bus").onFoot!!.button)
    }

    @Test
    fun withNoMapsAppTheStopOpensInstead() {
        assertEquals(listOf("stop PGP"), press(card("after-last-bus"), hasMaps = false))
    }

    @Test
    fun aWalkingLinkThatNothingOpensSaysSo() {
        val to = card("after-last-bus").walkTo!!
        val did = mutableListOf<String>()
        walkOrSay(
            to,
            {
                did += it.mapsUrl
                true
            },
        ) {
            did += "said"
        }
        assertEquals(listOf(to.mapsUrl), did)
        did.clear()
        walkOrSay(to, { false }) { did += "said" }
        assertEquals(listOf("said"), did)
    }

    @Test
    fun theMapAndTheCardShareOneWalkingLink() {
        val ui = File("src/main/java/sh/rcn/terminus/ui")
        val sources = ui.listFiles { f -> f.extension == "kt" }!!.associate { it.name to it.readText() }
        assertEquals(setOf("WalkButton.kt"), sources.filterValues { "mapsUri()" in it || "maps/dir" in it }.keys)
        assertEquals(
            listOf("AnswerCard.kt", "MapScreen.kt"),
            sources.filterValues { "ctx" in it && "openWalkingOrSay" in it }.keys.minus("WalkButton.kt").sorted(),
        )
    }

    @Test
    fun anEndWithNoPositionOpensTheStopNearIt() {
        val lost = card("walk-no-position")
        assertEquals("Find a stop near E3-06-12", lost.onFoot!!.button)
        assertEquals(listOf("stop RAFFLES"), press(lost, hasMaps = true))
        assertEquals(R.drawable.ic_pin, walkIcon(lost))
        assertEquals(R.drawable.ic_walk, walkIcon(card("after-last-bus")))
    }

    @Test
    fun everyCardWithActionsHasTheWalkButtonAboveThem() {
        val source = File("src/main/java/sh/rcn/terminus/ui/AnswerCard.kt").readText()
        val actions = source.substringAfter("internal fun Actions(").substringAfter(") {\n")
        assertTrue(actions.trimStart().startsWith("WalkButton(answer.card, turn)"))
        assertEquals(1, source.split("WalkButton(").size - 1)
    }

    @Test
    fun aTripWithABusHasNoWalkButton() {
        assertNull(card("class-bus").onFoot)
    }
}
