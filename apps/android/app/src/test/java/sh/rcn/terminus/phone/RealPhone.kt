package sh.rcn.terminus.phone

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.internal.Pump
import sh.rcn.terminus.*
import sh.rcn.terminus.ui.MainViewModel
import sh.rcn.terminus.ui.removed

enum class Fate {
    Taken,
    Cut,
    Lost,
    Refused,
}

class Did(val kind: String, val key: String?, val seq: Int, val by: String, val before: Int = 0) {
    var from: Int? = null
    var failed = false
    var conn: FakeConn? = null

    override fun toString() = "$by:$kind ${key ?: ""}#$seq(${if (failed) "failed" else from ?: "pending"})"
}

internal class RealPhone(val log: MutableList<String> = mutableListOf()) {
    val srv = Server()
    val app = App()
    lateinit var vm: MainViewModel
    val dids = mutableListOf<Did>()
    var seq = 0
    var landed = 0
    var landedKeys: List<String> = emptyList()
    var drawn = 0
    var drawnKeys: List<String> = emptyList()

    private val behind = mutableSetOf<String>()
    private val rowsSeen = mutableSetOf<String>()

    private fun drew() {
        drawn = landed
        drawnKeys = landedKeys
        behind.clear()
    }

    var widget = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    val prefs
        get() = app.prefs

    val asks
        get() = prefs.values["day-asks"] as Int? ?: 0

    val screen
        get() = vm.state.value.day?.items?.map { it.key }

    val kept
        get() = prefs.keptDay()?.items?.map { it.key }

    init {
        Net.install()
        Net.conns.forEach { it.disconnect() }
        Net.settle()
        forgetStatics()
        Net.onAsk = { c ->
            c.snapshot = srv.list()
            c.number = c.number.takeIf { it > 0 } ?: asks
        }
        prefs.values["crash-reports"] = false
        Store(app).pairWith("A")
        start()
        answerAll()
    }

    fun start() {
        Pump.thread = Thread.currentThread()
        vm = MainViewModel(app)
        vm.load()
        Net.settle()
    }

    fun polls(due: Boolean, waiting: Boolean = true, restart: Boolean = false) {
        if (due) prefs.values["day-fetched"] = 5L
        vm.load(restart = restart, waiting = waiting)
        Net.settle()
        log += "polls"
    }

    fun lists() = Net.open().filter { it.path == "/api/me/day" }

    fun cards() = Net.open().filter { it.path == "/api/me/next" }

    fun signals() = Net.open().filter { it.path == "/api/me/signal" }

    fun hear(c: FakeConn) {
        if (c.props.put("heard", "1") == null) srv.hears(c.body.getString("kind"), c.body.optString("trip").ifEmpty { null })
    }

    fun answerList(c: FakeConn, early: Boolean, fate: Fate) {
        val json = if (early) c.snapshot!! else srv.list()
        val widgets = c.props["widget"] == "1"
        when (fate) {
            Fate.Taken -> c.reply.complete(Reply(200, json.toString(), headers = srv.headers()))
            Fate.Cut -> c.reply.complete(Reply(200, "{", headers = srv.headers()))
            Fate.Lost -> c.reply.complete(Reply(0, "", lost = true))
            Fate.Refused -> c.reply.complete(Reply(500, "{}", headers = srv.headers()))
        }
        Net.settle()
        if (fate == Fate.Taken && c.number >= landed) {
            landed = c.number
            landedKeys = json.getJSONArray("items").let { a -> (0 until a.length()).map { a.getJSONObject(it).getString("key") } }
        }
        if (fate == Fate.Taken && !widgets) drew()
        log += "${if (widgets) "widget's " else ""}list ${c.number}${if (early) " (as asked)" else ""} $fate"
    }

    fun answerCard(c: FakeConn, fate: Fate) {
        c.reply.complete(
            if (fate == Fate.Taken) Reply(200, srv.card().toString(), headers = srv.headers())
            else if (fate == Fate.Refused) Reply(500, "{}") else Reply(0, "", lost = true)
        )
        Net.settle()
        log += "card $fate"
    }

    fun answerSignal(c: FakeConn, fate: Fate) {
        for (s in signals()) {
            if (fate != Fate.Refused || s !== c) hear(s)
            if (s === c) break
        }
        val d = dids.firstOrNull { it.conn === c }
        val next = asks + 1
        c.reply.complete(
            when (fate) {
                Fate.Taken -> Reply(200, srv.card().toString(), headers = srv.headers())
                Fate.Cut -> Reply(200, "{", headers = srv.headers())
                Fate.Lost -> Reply(0, "", lost = true)
                Fate.Refused -> Reply(500, "{}", headers = srv.headers())
            }
        )
        Net.settle()
        if (d != null) if (fate == Fate.Taken || fate == Fate.Cut) d.from = next else d.failed = true
        if (d?.by == "note" && !d.failed) behind += d.key!!
        if (d != null && d.by != "note" && (d.failed && d.by == "app" || !d.failed && (d.by == "card" || d.kind == "on"))) drew()
        log += "$fate ${d ?: c.body}"
    }

    private fun sent(d: Did, before: List<FakeConn>) {
        Net.settle()
        d.conn = signals().firstOrNull { it !in before } ?: return
        if (d.kind == "off" && d.key in landedKeys) rowsSeen += d.key!!
        dids += d
        log += "$d"
    }

    fun remove(key: String) {
        val item = vm.state.value.day?.items?.firstOrNull { it.key == key } ?: return
        val b = signals()
        vm.removeFromToday(item)
        sent(Did("off", key, ++seq, "app"), b)
    }

    fun undo() {
        val s = vm.state.value
        val key = s.removed.maxByOrNull { n -> s.presses.lastOrNull { it.item.key == n.item.key }?.place ?: 0 }?.item?.key ?: return
        val b = signals()
        val before = asks + 1
        rowsSeen += key
        vm.undoSkip(key)
        drew()
        sent(Did("on", key, ++seq, "app", before = before), b)
    }

    fun press(a: CardAction) {
        if (vm.sending.value) return
        val b = signals()
        val inList = a.id == "skipped" && screen?.contains(a.trip) == true
        vm.signal(a)
        val kind =
            when (a.id) {
                "skipped" -> "off"
                "reset" -> "on"
                else -> a.id
            }
        sent(Did(kind, a.trip.takeIf { kind == "off" || kind == "on" }, ++seq, if (inList) "app" else "card"), b)
    }

    fun widgetAsks() {
        val store = Store(app)
        val token = store.token ?: return
        widget.launch {
            val number = store.numberNextDay()
            val now = System.currentTimeMillis()
            try {
                val (json, lang) = Api(token).dayJson()
                store.saveDay(json, number, now, sentWith = token, lang = lang, place = null)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {}
        }
        Net.settle()
        lists().maxByOrNull { it.number }?.let { it.props["widget"] = "1" }
        log += "widget asks $asks"
    }

    fun notification(key: String, date: String? = srv.date, session: String? = Push.tag("A")) {
        val b = signals()
        widget.launch { LeaveAlerts.skip(app, LeaveAlerts.Skip(key, date, session)) }
        sent(Did("off", key, ++seq, "note"), b)
    }

    fun reopen(killed: Boolean) {
        close(vm)
        if (killed) {
            widget.cancel()
            widget = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        }
        for (d in dids.toList()) if (d.from == null && !d.failed && (d.by != "note" || killed)) {
            if (d.kind == "on" && d.by == "app") d.from = Int.MAX_VALUE else d.failed = true
        }
        Net.settle()
        if (killed) forgetStatics()
        drew()
        log += if (killed) "killed and reopened" else "reopened"
        start()
    }

    fun answerAll() {
        var n = 0
        while (Net.open().isNotEmpty()) {
            check(n++ < 60) { "requests without end" }
            val c = Net.open().first()
            when (c.path) {
                "/api/me/day" -> answerList(c, false, Fate.Taken)
                "/api/me/signal" -> answerSignal(c, Fate.Taken)
                "/api/me/next" -> answerCard(c, Fate.Taken)
                else -> {
                    c.reply.complete(Reply(404, "{}"))
                    Net.settle()
                }
            }
        }
    }

    fun wanted(key: String, onScreen: Boolean): Boolean? {
        val keys = if (onScreen) drawnKeys else landedKeys
        val list = if (onScreen) drawn else landed
        val away =
            dids
                .lastOrNull { (it.kind == "away" || it.kind == "back") && it.from != null }
                ?.takeIf { it.kind == "away" && list < it.from!! }
        val its = dids.filter { it.key == key && !it.failed }.filter { it.from != null || it.by == "app" && (onScreen || it.kind == "on") }
        if (onScreen && key in behind) return null
        val last = its.lastOrNull()
        if (key !in keys) {
            val skip = dids.lastOrNull { (it.kind == "away" || it.kind == "back") && it.from != null }?.takeIf { it.kind == "away" }
            if (skip != null && (last?.seq ?: 0) < skip.seq) return false
            if (last?.kind != "on" || key !in rowsSeen || list >= (last.from?.takeIf { it != Int.MAX_VALUE } ?: last.before)) return false
        }
        val open = last?.takeIf { d -> d.from.let { it == null || it > list } }
        if (open?.kind == "off") return false
        if (away != null) return last?.kind == "on" && last.seq > away.seq
        return true
    }

    fun faults(): List<String> {
        val out = mutableListOf<String>()
        val s = screen
        val k = kept
        for (key in KEYS) {
            wanted(key, true)?.let { w ->
                if (s != null && w != (key in s))
                    out +=
                        "screen ${if (w) "hides" else "shows"} a class it should ${if (w) "show" else "not"}: last ${dids.lastOrNull { it.key == key }?.let { "${it.by}:${it.kind} ${if (it.failed) "failed" else if (it.from == null) "pending" else "taken"}" }}"
            }
            wanted(key, false)?.let { w ->
                if (k != null && w != (key in k))
                    out +=
                        "kept ${if (w) "hides" else "shows"} a class it should ${if (w) "show" else "not"}: last ${dids.lastOrNull { it.key == key }?.let { "${it.by}:${it.kind} ${if (it.failed) "failed" else if (it.from == null) "pending" else "taken"}" }}"
            }
        }
        val removed = vm.state.value.removed.map { it.item.key }
        for (key in removed) if (s != null && key in s) out += "offers Undo for a class on the list"
        if (removed.size != removed.toSet().size) out += "offers Undo twice for a class"
        if (vm.skipped.value?.key?.let { key -> s != null && key in s } == true) out += "says removed of a class on the list"
        return out
    }
}
