package sh.rcn.terminus.phone

import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test
import sh.rcn.terminus.StepTarget
import sh.rcn.terminus.ui.BusChoice
import sh.rcn.terminus.ui.SavedTimes

class CardOrderTest {
    private val orders =
        JSONArray(File("../../../fixtures/card-orders.json").readText()).let { all ->
            (0 until all.length()).map { i -> all.getJSONArray(i).let { o -> (0 until o.length()).map(o::getString) } }
        }

    private val buses = mapOf("chosen" to 0, "second" to 1)
    private val taps = mapOf("save" to 0, "second" to 1)
    private val saves = setOf("save", "second", "button")

    private class Read(val shown: String?, val said: String, val open: Boolean, val bus: Int?) {
        val line
            get() = "$shown, $said, ${if (open) "open" else "shut"}"
    }

    private fun card(p: RealPhone, name: String, how: String): JSONObject {
        val json = p.srv.card()
        val list = json.getJSONObject("card").getJSONObject("compare")
        buses[how]?.let { n ->
            val rows = list.getJSONArray("rows")
            val at = (0 until rows.length()).filter { !rows.getJSONObject(it).getBoolean("selected") }[n]
            for (i in 0 until rows.length()) rows.getJSONObject(i).put("selected", i == at)
            list.put("chosen", rows.getJSONObject(at).getJSONObject("to"))
        }
        json.getJSONObject("dest").put("label", name)
        return json
    }

    private fun read(p: RealPhone, others: List<StepTarget?>): Read {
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
        val bus = s.answer?.card?.compare?.rows?.firstOrNull { it.selected }?.to
        return Read(s.answer?.destLabel, said, open, others.indexOf(bus).takeIf { bus != null && it >= 0 })
    }

    private fun wrong(order: List<String>): List<String> {
        val p = RealPhone()
        try {
            val out = mutableMapOf<String, FakeConn>()
            val asked = mutableMapOf<String?, Int>("first" to 0)
            val faults = mutableListOf<String>()
            var tapped: Int? = null
            var off: String? = null
            fun next(name: String): Boolean {
                val path = mapOf("save" to "/api/me/step", "second" to "/api/me/step", "button" to "/api/me/signal")[name] ?: "/api/me/next"
                out[name] = Net.open().firstOrNull { it.path == path && it !in out.values } ?: return false
                asked[name] = asked.size
                taps[name]?.let { tapped = it }
                return true
            }
            fun answers(name: String, how: String) {
                val reply =
                    when (how) {
                        "lost",
                        "fails" -> Reply(0, "", lost = true)
                        "refused" -> Reply(409, """{"error":"no"}""")
                        else -> Reply(200, card(p, name, how).toString(), headers = p.srv.headers())
                    }
                out.remove(name)!!.reply.complete(reply)
                Net.settle()
            }
            p.vm.load(restart = true)
            Net.settle()
            next("first")
            answers("first", "old")
            val others = p.vm.state.value.answer!!.card!!.compare!!.rows.filter { !it.selected }.map { it.to }
            var last = read(p, others)
            if (last.line != "first, saved, open") return listOf("starts as ${last.line}")
            fun reads(event: String) {
                val now = read(p, others)
                if (now.said in setOf("failed", "refused") && now.bus == tapped) faults += "NOT CHANGED OVER ITS OWN BUS after $event"
                if (last.said in setOf("saving", "checking", "unsure") && now.said == "saved" && now.bus != tapped)
                    faults += "CHANGED OVER ANOTHER BUS after $event"
                if (now.shown != last.shown && (now.shown !in saves || last.shown in saves) && asked[now.shown]!! < asked[last.shown]!!)
                    faults += "OLDER CARD after $event"
                last = now
            }
            for (line in order) {
                val (said, wanted) = (line.split(": ") + "").take(2)
                val (name, how) = said.split(" ")
                if (how == "asked") {
                    when (name) {
                        in taps ->
                            p.vm.state.value.answer!!.card!!.compare!!.let { l ->
                                p.vm.choose(l.trip!!, l.rows.first { it.to == others[taps.getValue(name)] })
                            }
                        "button" -> p.vm.removeFromToday(p.vm.state.value.day!!.items.first())
                        else -> p.vm.load(restart = name == "newer")
                    }
                    Net.settle()
                    if (!next(name)) off = off ?: "$name was not sent"
                    continue
                }
                if (name == "again" && !next(name)) off = off ?: "did not ask again"
                if (name !in out) {
                    off = off ?: "$name is not on its way"
                    continue
                }
                answers(name, how)
                reads(said)
                if (last.line != wanted.removeSuffix(", again")) off = off ?: "$line => ${last.line}"
                if ("checking" in wanted && (how == "lost" || name in taps) && !next(if (name == "second") "recheck" else "check"))
                    off = off ?: "was not read back"
            }
            val extra = p.cards()
            if (extra.isNotEmpty()) off = off ?: "${extra.size} more asked for"
            extra.forEach { it.reply.complete(Reply(0, "", lost = true)) }
            Net.settle()
            p.vm.load(restart = true)
            Net.settle()
            if (next("fresh"))
                answers("fresh", order.map { it.substringBefore(":").substringAfter(" ") }.lastOrNull { it in buses } ?: "old")
            reads("fresh")
            if (last.shown != "fresh") faults += "NO FRESH CARD"
            if (!last.open) faults += "LOCKED UNDER A FRESH CARD"
            if (last.said !in setOf("saved", "failed", "refused")) faults += "UNCONFIRMED UNDER A FRESH CARD"
            return listOfNotNull(off) + faults
        } finally {
            close(p.vm)
        }
    }

    @Test
    fun everyCardIsPlacedByWhenItWasAskedFor() {
        val wrong = orders.flatMap { o -> wrong(o).map { "${o.joinToString(", ") { it.substringBefore(":") }} | $it" } }
        assertEquals("${wrong.size} wrong:\n${wrong.joinToString("\n")}", 0, wrong.size)
    }
}
