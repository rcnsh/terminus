package sh.rcn.terminus.phone

import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test
import sh.rcn.terminus.NextAnswer
import sh.rcn.terminus.ui.MapAim
import sh.rcn.terminus.ui.MapSheet
import sh.rcn.terminus.ui.MapViewModel
import sh.rcn.terminus.ui.Tab
import sh.rcn.terminus.ui.stopOnMap
import sh.rcn.terminus.ui.walkOn

class WalkMapTest {
    @Test
    fun theWalkButtonOpensTheMapAtTheStopTheServerSent() = phone {
        val map = MapViewModel(app)
        val dir = listOf("../../../fixtures/answers", "../../fixtures/answers").map(::File).first { it.isDirectory }
        for ((name, stop) in listOf("walk-no-position" to "RAFFLES", "zh/walk-no-position" to "RAFFLES", "after-last-bus" to "PGP")) {
            val card = NextAnswer.parse(JSONObject(File(dir, "$name.json").readText())).card!!
            val tabs = mutableListOf<Tab>()
            walkOn(card.onFoot!!, card.walkTo, openMaps = { false }, showOnMap = stopOnMap(map, tabs::add))
            assertEquals(MapSheet.Stop(stop), map.state.value.sheet)
            assertEquals(stop, (map.state.value.aim as MapAim.Stop).code)
            assertEquals(true, (map.state.value.aim as MapAim.Stop).close)
            assertEquals(listOf(Tab.Map), tabs)
        }
        close(map)
    }
}
