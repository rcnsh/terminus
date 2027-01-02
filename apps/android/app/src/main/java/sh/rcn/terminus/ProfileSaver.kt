package sh.rcn.terminus

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

internal interface ProfileServer {
    suspend fun load(): Tagged

    suspend fun save(json: JSONObject, version: String?): Tagged
}

private fun mayWorkLater(e: Exception) = e !is ApiError || e.status == 429 || e.status >= 500

internal class ProfileSaver(
    private val timers: CoroutineScope,
    private val saves: CoroutineScope,
    private val token: () -> String?,
    private val server: (String) -> ProfileServer,
    private val events: Events,
    private val holdMs: Long = 400,
    private val keepsFailed: () -> Boolean = { false },
) {
    interface Events {
        fun sent()

        fun shown(doc: ProfileDoc)

        fun saved(save: SavedProfile, before: ProfileDoc?, more: Boolean)

        suspend fun refused(e: Exception, by: ProfileServer)
    }

    private var timer: Job? = null
    private var sending: Job? = null
    private var confirmed: ProfileDoc? = null
    private var version: String? = null
    private var owner: String? = null
    private val pending = mutableListOf<ProfileChange>()
    private var sent = emptyList<ProfileChange>()
    private var sendsAgain = false

    var keepsWhatFailed = false
        private set

    var held = false

    var revision = 0
        private set

    val saving: Boolean
        get() = timer != null || sending != null || pending.isNotEmpty()

    fun edit(current: ProfileDoc, inARun: Boolean = false, change: ProfileChange) {
        revision++
        if (!saving) confirmed = current
        val next = current.copy().also(change)
        pending += change
        askAgain()
        events.shown(next)
        if (!inARun) return flush()
        timer?.cancel()
        timer = timers.launch {
            delay(holdMs)
            timer = null
            send()
        }
    }

    fun residence(current: ProfileDoc, r: Residence): ProfileChange {
        val isSaved = current.livesIn(r) && (!saving || confirmed?.livesIn(r) == true)
        return { if (isSaved) it.homeWalkMin = r.walkMin else it.setResidence(r) }
    }

    fun owns(token: String) = owner == token

    fun takes(token: String, askedAt: Int) = !owns(token) || (!saving && revision == askedAt)

    fun accountMade(token: String) {
        owner = token
    }

    fun adopt(doc: ProfileDoc, version: String?, token: String): ProfileDoc {
        revision++
        if (!owns(token)) clear()
        owner = token
        confirmed = doc
        this.version = version
        return withPending(doc)
    }

    fun press() {
        askAgain()
        flush()
    }

    private fun askAgain() {
        if (sending != null && keepsFailed()) sendsAgain = true
    }

    fun flush() {
        timer?.cancel()
        timer = null
        send()
    }

    suspend fun settled() {
        while (true) (sending ?: timer ?: return).join()
    }

    suspend fun settled(change: ProfileChange) {
        while (change in pending) (sending ?: timer ?: return).join()
        if (change in sent) sending?.join()
    }

    fun clear() {
        timer?.cancel()
        timer = null
        sending?.cancel()
        sending = null
        pending.clear()
        keepsWhatFailed = false
        confirmed = null
        version = null
        owner = null
        held = false
    }

    private fun leave(token: String) {
        if (owns(token)) clear()
    }

    private fun withPending(doc: ProfileDoc) = doc.copy().also { d -> pending.forEach { it(d) } }

    private fun send() {
        if (sending != null || held || pending.isEmpty()) return
        val now = token() ?: return
        if (!owns(now)) return clear()
        val to = server(now)
        val base = confirmed ?: return
        val changes = pending.toList()
        pending.clear()
        sent = changes
        sendsAgain = false
        val from = version
        events.sent()
        sending = saves.launch {
            var read: Tagged? = null
            try {
                val saved = saveChanges(base, from, changes, load = to::load, save = to::save, notThere = { read = it })
                if (token() != now) return@launch leave(now)
                sending = null
                keepsWhatFailed = false
                revision++
                version = saved.version
                val before = confirmed
                confirmed = saved.doc
                events.shown(withPending(saved.doc))
                events.saved(saved, before, more = pending.isNotEmpty())
                if (timer == null) send()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (token() != now) return@launch leave(now)
                sending = null
                read?.let {
                    revision++
                    confirmed = ProfileDoc(it.json)
                    version = it.version
                }
                val again = sendsAgain && mayWorkLater(e)
                val keeps = again || (keepsFailed() && mayWorkLater(e))
                if (keeps) pending.addAll(0, changes)
                if (!again) keepsWhatFailed = keeps
                if (!again) events.refused(e, to)
                events.shown(withPending(confirmed ?: return@launch))
                if (timer == null && (again || !keeps)) send()
            }
        }
    }
}
