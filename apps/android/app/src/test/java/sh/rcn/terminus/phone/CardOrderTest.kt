package sh.rcn.terminus.phone

import java.io.File
import java.time.Instant
import java.time.ZoneId
import kotlin.math.sign
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test
import sh.rcn.terminus.L
import sh.rcn.terminus.R
import sh.rcn.terminus.StepTarget
import sh.rcn.terminus.Target
import sh.rcn.terminus.ui.BusChoice
import sh.rcn.terminus.ui.SavedTimes

class CardOrderTest {
    private val orders =
        JSONArray(File("../../../fixtures/card-orders.json").readText()).let { all ->
            (0 until all.length())
                .map { i -> all.getJSONArray(i).let { o -> (0 until o.length()).map(o::getString) } }
                .filterNot { "today list asked" in it }
        }

    private val buses = mapOf("chosen" to 0, "second" to 1)
    private val selects = buses + ("best" to 0)
    private val taps = mapOf("save" to 0, "second" to 1)
    private val saves = setOf("save", "second", "button")
    private val gym = Target.SavedPlace("gym")
    private val beforeTheEndMs = mapOf("left" to 0L, "past" to 0L, "near" to 60_000L, "nearly" to 60_000L)
    private val apartMs = mapOf("pair before" to -120_000L, "pair after" to 120_000L)
    private val driftMs = 45_000L
    private val closerMs = 75_000L
    private val withoutList = setOf("bare", "taken", "met", "walk", "idle", "left", "near")
    private val fixtures = File("../../../fixtures/answers")

    private fun List<String>.has(word: String) = any { word in it }

    private enum class Ends {
        Boarding,
        Leaving,
    }

    private class Read(
        val shown: String?,
        val said: String,
        val open: Boolean,
        val bus: Int?,
        val hasBus: Boolean,
        val namesIt: Boolean,
        val noted: Int?,
    ) {
        val line
            get() = "$shown, $said, ${if (open) "open" else "shut"}"
    }

    private fun JSONObject.catches(to: JSONObject) =
        getJSONObject("leave").put("svc", to["svc"]).put("stopCode", to["stop"]).put("board", to["board"])

    private fun String.moved(byMs: Long) = Instant.parse(this).plusMillis(byMs).toString()

    private fun JSONObject.follows(bus: JSONObject, byMs: Long, code: String) {
        val journey = JSONObject(bus.getJSONObject("journey").toString())
        val board = journey.getString("boardAt").moved(byMs)
        val clock = Instant.parse(board).atZone(ZoneId.of("Asia/Singapore")).toLocalTime().toString().take(5)
        journey.put("boardAt", board).getJSONObject("bus").put("board", clock)
        put("to", JSONObject().put("svc", journey.getJSONObject("bus")["svc"]).put("stop", code).put("board", board))
        put("leaveAt", bus.getString("leaveAt").moved(byMs)).put("journey", journey)
    }

    private fun card(p: RealPhone, name: String, how: String, home: Target, ends: Ends, apartMs: Long?): JSONObject {
        val json = p.srv.card()
        val list = json.getJSONObject("card").getJSONObject("compare")
        val rows = list.getJSONArray("rows").let { all -> (0 until all.length()).map(all::getJSONObject) }
        if (apartMs != null) {
            val drifted = if (how == "drift" || how == "met") apartMs - apartMs.sign * driftMs else apartMs
            val code = json.getJSONObject("leave").getString("stopCode")
            rows.first { !it.getBoolean("selected") }.follows(rows.first { it.getBoolean("selected") }, drifted, code)
            if (how == "closer") {
                val journey = rows.first { it.getBoolean("selected") }.getJSONObject("journey")
                val board = journey.getString("boardAt").moved(apartMs.sign * closerMs)
                journey.put("boardAt", board)
                json.getJSONObject("leave").put("board", board)
            }
        }
        for (row in rows) row.optJSONObject("to")?.let { row.put("keptUntil", if (ends == Ends.Leaving) row["leaveAt"] else it["board"]) }
        val tapped = rows.first { !it.getBoolean("selected") }
        selects[how]?.let { n ->
            val at = rows.filter { !it.getBoolean("selected") }[n]
            val to = at.getJSONObject("to")
            for (row in rows) row.put("selected", row === at)
            json.catches(to)
            if (how in buses) list.put("chosen", to) else at.put("to", JSONObject.NULL).put("recommended", true)
        }
        val trip = if ((name == "there") == (home == Target.Plan)) "place:gym" else "4:600:UTOWN"
        list.put("trip", if (how == "moved") "another" else trip)
        json.getJSONObject("card").put("tripId", if (trip.startsWith("place:")) JSONObject.NULL else "2026-08-27/$trip")
        beforeTheEndMs[how]?.let { early ->
            json.put("asOf", Instant.parse(tapped.getString("keptUntil")).minusMillis(early).toString())
        }
        if (how in withoutList) json.getJSONObject("card").remove("compare")
        when (how) {
            "taken",
            "met" -> json.catches(tapped.getJSONObject("to"))
            "walk" -> walks(json)
            "idle" -> idles(json)
        }
        json.optJSONObject("dest")?.put("label", name) ?: json.put("dest", JSONObject().put("label", name))
        return json
    }

    private fun walks(json: JSONObject) {
        val walk = JSONObject(File(fixtures, "class-walk.json").readText())
        json.put("leave", walk["leave"]).put("bus", JSONObject.NULL)
        for (key in listOf("journey", "onFoot")) json.getJSONObject("card").put(key, walk.getJSONObject("card")[key])
    }

    private fun idles(json: JSONObject) {
        val idle = JSONObject(File(fixtures, "skipped-undo.json").readText())
        for (key in listOf("leave", "bus")) json.put(key, JSONObject.NULL)
        val card = idle.getJSONObject("card").put("staleAt", json.getJSONObject("card")["staleAt"])
        json.put("mode", idle["mode"]).put("card", card)
    }

    private fun read(p: RealPhone, others: List<StepTarget?>): Read {
        val s = p.vm.state.value
        val list = s.answer?.card?.compare
        val choice = p.vm.choice.value?.takeIf { it.target == s.target }
        val said =
            when (val state = choice?.state) {
                null -> "saved"
                is BusChoice.State.Saving -> "saving"
                is BusChoice.State.Checking -> "checking"
                is BusChoice.State.Unsure -> "unsure"
                is BusChoice.State.Failed -> if (state.why == null) "failed" else "refused"
            }
        val shown = s.answer?.destLabel?.takeIf { it != "before" } ?: if (s.error == null) "checking" else "nothing"
        val open =
            list != null &&
                s.answer?.destLabel == shown &&
                !p.vm.sending.value &&
                s.error == null &&
                SavedTimes.of(p.vm.link.value, s.answer, choice, s.target) == null
        val bus = s.answer?.busToCatch.takeIf { list != null }
        return Read(
            shown,
            said,
            open,
            others.indexOfFirst { bus != null && StepTarget.same(it, bus) }.takeIf { it >= 0 },
            hasBus = list != null && list.trip != "another",
            namesIt = choice?.state !is BusChoice.State.Failed || list?.trip == choice.trip,
            noted = list?.let { choice?.rowIn(it) }?.let(list.rows::indexOf),
        )
    }

    private fun wrong(script: List<String>, home: Target = Target.Plan, ends: Ends = Ends.Boarding): List<String> {
        val order = script.filter { it !in apartMs }
        val apart = apartMs[script.first()]
        val p = RealPhone()
        val there = if (home == Target.Plan) gym else Target.Plan
        try {
            val out = mutableMapOf<String, FakeConn>()
            val asked = mutableMapOf<String?, Int>("first" to 0)
            val cards = mutableMapOf<String?, String>()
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
                        "landed",
                        "fails" -> Reply(0, "", lost = true)
                        "refused" -> Reply(409, """{"error":"no"}""")
                        else -> Reply(200, card(p, name, how, home, ends, apart).toString(), headers = p.srv.headers())
                    }
                if (reply.status == 200) cards[name] = how
                out.remove(name)!!.reply.complete(reply)
                Net.settle()
            }
            if (home != Target.Plan) {
                p.vm.load(restart = true)
                Net.settle()
                next("before")
                answers("before", "old")
                asked.clear()
                asked["first"] = 0
            }
            if (home == Target.Plan) p.vm.load(restart = true) else p.vm.select(home)
            Net.settle()
            next("first")
            answers("first", "old")
            val others = p.vm.state.value.answer!!.card!!.compare!!.rows.filter { !it.selected }.map { it.to }
            var last = read(p, others)
            if (last.line != "first, saved, open") return listOf("starts as ${last.line}")
            fun reads(event: String, says: String? = null) {
                val now = read(p, others)
                val told = generateSequence { p.vm.lostChoice.value?.also(p.vm::lostChoiceSaid)?.said }.take(2).toList()
                val wanted = mapOf("failed" to L.s(R.string.compare_failed), "refused" to "No.")[says]
                if (told != listOfNotNull(wanted)) faults += "TOLD $told after $event"
                if (!now.namesIt) faults += "NAMES ANOTHER BUS after $event"
                if (now.noted != null && now.noted != tapped) faults += "NOTE UNDER ANOTHER BUS after $event"
                if (now.shown !in asked || last.shown !in asked || "there" in listOf(now.shown, last.shown)) {
                    last = now
                    return
                }
                if (now.said in setOf("failed", "refused") && now.bus == tapped) faults += "NOT CHANGED OVER ITS OWN BUS after $event"
                if (
                    last.said in setOf("saving", "checking", "unsure") &&
                        now.said == "saved" &&
                        now.bus != tapped &&
                        now.hasBus &&
                        cards[now.shown] != "past"
                )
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
                        "there" -> p.vm.select(there)
                        "back" -> p.vm.select(home)
                        "button" -> p.vm.removeFromToday(p.vm.state.value.day!!.items.first())
                        else -> p.vm.load(restart = name == "newer")
                    }
                    Net.settle()
                    if (!next(name)) off = off ?: "$name was not sent"
                    if (wanted.isNotEmpty()) {
                        reads(said)
                        if (last.line != wanted) off = off ?: "$line => ${last.line}"
                    }
                    continue
                }
                if (name == "again" && !next(name)) off = off ?: "did not ask again"
                if (name !in out) {
                    off = off ?: "$name is not on its way"
                    continue
                }
                answers(name, how)
                val line = wanted.removeSuffix(", again")
                reads(said, says = line.substringAfter(", says ", "").ifEmpty { null })
                if (last.line != line.substringBefore(", says ")) off = off ?: "$said: $wanted => ${last.line}"
                val check = if (name == "second") "recheck" else "check"
                if (
                    (how == "lost" || how == "landed" || name in taps && ", checking," in wanted) &&
                        order.any { it.startsWith("$check ") } &&
                        !next(check)
                )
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
        val wrong = orders.filter { !it.has(" kept:") }.flatMap { o -> wrong(o).map { "${o.names()} | $it" } }
        assertEquals("${wrong.size} wrong:\n${wrong.joinToString("\n")}", 0, wrong.size)
    }

    @Test
    fun aFavouritesCardsAreJudgedApartFromNext() {
        val trips = orders.filter { o ->
            (o.has("there asked") || beforeTheEndMs.keys.any { o.has(" $it:") }) && !o.has(" kept:") && !o.has(" idle:")
        }
        val wrong = trips.flatMap { o -> wrong(o, gym).map { "${o.names()} | $it" } }
        assertEquals("${wrong.size} wrong:\n${wrong.joinToString("\n")}", 0, wrong.size)
    }

    @Test
    fun aChoiceEndsWhenItsRowSays() {
        val timed = orders.filter { o -> beforeTheEndMs.keys.any { o.has(" $it:") } }
        val wrong = timed.flatMap { o -> wrong(o, ends = Ends.Leaving).map { "${o.names()} | $it" } }
        assertEquals("${wrong.size} wrong:\n${wrong.joinToString("\n")}", 0, wrong.size)
    }

    private fun List<String>.names() = joinToString(", ") { it.substringBefore(":") }
}
