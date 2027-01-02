package sh.rcn.terminus

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.core.content.edit
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlin.math.abs
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import org.json.JSONArray
import org.json.JSONObject
import sh.rcn.terminus.widget.UPDATING

internal fun terminusPrefs(ctx: Context): SharedPreferences = ctx.applicationContext.getSharedPreferences("terminus", Context.MODE_PRIVATE)

internal fun SharedPreferences.dayFetchedAt(now: Long): Long {
    val at = getLong(Store.KEY_DAY_AT, 0)
    if (!KeptCard.ahead(at, now)) return at
    edit { remove(Store.KEY_DAY_AT) }
    return 0
}

internal fun SharedPreferences.keptDay(): DayPlan? {
    val raw = getString(Store.KEY_DAY, null) ?: return null
    return runCatching { DayPlan.parse(JSONObject(raw)) }.getOrNull()?.let(::asPressed)
}

class KeptDay(val plan: DayPlan, val number: Int, val fetchedAtMs: Long, val places: Set<Int>)

private data class Said(val place: Int, val knownFrom: Int, val date: String, val off: Boolean, val key: String) {
    val counts
        get() = knownFrom != 0

    fun kept() = "$place $knownFrom $date ${if (off) "off" else "on"} $key"

    fun sameTrip(other: Said) = key == other.key && date == other.date

    companion object {
        fun read(kept: String): Said? {
            val parts = kept.split(' ', limit = 5)
            if (parts.size < 5) return null
            return Said(parts[0].toIntOrNull() ?: return null, parts[1].toIntOrNull() ?: return null, parts[2], parts[3] == "off", parts[4])
        }
    }
}

private val SharedPreferences.said: List<Said>
    get() = getStringSet(Store.KEY_DAY_OUT, null).orEmpty().mapNotNull(Said::read)

private val SharedPreferences.places: Set<Int>
    get() = said.map { it.place }.toSet()

private fun SharedPreferences.Editor.putSaid(all: List<Said>) {
    if (all.isEmpty()) remove(Store.KEY_DAY_OUT) else putStringSet(Store.KEY_DAY_OUT, all.map { it.kept() }.toSet())
}

private fun SharedPreferences.asPressed(day: DayPlan) = withoutTakenOff(words.on(withUndone(day)))

private val SharedPreferences.words: List<TodayWord>
    get() {
        val now = System.currentTimeMillis()
        val listAskedAt = getLong(Store.KEY_DAY_ASKED, 0).takeIf { it <= now } ?: 0
        return TodayWord.read(getString(Store.KEY_DAY_WORDS, null)).filter { it.fromMs in listAskedAt..now }
    }

private fun SharedPreferences.Editor.putWords(all: List<TodayWord>) {
    if (all.isEmpty()) remove(Store.KEY_DAY_WORDS) else putString(Store.KEY_DAY_WORDS, JSONArray(all.map { it.kept() }).toString())
}

internal fun SharedPreferences.hear(answer: NextAnswer, askedAtMs: Long, landedAtMs: Long) {
    val word = TodayWord.of(answer.card, askedAtMs, landedAtMs) ?: return
    edit { putWords(words.filter { it.outlives(word) } + word) }
}

private fun SharedPreferences.takenRows(date: String): JSONObject =
    runCatching { JSONObject(getString(Store.KEY_DAY_ROWS, null).orEmpty()) }
        .getOrNull()
        ?.takeIf { it.optString("date") == date }
        ?.optJSONObject("rows") ?: JSONObject()

private fun SharedPreferences.listedRow(date: String, key: String): JSONObject? {
    val list = runCatching { JSONObject(getString(Store.KEY_DAY, null).orEmpty()) }.getOrNull() ?: return null
    if ("${list.optStringOrNull("date")}" != date) return null
    val items = list.optJSONArray("items") ?: return null
    val rows = (0 until items.length()).mapNotNull(items::optJSONObject)
    val row = rows.firstOrNull { it.optString("key") == key } ?: return null
    val ahead =
        rows.drop(rows.indexOf(row) + 1).filter { it.optString("startsAt") == row.optString("startsAt") }.map { it.optString("key") }
    return JSONObject(row.toString()).put("aheadOf", JSONArray(ahead))
}

private fun List<DayItem>.withRow(kept: JSONObject): List<DayItem> {
    val row = DayPlan.parse(JSONObject().put("items", JSONArray().put(kept))).items.firstOrNull() ?: return this
    val ahead = kept.optJSONArray("aheadOf")?.let { keys -> (0 until keys.length()).map(keys::optString) }.orEmpty()
    val at = indexOfFirst { it.startsAtMs > row.startsAtMs || it.key in ahead }.takeIf { it >= 0 } ?: size
    return take(at) + row + drop(at)
}

private fun SharedPreferences.lastSkip(date: String): Int =
    getString(Store.KEY_DAY_SKIP, null)?.split(' ', limit = 2)?.takeIf { it.last() == date }?.first()?.toIntOrNull() ?: 0

private fun SharedPreferences.withUndone(day: DayPlan): DayPlan {
    val number = getInt(Store.KEY_DAY_NUMBER, 0)
    val listed = day.items.map { it.key }.toSet()
    val skip = lastSkip("${day.date}")
    val newest = said.filter { it.counts && it.date == "${day.date}" }.sortedBy { it.place }.associateBy { it.key }.values
    val undone = newest.filter {
        !it.off && it.key !in listed && it.place > skip && it.knownFrom != Int.MAX_VALUE && number < abs(it.knownFrom)
    }
    if (undone.isEmpty()) return day
    val rows = takenRows("${day.date}")
    return day.copy(items = undone.mapNotNull { rows.optJSONObject(it.key) }.fold(day.items) { items, row -> items.withRow(row) })
}

private fun SharedPreferences.withoutTakenOff(day: DayPlan): DayPlan {
    val newest = said.filter { it.counts && it.date == "${day.date}" }.sortedBy { it.place }.associateBy { it.key }
    val every = newest[Store.EVERY_TRIP]?.takeIf { it.off }
    return day.copy(
        items =
            day.items.filterNot { row ->
                val its = newest[row.key]
                its?.off == true || (every != null && row.toCome && (its == null || its.place < every.place))
            }
    )
}

internal val SharedPreferences.nextDay: Int
    get() = getInt(Store.KEY_DAY_ASKS, 0) + 1

internal fun SharedPreferences.numberNextDay(): Int = nextDay.also { edit { putInt(Store.KEY_DAY_ASKS, it) } }

internal fun SharedPreferences.keptList(): KeptDay? =
    keptDay()?.let {
        KeptDay(it, getInt(Store.KEY_DAY_NUMBER, 0), dayFetchedAt(System.currentTimeMillis()), places)
    }

internal fun SharedPreferences.keepDay(
    json: JSONObject,
    number: Int,
    fetchedAtMs: Long,
    lang: String,
    askedAtMs: Long = fetchedAtMs,
): KeptDay {
    val asked = DayPlan.parse(json)
    if (number < getInt(Store.KEY_DAY_NUMBER, 0))
        keptList()?.let {
            return it
        }
    edit {
        putString(Store.KEY_DAY, json.toString())
        putInt(Store.KEY_DAY_NUMBER, number)
        putLong(Store.KEY_DAY_AT, fetchedAtMs)
        putLong(Store.KEY_DAY_ASKED, askedAtMs)
        putWords(words.filter { it.fromMs >= askedAtMs })
        putString(Store.KEY_DAY_LANG, lang)
        putSaid(said.unknownTo(number, asked.date))
    }
    return KeptDay(asPressed(asked), number, fetchedAtMs, places)
}

internal fun SharedPreferences.press(date: String?, key: String, off: Boolean, countsAtOnce: Boolean = false): Int {
    val place = getInt(Store.KEY_DAY_PRESSES, 0) + 1
    val row = if (off) listedRow("$date", key) else null
    edit {
        if (row != null) {
            putString(Store.KEY_DAY_ROWS, JSONObject().put("date", "$date").put("rows", takenRows("$date").put(key, row)).toString())
        }
        putInt(Store.KEY_DAY_PRESSES, place)
        putSaid(said + Said(place, if (countsAtOnce) -nextDay else 0, "$date", off, key))
    }
    return place
}

internal fun SharedPreferences.taken(place: Int) {
    val press = said.firstOrNull { it.place == place } ?: return
    edit {
        putSaid(said.filterNot { it.sameTrip(press) && it.place <= place } + press.copy(knownFrom = nextDay))
        if (press.key == Store.EVERY_TRIP) {
            if (press.off) putString(Store.KEY_DAY_SKIP, "$place ${press.date}") else remove(Store.KEY_DAY_SKIP)
        }
    }
}

internal fun SharedPreferences.failed(place: Int) = edit { putSaid(said.filterNot { it.place == place }) }

internal fun SharedPreferences.isNewest(place: Int): Boolean {
    val press = said.firstOrNull { it.place == place } ?: return false
    return said.none { it.sameTrip(press) && it.place > place }
}

private fun List<Said>.unknownTo(number: Int, day: String?): List<Said> {
    val left = filter { (it.knownFrom <= 0 || number < it.knownFrom) && (day == null || it.date >= day) }
    val skips = left.filter { it.key == Store.EVERY_TRIP && it.off }
    return filter { it in left || (!it.off && skips.any { skip -> skip.date == it.date && skip.place < it.place }) }
}

private const val ENDED_FOR_MS = 24 * 60 * 60_000L

internal fun SharedPreferences.endedTrips(now: Long): Map<String, Long> =
    getString(Store.KEY_ENDED, null)
        ?.let { runCatching { JSONObject(it) }.getOrNull() }
        ?.let { kept -> kept.keys().asSequence().associateWith { kept.optLong(it) } }
        ?.filterValues { now - it < ENDED_FOR_MS }
        .orEmpty()

internal fun SharedPreferences.endTrip(tripId: String, now: Long) {
    val kept = endedTrips(now) + (tripId to now)
    edit(commit = true) { putString(Store.KEY_ENDED, JSONObject(kept).toString()) }
}

internal fun SharedPreferences.forgetSession(then: SharedPreferences.Editor.() -> Unit = {}) {
    val texts = Store.OUTLASTS_SESSION + all.keys.filter { it.startsWith(Store.KEY_TOKEN_AT) || it.startsWith(Store.KEY_LOGOUT) }
    val keep = texts.associateWith { getString(it, null) }
    val menu = getBoolean(Servers.KEY_MENU, false)
    val crashReports = getBoolean(CrashReports.KEY_ENABLED, true)
    val opened = getBoolean(FirstLaunch.KEY, false)
    edit(commit = true) {
        clear()
        for ((k, v) in keep) if (v != null) putString(k, v)
        if (menu) putBoolean(Servers.KEY_MENU, true)
        if (!crashReports) putBoolean(CrashReports.KEY_ENABLED, false)
        if (opened) putBoolean(FirstLaunch.KEY, true)
        putBoolean(Store.KEY_NEARBY_MOVED, true)
        then()
    }
}

internal fun SharedPreferences.sessionFor(server: String, site: String): Boolean {
    fun slot(of: String) = if (of == site) Store.KEY_TOKEN_SITE else Store.KEY_TOKEN_AT + of
    val known = getString(Store.KEY_TOKEN_OF, null)
    val from = known ?: getString(Servers.KEY_SERVER, null)?.takeIf(Servers::isLocal) ?: site
    if (from == server) {
        if (known == null) edit(commit = true) { putString(Store.KEY_TOKEN_OF, server) }
        return false
    }
    val mine = getString(Store.KEY_TOKEN, null)
    val theirs = getString(slot(server), null)
    forgetSession {
        if (mine != null) putString(slot(from), mine)
        remove(slot(server))
        if (theirs != null) putString(Store.KEY_TOKEN, theirs)
        putString(Store.KEY_TOKEN_OF, server)
    }
    return true
}

class Store(context: Context) {
    private val app = context.applicationContext
    private val prefs = terminusPrefs(context)
    private val ticketFile
        get() = TicketFile.of(app)

    val token: String?
        get() =
            synchronized(Store) {
                if (!loaded) {
                    cached =
                        prefs.getString(KEY_TOKEN, null)?.let { stored ->
                            try {
                                decrypt(stored)
                            } catch (e: Exception) {
                                if (!lost(e)) return@synchronized null
                                prefs.edit(commit = true) {
                                    remove(KEY_TOKEN)
                                    putString(KEY_SIGNED_OUT, SIGNED_OUT_KEY_LOST)
                                }
                                null
                            }
                        }
                    loaded = true
                    if (cached != null) publishAccount() else publishSignedOut(prefs.getString(KEY_SIGNED_OUT, null))
                }
                cached
            }

    val session: StateFlow<SessionState>
        get() {
            token
            return sessions
        }

    private fun publishAccount(generation: Int = sessions.value.generation + 1) {
        sessions.value = if (needsSetup) SessionState.SettingUp(generation) else SessionState.Paired(generation)
    }

    private fun publishSignedOut(reason: String? = null) {
        val now = sessions.value
        if (now is SessionState.SignedOut && (reason == null || reason == now.reason)) return
        sessions.value = SessionState.SignedOut(now.generation + 1, reason)
    }

    val paired: Boolean
        get() = token != null

    val tokenRoom = TokenRoom(freeBytes = { app.dataDir.usableSpace }, makeKey = { key() })

    val unfinishedSetup: Boolean
        get() = paired && needsSetup

    val setupPaused: Boolean
        get() = unfinishedSetup && prefs.getBoolean(KEY_PAUSED, false)

    val setupAnswers: Boolean
        get() = unfinishedSetup && prefs.getBoolean(KEY_ANSWERS, true)

    fun rememberSetup(paused: Boolean, answers: Boolean) =
        synchronized(Store) {
            if (unfinishedSetup)
                prefs.edit {
                    putBoolean(KEY_PAUSED, paused)
                    putBoolean(KEY_ANSWERS, answers || setupAnswers)
                }
        }

    val setupStep: Int
        get() = if (unfinishedSetup) prefs.getInt(KEY_STEP, 0) else 0

    fun rememberStep(step: Int) =
        synchronized(Store) {
            if (unfinishedSetup) prefs.edit { putInt(KEY_STEP, step) }
        }

    fun startWith(made: String, setup: () -> Pair<Boolean, Boolean> = { false to false }): Boolean =
        synchronized(Store) {
            if (token != null) return@synchronized false
            val (paused, answers) = setup()
            install(made, unfinished = true, paused = paused, answers = answers)
            true
        }

    private fun sealLogout(token: String, server: String, replaced: Boolean) =
        encrypt(JSONObject().put("token", token).put("server", server).put("replaced", replaced).toString())

    internal fun stageLogout(token: String, server: String): String =
        synchronized(Store) {
            val id = KEY_LOGOUT + java.util.UUID.randomUUID()
            if (!prefs.edit().putString(id, sealLogout(token, server, replaced = false)).commit()) {
                prefs.edit { remove(id) }
                throw TokenNotKept(full = true)
            }
            id
        }

    internal fun pendingLogouts() = prefs.all.keys.filter { it.startsWith(KEY_LOGOUT) }

    internal fun logout(id: String): Logout? =
        synchronized(Store) {
            val sealed = prefs.getString(id, null) ?: return@synchronized null
            val entry = JSONObject(decrypt(sealed))
            Logout(entry.getString("token"), entry.getString("server"), entry.getBoolean("replaced"))
        }

    internal fun finishedLogout(id: String) = synchronized(Store) { prefs.edit(commit = true) { remove(id) } }

    internal fun pairWith(paired: String, replacing: String? = token, pending: String? = null): Boolean =
        synchronized(Store) {
            if (token != replacing) return@synchronized false
            install(paired, unfinished = false, pending = pending)
            true
        }

    fun restoreWith(restored: Restored): Boolean =
        synchronized(Store) {
            if (token != null) return@synchronized false
            install(restored.token, unfinished = false, unknown = true)
            prefs.edit { remove(KEY_SIGNED_OUT) }
            keepTicket(restored.ticket, givenTo = restored.token)
            true
        }

    val ticketToTrade: String?
        get() = synchronized(Store) { if (token == null) ticketFile.read(Servers.base) else null }

    val keepsTicket: Boolean
        get() =
            synchronized(Store) {
                val mine = token?.let(Push::tag) ?: return@synchronized false
                prefs.getString(KEY_TICKET_OF, null) == mine && ticketFile.read(Servers.base) != null
            }

    internal fun needsTicket(forToken: String, consumed: Boolean): Boolean =
        synchronized(Store) {
            if (token != forToken) return@synchronized false
            if (consumed) forgetTicket()
            !keepsTicket
        }

    fun keepTicket(ticket: String, givenTo: String) =
        synchronized(Store) {
            if (token == givenTo && ticketFile.keep(Servers.base, ticket)) prefs.edit { putString(KEY_TICKET_OF, Push.tag(givenTo)) }
        }

    fun forgetRefusedTicket(ticket: String) =
        synchronized(Store) {
            if (ticketToTrade == ticket) forgetTicket()
        }

    fun forgetTicket() =
        synchronized(Store) {
            ticketFile.forget()
            prefs.edit { remove(KEY_TICKET_OF) }
        }

    private fun install(
        value: String,
        unfinished: Boolean,
        unknown: Boolean = false,
        paused: Boolean = false,
        answers: Boolean = false,
        pending: String? = null,
    ) {
        val undo = prefs.edit().putString(KEY_TOKEN, prefs.getString(KEY_TOKEN, null))
        for (key in listOf(KEY_NEEDS_SETUP, KEY_SETUP_UNKNOWN, KEY_PAUSED, KEY_ANSWERS)) {
            if (prefs.contains(key)) undo.putBoolean(key, prefs.getBoolean(key, false)) else undo.remove(key)
        }
        if (prefs.contains(KEY_STEP)) undo.putInt(KEY_STEP, prefs.getInt(KEY_STEP, 0)) else undo.remove(KEY_STEP)
        val leaving = pending?.let {
            undo.putString(it, prefs.getString(it, null))
            sealLogout(requireNotNull(token), Servers.base, replaced = true)
        }
        val edit =
            prefs.edit().putString(KEY_TOKEN, encrypt(value)).apply {
                if (pending != null) putString(pending, leaving)
                (ANSWER_KEYS + KEY_PUSH + KEY_STEP).forEach { remove(it) }
                putBoolean(KEY_NEARBY_MOVED, true)
                putBoolean(KEY_NEEDS_SETUP, unfinished)
                putBoolean(KEY_SETUP_UNKNOWN, unknown)
                putBoolean(KEY_PAUSED, paused)
                putBoolean(KEY_ANSWERS, answers)
            }
        if (!edit.commit()) {
            undo.commit()
            throw TokenNotKept(full = true)
        }
        forgetTicket()
        dayAt = null
        cached = value
        loaded = true
        runCatching { Shortcuts.update(app, emptyList()) }
        publishAccount()
    }

    fun saveAnswer(json: JSONObject, fetchedAtMs: Long, sentWith: String, askedAtMs: Long = fetchedAtMs): NextAnswer? {
        val answer = NextAnswer.parse(json)
        synchronized(Store) {
            if (token != sentWith) return null
            val kept = prefs.getLong(KEY_ASKED, 0)
            if (askedAtMs < kept && kept <= System.currentTimeMillis())
                lastAnswer()?.let {
                    return it.first
                }
            prefs.edit {
                putString(KEY_ANSWER, json.toString())
                    .putLong(KEY_FETCHED, fetchedAtMs)
                    .putLong(KEY_ASKED, askedAtMs)
                    .putInt(KEY_REFRESH_FAILS, 0)
                    .remove(KEY_ERROR)
                    .remove(KEY_FAILED)
            }
            prefs.hear(answer, askedAtMs, landedAtMs = fetchedAtMs)
            changes.value++
            runCatching { Shortcuts.update(app, answer.places) }
        }
        return answer
    }

    fun numberNextDay(): Int = synchronized(Store) { prefs.numberNextDay() }

    fun saveDay(
        json: JSONObject,
        number: Int,
        fetchedAtMs: Long,
        sentWith: String,
        lang: String,
        place: Fix?,
        askedAtMs: Long = fetchedAtMs,
    ): KeptDay? =
        synchronized(Store) {
            if (token != sentWith) return@synchronized null
            prefs.keepDay(json, number, fetchedAtMs, lang, askedAtMs).also { if (it.number == number) dayAt = place?.takeIf(Fix::usable) }
        }

    val dayFetchedAt: Long
        get() = synchronized(Store) { prefs.dayFetchedAt(System.currentTimeMillis()) }

    val dayLang: String?
        get() = prefs.getString(KEY_DAY_LANG, null)

    fun press(date: String?, key: String, off: Boolean, sentWith: String, countsAtOnce: Boolean = false): Int? =
        synchronized(Store) { if (token == sentWith) prefs.press(date, key, off, countsAtOnce) else null }

    fun taken(place: Int, sentWith: String) = synchronized(Store) { if (token == sentWith) prefs.taken(place) }

    fun failed(place: Int, sentWith: String) = synchronized(Store) { if (token == sentWith) prefs.failed(place) }

    fun isNewest(place: Int, sentWith: String) = synchronized(Store) { token == sentWith && prefs.isNewest(place) }

    fun keptList(sentWith: String): KeptDay? = synchronized(Store) { if (token == sentWith) prefs.keptList() else null }

    fun lastDay(): Pair<DayPlan, Long>? = prefs.keptDay()?.let { it to dayFetchedAt }

    fun saveNearby(board: JSONObject?, fetchedAtMs: Long, error: String?, sentWith: String): Boolean =
        synchronized(Store) {
            if (token != sentWith) return@synchronized false
            prefs.edit {
                if (board != null) putString(KEY_NEARBY, board.toString()).putLong(KEY_NEARBY_AT, fetchedAtMs)
                putString(KEY_NEARBY_ERROR, error)
            }
            true
        }

    val hasMovedNearby: Boolean
        get() = prefs.getBoolean(KEY_NEARBY_MOVED, false)

    fun moveNearby(board: String?, fetchedAtMs: Long, error: String?, sentWith: String) =
        synchronized(Store) {
            if (token != sentWith || hasMovedNearby) return@synchronized
            prefs.edit {
                putBoolean(KEY_NEARBY_MOVED, true)
                if (board != null && fetchedAtMs > nearbyFetchedAt) {
                    putString(KEY_NEARBY, board).putLong(KEY_NEARBY_AT, fetchedAtMs)
                    putString(KEY_NEARBY_ERROR, nearbyError?.takeIf { it != UPDATING } ?: error)
                }
            }
        }

    val nearbyJson: String?
        get() = prefs.getString(KEY_NEARBY, null)

    val nearbyFetchedAt: Long
        get() = prefs.getLong(KEY_NEARBY_AT, 0)

    val nearbyError: String?
        get() = prefs.getString(KEY_NEARBY_ERROR, null)

    fun lastAnswer(): Pair<NextAnswer, Long>? {
        val raw = prefs.getString(KEY_ANSWER, null) ?: return null
        val answer = runCatching { NextAnswer.parse(JSONObject(raw)) }.getOrNull() ?: return null
        return answer.copy(refreshFailed = prefs.getBoolean(KEY_FAILED, false)) to prefs.getLong(KEY_FETCHED, 0)
    }

    fun failedAnswer(): NextAnswer? = synchronized(Store) { lastAnswer()?.first?.takeIf { it.refreshFailed } }

    enum class Failure {
        First,
        Again,
        Stale,
    }

    fun refreshFailed(askedAtMs: Long, sentWith: String, error: String? = null): Failure =
        synchronized(Store) {
            val kept = prefs.getLong(KEY_ASKED, 0)
            val answered = askedAtMs < kept && kept <= System.currentTimeMillis()
            if (token != sentWith || answered) return Failure.Stale
            val again = prefs.getBoolean(KEY_FAILED, false)
            prefs.edit {
                putBoolean(KEY_FAILED, true)
                if (error != null) putString(KEY_ERROR, error)
            }
            if (again) return Failure.Again
            changes.value++
            Failure.First
        }

    fun <T> whileFailed(run: () -> T): T? = synchronized(Store) { if (prefs.getBoolean(KEY_FAILED, false)) run() else null }

    fun answerKept(): Pair<String, Long>? =
        synchronized(Store) { prefs.getString(KEY_ANSWER, null)?.let { it to prefs.getLong(KEY_FETCHED, 0) } }

    var lastError: String?
        get() = prefs.getString(KEY_ERROR, null)?.takeIf { it != UPDATING }
        set(value) = prefs.edit { putString(KEY_ERROR, value) }

    var tapAskedAt: Long?
        get() = prefs.getLong(KEY_TAP_ASKED, 0).takeIf { it > 0 }
        set(value) = prefs.edit { putLong(KEY_TAP_ASKED, value ?: 0) }

    var tapLimits: Set<Long>
        get() = prefs.getStringSet(KEY_TAP_LIMITS, null).orEmpty().mapNotNull(String::toLongOrNull).toSet()
        set(value) = prefs.edit { putStringSet(KEY_TAP_LIMITS, value.map(Long::toString).toSet()) }

    fun endTap(askedAt: Long) = synchronized(Store) { if (tapAskedAt == askedAt) tapAskedAt = null }

    var lastUpdateCheck: Long
        get() = prefs.getLong(KEY_UPDATE_CHECK, 0)
        set(value) = prefs.edit { putLong(KEY_UPDATE_CHECK, value) }

    var latestVersion: String?
        get() = prefs.getString(KEY_LATEST, null)
        set(value) = prefs.edit { putString(KEY_LATEST, value) }

    var leaveAlerts: Boolean
        get() = prefs.getBoolean(KEY_LEAVE_ALERTS, false)
        set(value) = prefs.edit { putBoolean(KEY_LEAVE_ALERTS, value) }

    var liveUpdates: Boolean
        get() = prefs.getBoolean(KEY_LIVE, false)
        set(value) = prefs.edit { putBoolean(KEY_LIVE, value) }

    fun endTrip(tripId: String, now: Long = ServerClock.now()) = synchronized(Store) { prefs.endTrip(tripId, now) }

    fun hasEnded(answer: NextAnswer?, now: Long = ServerClock.now()): Boolean =
        answer?.card?.tripId?.let { it in prefs.endedTrips(now) } == true

    fun forgetEnded() = synchronized(Store) { prefs.edit { remove(KEY_ENDED) } }

    var needsSetup: Boolean
        get() = prefs.getBoolean(KEY_NEEDS_SETUP, false)
        set(value) =
            synchronized(Store) {
                prefs.edit { putBoolean(KEY_NEEDS_SETUP, value) }
                if (paired) publishAccount(sessions.value.generation)
            }

    fun finishSetup(saving: Job?) =
        synchronized(Store) {
            val setup = sessions.value as? SessionState.SettingUp ?: return@synchronized
            prefs.edit { putBoolean(KEY_NEEDS_SETUP, false) }
            sessions.value = SessionState.Paired(setup.generation, setup.edits.filter { it.isActive } + listOfNotNull(saving))
        }

    var setupUnknown: Boolean
        get() = prefs.getBoolean(KEY_SETUP_UNKNOWN, false)
        set(value) = prefs.edit { putBoolean(KEY_SETUP_UNKNOWN, value) }

    fun takeSignedOut(): String? =
        synchronized(Store) {
            token
            prefs.getString(KEY_SIGNED_OUT, null)?.also { prefs.edit { remove(KEY_SIGNED_OUT) } }
        }

    fun hasLeftovers(): Boolean =
        !paired &&
            !prefs.contains(KEY_TOKEN) &&
            listOf(KEY_ANSWER, KEY_DAY, KEY_NEARBY, KEY_ADDED, KEY_DEST_USE, KEY_PUSH).any(prefs::contains)

    fun forgetEmail() {
        val old = listOf("email", "anonymous").filter(prefs::contains)
        if (old.isNotEmpty()) prefs.edit { old.forEach { remove(it) } }
    }

    var leaveNotifiedFor: Long
        get() = prefs.getLong(KEY_LEAVE_NOTIFIED, 0)
        set(value) = prefs.edit { putLong(KEY_LEAVE_NOTIFIED, value) }

    var leaveAlertedMoment: String?
        get() = prefs.getString(KEY_ALERTED, null)
        set(value) = prefs.edit { putString(KEY_ALERTED, value) }

    var pushToken: String?
        get() = prefs.getString(KEY_PUSH, null)
        set(value) = prefs.edit { putString(KEY_PUSH, value) }

    var pushFor: String?
        get() = prefs.getString(KEY_PUSH_FOR, null)
        set(value) = prefs.edit { putString(KEY_PUSH_FOR, value) }

    var pushSentAt: Long
        get() = prefs.getLong(KEY_PUSH_AT, 0)
        set(value) = prefs.edit { putLong(KEY_PUSH_AT, value) }

    var pushHeardAt: Long
        get() = prefs.getLong(KEY_PUSH_HEARD, 0)
        set(value) = prefs.edit { putLong(KEY_PUSH_HEARD, value) }

    var refreshAlarmAt: Long
        get() = prefs.getLong(KEY_REFRESH_ALARM, 0)
        set(value) = prefs.edit { putLong(KEY_REFRESH_ALARM, value) }

    var liveWakeOwed: Boolean
        get() = prefs.getBoolean(KEY_LIVE_WAKE_OWED, false)
        set(value) = prefs.edit { putBoolean(KEY_LIVE_WAKE_OWED, value) }

    var refreshFailures: Int
        get() = prefs.getInt(KEY_REFRESH_FAILS, 0)
        set(value) = prefs.edit { putInt(KEY_REFRESH_FAILS, value) }

    fun destinationUses(): Map<String, Destinations.Use> = Destinations.parse(prefs.getString(KEY_DEST_USE, null))

    var addedPlaces: List<Destinations.Dest>
        get() = Destinations.parseAdded(prefs.getString(KEY_ADDED, null))
        set(value) = prefs.edit { putString(KEY_ADDED, Destinations.serialiseAdded(value)) }

    fun noteDestination(dest: Destinations.Dest, now: Long = System.currentTimeMillis()) =
        synchronized(Store) {
            prefs.edit { putString(KEY_DEST_USE, Destinations.serialise(Destinations.note(destinationUses(), dest, now))) }
        }

    val intentKey: String
        get() =
            synchronized(Store) {
                prefs.getString(KEY_INTENT, null)
                    ?: java.util.UUID.randomUUID().toString().also { prefs.edit(commit = true) { putString(KEY_INTENT, it) } }
            }

    fun signOutIf(rejected: String): Boolean =
        synchronized(Store) {
            if (token != rejected) return@synchronized false
            forgetTicket()
            clear(SIGNED_OUT_REMOVED)
            true
        }

    fun clear(reason: String? = null) =
        synchronized(Store) {
            prefs.forgetSession { if (reason != null) putString(KEY_SIGNED_OUT, reason) }
            cached = null
            loaded = true
            publishSignedOut(reason)
            runCatching { Shortcuts.update(app, emptyList()) }
        }

    fun sessionFor(server: String): Boolean =
        synchronized(Store) {
            if (!prefs.sessionFor(server, BuildConfig.SITE)) return@synchronized false
            cached = null
            loaded = false
            publishSignedOut()
            token
            runCatching { Shortcuts.update(app, emptyList()) }
            true
        }

    private fun key(): SecretKey =
        synchronized(Store) {
            val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            (ks.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let {
                return@synchronized it.secretKey
            }
            val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
            gen.init(
                KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .build()
            )
            gen.generateKey()
        }

    private fun encrypt(plain: String): String {
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
        val out = c.iv + c.doFinal(plain.toByteArray())
        return Base64.encodeToString(out, Base64.NO_WRAP)
    }

    private fun lost(e: Exception) =
        e is javax.crypto.BadPaddingException ||
            e is android.security.keystore.KeyPermanentlyInvalidatedException ||
            e is java.security.UnrecoverableKeyException ||
            e is IllegalArgumentException

    private fun decrypt(stored: String): String {
        val bytes = Base64.decode(stored, Base64.NO_WRAP)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, 12))
        return String(c.doFinal(bytes, 12, bytes.size - 12))
    }

    companion object {
        @Volatile
        internal var dayAt: Fix? = null
            private set

        private val sessions = MutableStateFlow<SessionState>(SessionState.SignedOut(0))

        private val changes = MutableStateFlow(0)

        val answerChanges: StateFlow<Int> = changes

        const val EVERY_TRIP = "*"
        const val SIGNED_OUT_REMOVED = "removed"
        const val SIGNED_OUT_KEY_LOST = "key-lost"
        @Volatile private var cached: String? = null
        @Volatile private var loaded = false
        private const val KEY_UPDATE_CHECK = "update-check"
        private const val KEY_LATEST = "latest-version"
        private const val ALIAS = "terminus-token"
        internal const val KEY_TOKEN = "token"
        internal const val KEY_TOKEN_OF = "token-of"
        internal const val KEY_TOKEN_SITE = "token-site"
        internal const val KEY_LOGOUT = "logout "
        internal const val KEY_TOKEN_AT = "token-at "
        private const val KEY_INTENT = "intent-key"
        internal const val KEY_DAY = "day"
        internal const val KEY_DAY_OUT = "day-out"
        internal const val KEY_DAY_ROWS = "day-rows"
        internal const val KEY_DAY_SKIP = "day-skip"
        internal const val KEY_DAY_PRESSES = "day-presses"
        internal const val KEY_DAY_ASKS = "day-asks"
        internal const val KEY_DAY_NUMBER = "day-number"
        internal const val KEY_DAY_AT = "day-fetched"
        internal const val KEY_DAY_ASKED = "day-asked"
        internal const val KEY_DAY_WORDS = "day-words"
        internal const val KEY_DAY_LANG = "day-lang"
        private const val KEY_NEARBY = "nearby"
        private const val KEY_NEARBY_AT = "nearby-fetched"
        private const val KEY_NEARBY_ERROR = "nearby-error"
        internal const val KEY_NEARBY_MOVED = "nearby-moved"
        private const val KEY_ANSWER = "answer"
        private const val KEY_FETCHED = "fetched"
        private const val KEY_ERROR = "error"
        private const val KEY_FAILED = "refresh-failed"
        private const val KEY_TAP_ASKED = "tap-asked"
        private const val KEY_TAP_LIMITS = "tap-limits"
        private const val KEY_LEAVE_ALERTS = "leave-alerts"
        private const val KEY_LIVE = "live-updates"
        private const val KEY_DEST_USE = "destination-uses"
        private const val KEY_ADDED = "added-places"
        private const val KEY_LEAVE_NOTIFIED = "leave-notified"
        private const val KEY_PAUSED = "setup-paused"
        private const val KEY_ANSWERS = "setup-answers"
        private const val KEY_STEP = "setup-step"
        private const val KEY_NEEDS_SETUP = "needs-setup"
        private const val KEY_SETUP_UNKNOWN = "setup-unknown"
        private const val KEY_PUSH = "push-token"
        private const val KEY_PUSH_AT = "push-sent-at"
        private const val KEY_PUSH_FOR = "push-for"
        private const val KEY_PUSH_HEARD = "push-heard-at"
        private const val KEY_REFRESH_FAILS = "refresh-failures"
        internal const val KEY_ENDED = "live-ended"
        private const val KEY_LIVE_WAKE_OWED = "live-wake-owed"
        private const val KEY_REFRESH_ALARM = "refresh-alarm-at"
        private const val KEY_ASKED = "answer-asked"
        private const val KEY_ALERTED = "leave-alerted"
        private const val KEY_SIGNED_OUT = "signed-out"
        private const val KEY_TICKET_OF = "restore-ticket-of"

        internal val OUTLASTS_SESSION =
            listOf(
                Lang.KEY,
                Lang.KEY_FOLLOWED,
                Theme.KEY,
                NewToNus.KEY,
                KEY_INTENT,
                Servers.KEY_SERVER,
                KEY_TOKEN_OF,
                KEY_TOKEN_SITE,
            )

        private val ANSWER_KEYS =
            listOf(
                KEY_ANSWER,
                KEY_FETCHED,
                KEY_ASKED,
                KEY_ERROR,
                KEY_FAILED,
                KEY_TAP_ASKED,
                KEY_TAP_LIMITS,
                KEY_DAY,
                KEY_DAY_AT,
                KEY_DAY_ASKED,
                KEY_DAY_WORDS,
                KEY_DAY_OUT,
                KEY_DAY_ROWS,
                KEY_DAY_SKIP,
                KEY_DAY_NUMBER,
                KEY_DAY_LANG,
                KEY_NEARBY,
                KEY_NEARBY_AT,
                KEY_NEARBY_ERROR,
            )
    }
}
