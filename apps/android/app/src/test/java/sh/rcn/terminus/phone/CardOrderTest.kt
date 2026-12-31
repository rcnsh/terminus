package sh.rcn.terminus.phone

import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test
import sh.rcn.terminus.ui.BusChoice
import sh.rcn.terminus.ui.SavedTimes

class CardOrderTest {
    private val orders =
        JSONArray(File("../../../fixtures/card-orders.json").readText()).let { all ->
            (0 until all.length()).map { i -> all.getJSONArray(i).let { o -> (0 until o.length()).map(o::getString) } }
        }

    private fun card(p: RealPhone, name: String, chosen: Boolean): JSONObject {
        val json = p.srv.card()
        val list = json.getJSONObject("card").getJSONObject("compare")
        if (chosen) {
            val rows = list.getJSONArray("rows")
            val at = (0 until rows.length()).first { !rows.getJSONObject(it).getBoolean("selected") }
            for (i in 0 until rows.length()) rows.getJSONObject(i).put("selected", i == at)
            list.put("chosen", rows.getJSONObject(at).getJSONObject("to"))
        }
        json.getJSONObject("dest").put("label", name)
        return json
    }

    private fun seen(p: RealPhone): String {
        val s = p.vm.state.value
        val choice = p.vm.choice.value
        val said =
            when (val state = choice?.state) {
                null -> "saved"
                is BusChoice.State.Saving -> "saving"
                is BusChoice.State.Checking -> "checking"
                is BusChoice.State.Unsure -> "unsure"
                is BusChoice.State.Failed -> if (state.why == null) "failed" else "refused"
            }
        val open = !p.vm.sending.value && SavedTimes.of(p.vm.link.value, s.answer, choice, s.target) == null
        return "${s.answer?.destLabel}, $said, ${if (open) "open" else "shut"}"
    }

    private fun wrong(order: List<String>): String? {
        val p = RealPhone()
        try {
            val out = mutableMapOf<String, FakeConn>()
            fun next(name: String): Boolean {
                val path = mapOf("save" to "/api/me/step", "button" to "/api/me/signal")[name] ?: "/api/me/next"
                out[name] = Net.open().firstOrNull { it.path == path && it !in out.values } ?: return false
                return true
            }
            fun answers(c: FakeConn, reply: Reply) {
                c.reply.complete(reply)
                Net.settle()
            }
            p.vm.load(restart = true)
            Net.settle()
            next("first")
            answers(out.remove("first")!!, Reply(200, card(p, "first", false).toString(), headers = p.srv.headers()))
            if (seen(p) != "first, saved, open") return "starts as ${seen(p)}"
            for (line in order) {
                val (said, wanted) = (line.split(": ") + "").take(2)
                val (name, how) = said.split(" ")
                if (how == "asked") {
                    when (name) {
                        "save" ->
                            p.vm.state.value.answer!!.card!!.compare!!.let { l -> p.vm.choose(l.trip!!, l.rows.first { !it.selected }) }
                        "button" -> p.vm.removeFromToday(p.vm.state.value.day!!.items.first())
                        else -> p.vm.load(restart = name == "newer")
                    }
                    Net.settle()
                    if (!next(name)) return "$name was not sent"
                    continue
                }
                if (name == "again" && !next(name)) return "did not ask again"
                val c = out.remove(name) ?: return "$name is not on its way"
                answers(
                    c,
                    when (how) {
                        "lost",
                        "fails" -> Reply(0, "", lost = true)
                        "refused" -> Reply(409, """{"error":"no"}""")
                        else -> Reply(200, card(p, name, how == "chosen").toString(), headers = p.srv.headers())
                    },
                )
                if (how == "lost" && !next("check")) return "was not read back"
                if (seen(p) != wanted.removeSuffix(", again")) return "$line => ${seen(p)}"
            }
            val extra = p.cards().size
            return if (extra == 0) null else "$extra more asked for"
        } finally {
            close(p.vm)
        }
    }

    @Test
    fun everyCardIsPlacedByWhenItWasAskedFor() {
        val wrong = orders.mapNotNull { o -> wrong(o)?.let { "${o.joinToString(", ") { it.substringBefore(":") }} | $it" } }
        assertEquals("${wrong.size} wrong:\n${wrong.joinToString("\n")}", 0, wrong.size)
    }
}
