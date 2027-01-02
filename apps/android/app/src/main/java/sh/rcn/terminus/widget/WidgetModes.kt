package sh.rcn.terminus.widget

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.os.IBinder
import android.util.SizeF
import androidx.core.net.toUri
import androidx.core.os.BundleCompat
import androidx.datastore.preferences.core.MutablePreferences
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.glance.GlanceId
import androidx.glance.action.ActionParameters
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.state.getAppWidgetState
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.glance.state.PreferencesGlanceStateDefinition
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import sh.rcn.terminus.Api
import sh.rcn.terminus.ApiError
import sh.rcn.terminus.Destinations
import sh.rcn.terminus.L
import sh.rcn.terminus.LiveService
import sh.rcn.terminus.Locator
import sh.rcn.terminus.NextAnswer
import sh.rcn.terminus.ParseError
import sh.rcn.terminus.Place
import sh.rcn.terminus.R
import sh.rcn.terminus.ServerClock
import sh.rcn.terminus.Store
import sh.rcn.terminus.Target
import sh.rcn.terminus.hour12
import sh.rcn.terminus.pendingBroadcast
import sh.rcn.terminus.setWhileIdle

sealed interface Mode {
    val id: String
    val label: String

    data object Timetable : Mode {
        override val id = "plan"
        override val label
            get() = L.s(R.string.timetable)
    }

    data object Nearby : Mode {
        override val id = "nearby"
        override val label
            get() = L.s(R.string.chip_nearby)
    }

    data class To(val dest: Destinations.Dest) : Mode {
        override val id
            get() = dest.id

        override val label
            get() = dest.label

        val target: Target
            get() =
                if (dest.id.startsWith("place:")) Target.SavedPlace(dest.id.removePrefix("place:"))
                else Target.Code(dest.id.removePrefix("stop:"), dest.label)
    }

    companion object {
        fun of(id: String?, label: String?): Mode =
            when {
                id == null || id == Timetable.id -> Timetable
                id == Nearby.id -> Nearby
                (id.startsWith("place:") || id.startsWith("stop:")) && label != null -> To(Destinations.Dest(id, label))
                else -> Timetable
            }
    }
}

object WidgetModes {
    const val MAX_BUTTONS = 8
    const val KEEP_MS = 30 * 60_000L
    private const val REFETCH_MS = 60_000L
    const val NEARBY_OLD_MS = 180_000L
    private const val FIRST_WIDE = 0x2E80

    val MODE = stringPreferencesKey("mode")
    val MODE_LABEL = stringPreferencesKey("mode-label")
    val MODE_AT = longPreferencesKey("mode-at")
    val MODE_JSON = stringPreferencesKey("mode-json")
    val MODE_FETCHED = longPreferencesKey("mode-fetched")
    val MODE_ERROR = stringPreferencesKey("mode-error")
    val MODE_FAILED = booleanPreferencesKey("mode-failed")
    val MODE_TAP = longPreferencesKey("mode-tap")
    val MODE_CHOSEN = longPreferencesKey("mode-chosen")
    val MODE_KEPT = longPreferencesKey("mode-kept")
    private val asked = AtomicLong()

    fun forget(prefs: MutablePreferences) {
        for (k in
            listOf(
                MODE,
                MODE_LABEL,
                MODE_AT,
                MODE_JSON,
                MODE_FETCHED,
                MODE_ERROR,
                MODE_FAILED,
                MODE_TAP,
                MODE_CHOSEN,
                MODE_KEPT,
                NearbySwap.FROM,
                NearbySwap.TO,
                NearbySwap.AT,
                NEARBY_PAGE,
            )) prefs.remove(k)
    }

    fun effective(chosen: Mode, chosenAt: Long?, plan: NextAnswer?, rowShown: Boolean, now: Long, toDevice: (Long) -> Long = { it }): Mode {
        if (chosen == Mode.Timetable || !rowShown || chosenAt == null) return Mode.Timetable
        if (now - chosenAt > KEEP_MS) return Mode.Timetable
        val dueAt = (plan?.card?.remindAtMs ?: plan?.leaveAtMs)?.let(toDevice)
        if (dueAt != null && dueAt in (chosenAt + 1)..now && plan?.card?.phase in LiveService.TRIP_PHASES) return Mode.Timetable
        return chosen
    }

    private fun labelWidth(label: String): Float = label.codePoints().toArray().sumOf { if (it >= FIRST_WIDE) 13.0 else 7.2 }.toFloat()

    fun fitting(labels: List<String>, widthDp: Float): Int {
        var used = 0f
        labels.forEachIndexed { i, l ->
            used += (if (i > 0) 6f else 0f) + 28f + labelWidth(l)
            if (used > widthDp) return i
        }
        return labels.size
    }

    internal fun rowWanted(shape: WidgetShape, large: Boolean): Boolean = shape.roomy && (large || shape == WidgetShape.DAY)

    internal fun rowWidth(widthDp: Float, shape: WidgetShape): Float = widthDp - 28f - if (shape == WidgetShape.DAY) 44f else 0f

    internal fun rowShown(widthDp: Float, heightDp: Float, large: Boolean): Boolean {
        val shape = WidgetShape.of(widthDp, heightDp)
        return rowWanted(shape, large) && fitting(listOf(Mode.Timetable.label, Mode.Nearby.label), rowWidth(widthDp, shape)) == 2
    }

    private fun rowShownAnySize(ctx: Context, id: GlanceId, large: Boolean): Boolean =
        anySize(ctx, id, unknown = true) { w, h -> rowShown(w, h, large) }

    internal fun bigAnySize(ctx: Context, id: GlanceId): Boolean =
        anySize(ctx, id, unknown = false) { w, h -> WidgetShape.of(w, h) == WidgetShape.DAY }

    private fun anySize(ctx: Context, id: GlanceId, unknown: Boolean, test: (Float, Float) -> Boolean): Boolean {
        val options = AppWidgetManager.getInstance(ctx).getAppWidgetOptions(GlanceAppWidgetManager(ctx).getAppWidgetId(id))
        val sizes = BundleCompat.getParcelableArrayList(options, AppWidgetManager.OPTION_APPWIDGET_SIZES, SizeF::class.java)
        if (!sizes.isNullOrEmpty()) return sizes.any { test(it.width, it.height) }
        val minW = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH)
        val maxH = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT)
        val maxW = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH)
        val minH = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT)
        if (maxW == 0 || maxH == 0) return unknown
        return test(minW.toFloat(), maxH.toFloat()) || test(maxW.toFloat(), minH.toFloat())
    }

    fun chips(
        uses: Map<String, Destinations.Use>,
        places: List<Place>,
        added: List<Destinations.Dest>,
        widthDp: Float,
        now: Long = System.currentTimeMillis(),
    ): List<Mode> {
        val ranked = Destinations.rank(places, added, uses, now).map { Mode.To(it) }
        return pick(listOf(Mode.Timetable, Mode.Nearby) + ranked, ranked.firstOrNull { it.dest.id == added.firstOrNull()?.id }, widthDp)
    }

    fun pick(all: List<Mode>, newest: Mode?, widthDp: Float): List<Mode> {
        val fits = { modes: List<Mode> -> fitting(modes.map { it.label }, widthDp) == modes.size }
        val shown = all.take(minOf(fitting(all.map { it.label }, widthDp), MAX_BUTTONS))
        if (shown.size < 2) return emptyList()
        if (newest == null || newest in shown) return shown
        var head = shown.dropLast(1).let { if (it.size < 2) shown else it }
        while (head.size > 2 && !fits(head + newest)) head = head.dropLast(1)
        return if (fits(head + newest)) head + newest else shown
    }

    suspend fun show(ctx: Context, id: GlanceId, mode: Mode, fresh: Boolean) {
        val now = System.currentTimeMillis()
        var tap = 0L
        val out = if (mode is Mode.To) Tap(ctx, now) else null
        updateAppWidgetState(ctx, id) {
            val same = Mode.of(it[MODE], it[MODE_LABEL]).id == mode.id
            tap = number(it)
            it[MODE_TAP] = tap
            it[MODE] = mode.id
            it[MODE_LABEL] = mode.label
            it[MODE_AT] = now
            if (out != null) it[MODE_ERROR] = UPDATING else it.remove(MODE_ERROR)
            if (!same) {
                it[MODE_CHOSEN] = tap
                it.remove(MODE_JSON)
                it.remove(MODE_FETCHED)
                it.remove(MODE_FAILED)
            }
        }
        when (mode) {
            Mode.Timetable ->
                try {
                    Refresher.refreshTapped(ctx)
                } finally {
                    withContext(NonCancellable) { armChosen(ctx) }
                }
            Mode.Nearby -> NearbyShared.refresh(ctx, fresh, tapped = true) { state(ctx, id)[MODE_TAP] == tap }
            is Mode.To -> {
                redrawWidgets(ctx)
                Store(ctx).noteDestination(mode.dest, now)
                try {
                    var ask: Ask? = null
                    request(ctx, mode, fresh) {
                            updateAppWidgetState(ctx, id) { ask = if (it[MODE_TAP] == tap) ask(it) else null }
                            ask != null
                        }
                        ?.let { (token, result) -> ask?.let { record(ctx, id, mode, token, it, result) } }
                } finally {
                    withContext(NonCancellable) {
                        updateAppWidgetState(ctx, id) { gaveUp(it, tap) }
                        out?.end()
                        redrawWidgets(ctx)
                        armChosen(ctx)
                    }
                }
            }
        }
    }

    internal fun gaveUp(prefs: MutablePreferences, tap: Long) {
        if (prefs[MODE_TAP] != tap || prefs[MODE_ERROR] != UPDATING) return
        val said = afterTap(prefs[MODE_JSON] != null, prefs[MODE_FAILED] == true)
        if (said != null) prefs[MODE_ERROR] = said else prefs.remove(MODE_ERROR)
    }

    private fun afterTap(isAnswered: Boolean, isFailed: Boolean): String? =
        if (isFailed || !isAnswered) L.s(R.string.couldnt_load) else null

    fun says(error: String?, askedAt: Long?, isAnswered: Boolean, isFailed: Boolean, now: Long): String? =
        if (error != UPDATING || TapsOut.isOut(askedAt, now)) error else afterTap(isAnswered, isFailed)

    private class Ask(val chosen: Long?, val tap: Long?, val number: Long)

    private fun ask(prefs: Preferences) = Ask(prefs[MODE_CHOSEN], prefs[MODE_TAP], number(prefs))

    private fun number(prefs: Preferences): Long = asked.updateAndGet { maxOf(it, prefs[MODE_TAP] ?: 0, prefs[MODE_KEPT] ?: 0) + 1 }

    private suspend fun request(
        ctx: Context,
        mode: Mode.To,
        fresh: Boolean,
        sending: suspend () -> Boolean,
    ): Pair<String, Result<JSONObject>>? {
        val store = Store(ctx)
        val token = store.token ?: return null
        val loc = if (fresh) Locator.current(ctx) else Locator.lastKnown(ctx)
        if (!sending()) return null
        val api = Api(token, fast = true, hour12 = hour12(ctx))
        val result = runCatching {
            api.nextJson(mode.target, loc?.latitude, loc?.longitude, Locator.accOf(loc)).also(NextAnswer::parse)
        }
        when (val e = result.exceptionOrNull()) {
            is CancellationException -> throw e
            is ApiError -> if (e.status == 401 && sh.rcn.terminus.Session.rejected(ctx, token)) return null
        }
        return token to result
    }

    private suspend fun record(ctx: Context, id: GlanceId, mode: Mode, sentWith: String, ask: Ask, result: Result<JSONObject>) {
        updateAppWidgetState(ctx, id) {
            if (Store(ctx).token != sentWith) return@updateAppWidgetState
            if (it[MODE_CHOSEN] != ask.chosen || ask.number <= (it[MODE_KEPT] ?: 0)) return@updateAppWidgetState
            val newestTap = it[MODE_TAP] == ask.tap
            result
                .onSuccess { json ->
                    it[MODE_KEPT] = ask.number
                    it[MODE_JSON] = json.toString()
                    it[MODE_FETCHED] = System.currentTimeMillis()
                    if (newestTap || it[MODE_ERROR] != UPDATING) it.remove(MODE_ERROR)
                    it.remove(MODE_FAILED)
                }
                .onFailure { e ->
                    if (!newestTap) return@onFailure
                    it[MODE_FAILED] = true
                    it[MODE_ERROR] =
                        when {
                            e is ApiError -> e.message ?: L.s(R.string.couldnt_load)
                            e is ParseError -> L.s(R.string.unexpected_answer)
                            else -> L.s(R.string.offline)
                        }
                }
        }
    }

    private class Chosen(val id: GlanceId, val mode: Mode, val at: Long, val fetchedAt: Long?, val json: String?) {
        val answer: NextAnswer? by lazy {
            json?.takeIf { mode is Mode.To }?.let { runCatching { NextAnswer.parse(JSONObject(it)) }.getOrNull() }
        }
    }

    suspend fun moveNearby(ctx: Context) {
        if (Store(ctx).hasMovedNearby) return
        val mgr = GlanceAppWidgetManager(ctx)
        moveNearby(ctx, mgr.getGlanceIds(NextBusWidget::class.java) + mgr.getGlanceIds(PlacesWidget::class.java))
    }

    internal suspend fun moveNearby(ctx: Context, ids: List<GlanceId>) {
        val store = Store(ctx)
        val token = store.token ?: return
        val newest = ids.map { state(ctx, it) }.filter { modeOf(it) == Mode.Nearby }.maxByOrNull { it[MODE_FETCHED] ?: 0 }
        store.moveNearby(newest?.get(MODE_JSON), newest?.get(MODE_FETCHED) ?: 0, newest?.get(MODE_ERROR)?.takeIf { it != UPDATING }, token)
    }

    private suspend fun chosen(ctx: Context, now: Long): List<Chosen> {
        moveNearby(ctx)
        val mgr = GlanceAppWidgetManager(ctx)
        val store = Store(ctx)
        val plan = store.lastAnswer()?.first
        return listOf(NextBusWidget::class.java to false, PlacesWidget::class.java to true).flatMap { (cls, large) ->
            mgr.getGlanceIds(cls).mapNotNull { id ->
                val prefs: Preferences = getAppWidgetState(ctx, PreferencesGlanceStateDefinition, id)
                val mode = Mode.of(prefs[MODE], prefs[MODE_LABEL])
                val at = prefs[MODE_AT] ?: return@mapNotNull null
                val rowShown = mode != Mode.Timetable && rowShownAnySize(ctx, id, large)
                if (effective(mode, at, plan, rowShown = rowShown, now = now, toDevice = ServerClock::toDevice) == Mode.Timetable) null
                else Chosen(id, mode, at, if (mode == Mode.Nearby) store.nearbyFetchedAt else prefs[MODE_FETCHED], prefs[MODE_JSON])
            }
        }
    }

    private fun due(all: List<Chosen>, now: Long, staleOnly: Boolean): List<Chosen> = all.filter { c ->
        now - (c.fetchedAt ?: 0L) >= REFETCH_MS && (!staleOnly || c.answer?.let { isOld(it, ServerClock.fromDevice(now)) } == true)
    }

    suspend fun anyDue(ctx: Context): Boolean {
        val now = System.currentTimeMillis()
        return due(chosen(ctx, now), now, staleOnly = false).isNotEmpty()
    }

    suspend fun applyChoice(ctx: Context, target: Target, token: String, json: JSONObject) {
        val dest =
            when (target) {
                is Target.SavedPlace -> Destinations.placeId(target.key)
                is Target.Code -> Destinations.stopId(target.code)
                Target.Plan,
                is Target.Search -> return
            }
        for (widget in chosen(ctx, System.currentTimeMillis())) {
            if (widget.mode.id == dest) applyChoice(ctx, widget.id, widget.mode, token, json)
        }
        armChosen(ctx)
    }

    internal suspend fun applyChoice(ctx: Context, id: GlanceId, mode: Mode, token: String, json: JSONObject) {
        val prefs = getAppWidgetState(ctx, PreferencesGlanceStateDefinition, id)
        if (prefs[MODE] == mode.id) record(ctx, id, mode, token, ask(prefs), Result.success(json))
    }

    suspend fun refreshChosen(ctx: Context, staleOnly: Boolean = false) {
        val now = System.currentTimeMillis()
        for ((_, same) in due(chosen(ctx, now), now, staleOnly).groupBy { it.mode.id }) {
            if (!refresh(ctx, same.map { it.id }, same.first().mode)) return
        }
    }

    private suspend fun state(ctx: Context, id: GlanceId): Preferences = getAppWidgetState(ctx, PreferencesGlanceStateDefinition, id)

    private fun modeOf(prefs: Preferences): Mode = Mode.of(prefs[MODE], prefs[MODE_LABEL])

    internal suspend fun refresh(ctx: Context, ids: List<GlanceId>, mode: Mode): Boolean {
        if (mode !is Mode.To) {
            if (mode == Mode.Nearby) NearbyShared.refresh(ctx, fresh = false, tapped = false) { ids.any { modeOf(state(ctx, it)) == mode } }
            return Store(ctx).token != null
        }
        val asks = mutableMapOf<GlanceId, Ask>()
        val answered =
            request(ctx, mode, fresh = false) {
                for (id in ids) updateAppWidgetState(ctx, id) {
                    if (Mode.of(it[MODE], it[MODE_LABEL]).id == mode.id) asks[id] = ask(it)
                }
                asks.isNotEmpty()
            }
        val (token, result) = answered ?: return asks.isEmpty() && Store(ctx).token != null
        for ((id, ask) in asks) record(ctx, id, mode, token, ask, result)
        return true
    }

    private suspend fun showsNearby(ctx: Context, chosen: List<Chosen>): Boolean =
        chosen.any { it.mode == Mode.Nearby } || NearbyShared.wanted(ctx)

    internal class Alarms(val refreshAt: Long?, val backstopAt: Long?, val busGoneAt: Long?, val startsAt: Long?)

    internal suspend fun alarms(ctx: Context, now: Long, exact: Boolean): Alarms {
        if (!Store(ctx).paired) return Alarms(null, null, null, null)
        val chosen = chosen(ctx, now)
        val isNearbyShown = showsNearby(ctx, chosen)
        val shared = if (isNearbyShown) NearbyShared.redrawAt(ctx, now) else null
        val startsAt = if (isNearbyShown) NearbyShared.startsTurnAt(ctx, now) else null
        val at = (chosen.map { redrawAt(it.at, it.answer, now) } + shared).filterNotNull().minOrNull()
        val busGoneAt =
            chosen
                .mapNotNull { c -> c.answer?.let { Refresher.oldBusGoneAt(it, ServerClock.fromDevice(now)) } }
                .minOrNull()
                ?.let(ServerClock::toDevice)
        fun set(at: Long?) = at?.let { stepTo(it + 1_000, now, exact) }
        return Alarms(set(at), backstopAt(at, exact), set(busGoneAt), set(startsAt))
    }

    internal interface Setter {
        val isExact: Boolean

        fun refreshAt(at: Long?)

        fun backstopAt(at: Long?)

        fun busGoneAt(at: Long?)

        fun startsAt(at: Long?)
    }

    private class SystemSetter(private val ctx: Context, private val am: AlarmManager) : Setter {
        override val isExact
            get() = am.canScheduleExactAlarms()

        override fun refreshAt(at: Long?) = set(at, alarmIntent(ctx))

        override fun backstopAt(at: Long?) {
            val intent = backstopIntent(ctx)
            if (at == null) am.cancel(intent) else am.setAndAllowWhileIdle(AlarmManager.RTC, at, intent)
        }

        override fun busGoneAt(at: Long?) = set(at, Refresher.busGoneIntent(ctx))

        override fun startsAt(at: Long?) = set(at, Refresher.startsIntent(ctx))

        private fun set(at: Long?, intent: PendingIntent) {
            if (at == null) am.cancel(intent) else am.setWhileIdle(at, intent, wake = false)
        }
    }

    internal var setter: (Context) -> Setter? = { ctx -> ctx.getSystemService(AlarmManager::class.java)?.let { SystemSetter(ctx, it) } }

    suspend fun armChosen(ctx: Context) {
        val set = setter(ctx) ?: return
        val alarms = alarms(ctx, System.currentTimeMillis(), set.isExact)
        set.refreshAt(alarms.refreshAt)
        set.backstopAt(alarms.backstopAt)
        set.busGoneAt(alarms.busGoneAt)
        set.startsAt(alarms.startsAt)
    }

    suspend fun armRedraws(ctx: Context) {
        val set = setter(ctx) ?: return
        val alarms = alarms(ctx, System.currentTimeMillis(), set.isExact)
        set.busGoneAt(alarms.busGoneAt)
        set.startsAt(alarms.startsAt)
    }

    internal fun backstopAt(at: Long?, exact: Boolean): Long? = at?.takeIf { exact }?.plus(BACKSTOP_MS)

    private const val BACKSTOP_MS = 120_000L

    const val LAST_STEP_MS = 25_000L

    internal fun stepTo(at: Long, now: Long, exact: Boolean): Long = if (exact || at - now <= LAST_STEP_MS) at else now + (at - now) / 3

    internal fun redrawAt(chosenAt: Long, answer: NextAnswer?, now: Long): Long? =
        listOfNotNull(
                chosenAt + KEEP_MS,
                answer?.let { Refresher.redrawAt(it, ServerClock.fromDevice(now)) }?.let(ServerClock::toDevice),
            )
            .filter { it > now }
            .minOrNull()

    internal fun alarmIntent(ctx: Context, requestCode: Int = 2): PendingIntent =
        ctx.pendingBroadcast(requestCode, Intent(ctx, RefreshReceiver::class.java).setAction(Refresher.ACTION_REDRAW_CHOSEN))

    internal fun backstopIntent(ctx: Context): PendingIntent = alarmIntent(ctx, requestCode = 10)
}

class ModeAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val mode = Mode.of(parameters[MODE_ID], parameters[MODE_LABEL_PARAM])
        WidgetModes.show(context, glanceId, mode, fresh = false)
    }

    companion object {
        val MODE_ID = ActionParameters.Key<String>("mode")
        val MODE_LABEL_PARAM = ActionParameters.Key<String>("label")
    }
}

class WidgetModeService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val widgetId = intent?.getIntExtra(EXTRA_WIDGET, -1) ?: -1
        val shared = intent?.getBooleanExtra(EXTRA_SHARED, false) ?: false
        val mode = Mode.of(intent?.getStringExtra(EXTRA_MODE), intent?.getStringExtra(EXTRA_LABEL))
        val location = Locator.hasForeground(this)
        val started = runCatching {
            val type =
                if (location) ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
                else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) ServiceInfo.FOREGROUND_SERVICE_TYPE_SHORT_SERVICE
                else 0
            if (type == 0) startForeground(NOTIFICATION_ID, notification()) else startForeground(NOTIFICATION_ID, notification(), type)
        }
            .isSuccess
        scope.launch {
            try {
                if (shared) {
                    NearbyShared.refresh(this@WidgetModeService, fresh = started && location, tapped = true)
                } else {
                    val id = runCatching { GlanceAppWidgetManager(this@WidgetModeService).getGlanceIdBy(widgetId) }.getOrNull()
                    if (id != null) WidgetModes.show(this@WidgetModeService, id, mode, fresh = started && location)
                }
            } finally {
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf(startId)
            }
        }
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        stopSelf(startId)
    }

    @Deprecated("Android 15 calls onTimeout(startId, fgsType)")
    override fun onTimeout(startId: Int) {
        stopSelf(startId)
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    private fun notification(): Notification {
        val nm = getSystemService(NotificationManager::class.java)
        nm?.createNotificationChannel(
            NotificationChannel(CHANNEL, L.s(R.string.channel_widget), NotificationManager.IMPORTANCE_MIN).apply {
                description = L.s(R.string.channel_widget_desc)
                setShowBadge(false)
            }
        )
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(Icon.createWithResource(this, R.drawable.ic_bus))
            .setContentTitle(L.s(R.string.checking_buses))
            .setOngoing(true)
            .build()
    }

    companion object {
        private const val CHANNEL = "widget"
        private const val NOTIFICATION_ID = 5
        const val EXTRA_WIDGET = "widget"
        const val EXTRA_MODE = "mode"
        const val EXTRA_LABEL = "label"
        const val EXTRA_SHARED = "shared"

        fun intent(ctx: Context, appWidgetId: Int, mode: Mode): Intent =
            Intent(ctx, WidgetModeService::class.java).apply {
                data = "terminus-widget://$appWidgetId/${Uri.encode(mode.id)}".toUri()
                putExtra(EXTRA_WIDGET, appWidgetId)
                putExtra(EXTRA_MODE, mode.id)
                putExtra(EXTRA_LABEL, mode.label)
            }

        fun nearbyIntent(ctx: Context, appWidgetId: Int): Intent =
            Intent(ctx, WidgetModeService::class.java).apply {
                data = "terminus-widget://$appWidgetId/nearby-shared".toUri()
                putExtra(EXTRA_SHARED, true)
            }
    }
}
