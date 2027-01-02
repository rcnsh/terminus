package sh.rcn.terminus.widget

import android.content.Context
import android.text.format.DateFormat
import androidx.compose.runtime.Composable
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.LocalContext
import androidx.glance.LocalSize
import androidx.glance.action.Action
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.action.actionStartService
import androidx.glance.appwidget.appWidgetBackground
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.glance.background
import androidx.glance.currentState
import androidx.glance.layout.Box
import androidx.glance.layout.fillMaxSize
import androidx.glance.semantics.contentDescription
import androidx.glance.semantics.semantics
import androidx.glance.state.PreferencesGlanceStateDefinition
import java.text.SimpleDateFormat
import java.util.Date
import java.util.TimeZone
import org.json.JSONObject
import sh.rcn.terminus.DayPlan
import sh.rcn.terminus.KeptCard
import sh.rcn.terminus.L
import sh.rcn.terminus.Locator
import sh.rcn.terminus.NearbyReply
import sh.rcn.terminus.NextAnswer
import sh.rcn.terminus.OfflineDay
import sh.rcn.terminus.R
import sh.rcn.terminus.ServerClock
import sh.rcn.terminus.Spoken
import sh.rcn.terminus.Store
import sh.rcn.terminus.Target
import sh.rcn.terminus.hour12
import sh.rcn.terminus.ui.MainActivity

abstract class BaseWidget(private val large: Boolean) : GlanceAppWidget() {

    override val sizeMode = SizeMode.Exact

    override val stateDefinition = PreferencesGlanceStateDefinition

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        WidgetModes.moveNearby(context)
        val store = Store(context)
        val appWidgetId = GlanceAppWidgetManager(context).getAppWidgetId(id)
        provideContent(drawing(store, appWidgetId))
    }

    internal fun drawing(store: Store, appWidgetId: Int): @Composable () -> Unit {
        val snaps = Latest<Long, Snap>()
        val modes = Latest<ModeState, ModeState>()
        return {
            val version = currentState(VERSION) ?: 0L
            val snap = snaps.get(version) { Snap(store) }
            val state =
                ModeState(
                    Mode.of(currentState(WidgetModes.MODE), currentState(WidgetModes.MODE_LABEL)),
                    currentState(WidgetModes.MODE_AT),
                    currentState(WidgetModes.MODE_JSON),
                    currentState(WidgetModes.MODE_ERROR),
                    currentState(NearbySwap.FROM)?.let { from ->
                        NearbySwap.Swap(from, currentState(NearbySwap.TO) ?: "", currentState(NearbySwap.AT) ?: 0L)
                    },
                    currentState(NEARBY_PAGE) ?: 0,
                    currentState(WidgetModes.MODE_FAILED) ?: false,
                )
            val chosen = modes.get(state) { state }
            Content(snap, chosen, appWidgetId)
        }
    }

    private class Snap(store: Store) {
        val paired = store.paired
        val last = store.lastAnswer()
        val error = Refresher.says(store)
        val live = store.liveUpdates && !store.hasEnded(last?.first)
        val added = store.addedPlaces
        private val keptDay by lazy { store.lastDay() }
        val day
            get() = keptDay?.first

        val dayAt
            get() = keptDay?.second?.let(KeptCard::listAt)

        val nearbyError = NearbyShared.says(store)
        val nearbyAt = store.nearbyFetchedAt.takeIf { it > 0L }
        val nearby by lazy { NearbyReply.kept(store.nearbyJson) }
        val uses by lazy { store.destinationUses() }
    }

    private data class ModeState(
        val mode: Mode,
        val at: Long?,
        val json: String?,
        val error: String?,
        val swap: NearbySwap.Swap? = null,
        val page: Int = 0,
        val failed: Boolean = false,
    ) {
        val answer: NextAnswer? by lazy {
            json
                ?.takeIf { mode is Mode.To }
                ?.let { runCatching { NextAnswer.parse(JSONObject(it)) }.getOrNull() }
                ?.copy(refreshFailed = failed)
        }

        fun says(now: Long): String? = WidgetModes.says(error, at, json != null, failed, now)
    }

    @Composable
    private fun Content(snap: Snap, chosen: ModeState, appWidgetId: Int) {
        val ctx = LocalContext.current
        val paired = snap.paired
        val plan = snap.last?.first
        val size = LocalSize.current
        val w = size.width.value
        val h = size.height.value
        val shape = WidgetShape.of(w, h)
        val look = WidgetLook.now(ctx)
        val localClock = LocalClock.current
        val clock = { ms: Long -> localClock(ctx, ms) }

        val now0 = System.currentTimeMillis()
        val chipsWanted = paired && WidgetModes.rowWanted(shape, large)
        val chipsWidth = WidgetModes.rowWidth(w, shape)
        val chips = if (chipsWanted) WidgetModes.chips(snap.uses, plan?.places.orEmpty(), snap.added, chipsWidth, now0) else emptyList()
        val mode = WidgetModes.effective(chosen.mode, chosen.at, plan, chips.isNotEmpty(), now0, ServerClock::toDevice)
        val onTimetable = mode == Mode.Timetable
        val kept =
            when (mode) {
                Mode.Timetable -> plan
                is Mode.To -> chosen.answer
                Mode.Nearby -> null
            }
        val error =
            when (mode) {
                Mode.Timetable -> snap.error
                Mode.Nearby -> snap.nearbyError
                is Mode.To -> chosen.says(now0)
            }
        val board = { page: Int -> NearbyView.of(paired, snap.nearby, chosen.swap, snap.nearbyAt, snap.nearbyError, page, now0) }
        val frame = frame(paired, mode, kept, error, snap.live, ServerClock.now()) { snap.day }
        val answer = frame.answer
        val refresh = if (onTimetable) actionRunCallback<RefreshAction>() else chipAction(ctx, mode, appWidgetId)
        val tap =
            actionStartActivity(
                when (val t = frame.tap) {
                    Tap.Plan -> MainActivity.intentFor(ctx)
                    Tap.Nearby -> MainActivity.intentFor(ctx, nearby = true)
                    is Tap.Place -> MainActivity.intentFor(ctx, place = t.key)
                    is Tap.Stop -> MainActivity.intentFor(ctx, to = t.code, label = t.label)
                }
            )
        val face = Face.of(paired, mode, answer, frame.error, frame.offline, ServerClock.now(), clock)
        val scene =
            Scene(
                look = look,
                face = face,
                answer = answer,
                refresh = refresh.takeIf { frame.refreshButton },
                chips = chips,
                showing = mode,
                chipAction = { chipAction(ctx, it, appWidgetId) },
                day = { snap.day },
                dayOld = { KeptCard.widgetTodayOld(snap.dayAt, it, next = plan.takeIf { onTimetable }) },
                nearby = { if (snap.nearbyAt?.let { now0 - it in 0..WidgetModes.KEEP_MS } == true) board(0) else null },
            )

        val spoken =
            when {
                mode == Mode.Nearby -> nearbySpoken(ctx, board(chosen.page), now0)
                frame.offline != null ->
                    OfflineDay.lines(frame.offline, clock).let { Spoken.sentences(L.s(R.string.offline), it.head, it.big, it.how) }
                else -> spokenTrip(face, paired, answer, frame.error, ServerClock.now(), clock)
            }
        Box(
            modifier =
                GlanceModifier.fillMaxSize()
                    .appWidgetBackground()
                    .background(look.pageColor)
                    .cornerRadius(android.R.dimen.system_app_widget_background_radius)
                    .semantics { contentDescription = spoken }
                    .clickable(tap)
        ) {
            when {
                mode == Mode.Nearby -> {
                    val controls = NearbyControls(scene.refresh, { PageAction.of(it) }, chips, mode, scene.chipAction)
                    NearbyLayout(look, w, h, board(chosen.page), controls)
                }
                shape == WidgetShape.BAR -> BarLayout(scene, w, h)
                shape == WidgetShape.SQUARE -> SquareLayout(scene, w, h)
                shape == WidgetShape.DAY -> DayLayout(scene, w, h)
                else -> TripLayout(scene, w, h)
            }
        }
    }

    sealed interface Tap {
        data object Plan : Tap

        data object Nearby : Tap

        data class Place(val key: String) : Tap

        data class Stop(val code: String, val label: String) : Tap
    }

    data class Frame(val answer: NextAnswer?, val error: String?, val offline: OfflineDay.Pick?, val refreshButton: Boolean, val tap: Tap)

    companion object {
        fun frame(paired: Boolean, mode: Mode, kept: NextAnswer?, error: String?, live: Boolean, now: Long, day: () -> DayPlan?): Frame {
            val answer = KeptCard.toShow(kept, now)
            val onTimetable = mode == Mode.Timetable
            val offline =
                if (onTimetable && paired && KeptCard.notRefreshed(kept, error) && (answer == null || KeptCard.old(answer, now)))
                    OfflineDay.next(day(), now)
                else null
            val asksForRefresh = error == null && kept != null && KeptCard.old(kept, now)
            val refreshButton = paired && (!live || !onTimetable || asksForRefresh)
            val tap =
                when (mode) {
                    Mode.Timetable -> Tap.Plan
                    Mode.Nearby -> Tap.Nearby
                    is Mode.To ->
                        (mode.target as? Target.SavedPlace)?.let { Tap.Place(it.key) }
                            ?: Tap.Stop(mode.dest.id.removePrefix("stop:"), mode.label)
                }
            val hidden = paired && kept != null && answer == null
            return Frame(answer, error ?: L.s(R.string.tap_to_refresh).takeIf { hidden }, offline, refreshButton, tap)
        }
    }
}

internal fun chipAction(ctx: Context, mode: Mode, appWidgetId: Int): Action =
    if (mode != Mode.Timetable && Locator.hasForeground(ctx)) {
        actionStartService(WidgetModeService.intent(ctx, appWidgetId, mode), isForegroundService = true)
    } else {
        actionRunCallback<ModeAction>(actionParametersOf(ModeAction.MODE_ID to mode.id, ModeAction.MODE_LABEL_PARAM to mode.label))
    }

internal fun spokenTrip(face: Face, paired: Boolean, answer: NextAnswer?, error: String?, now: Long, clock: (Long) -> String): String {
    if (face.isOldTrip) return face.spoken()
    val said = Spoken.summary(paired, answer, error, now, clock = clock)
    return if (face.isUpdating) Spoken.sentences(said, face.notes.first().trimEnd('…')) else said
}

internal class Latest<K, V : Any> {
    private var key: K? = null
    private var value: V? = null

    fun get(k: K, make: () -> V): V =
        value?.takeIf { key == k }
            ?: make().also {
                key = k
                value = it
            }
}

class NextBusWidget : BaseWidget(large = false)

class PlacesWidget : BaseWidget(large = true)

internal val VERSION = longPreferencesKey("version")

suspend fun forgetWidgets(ctx: Context, generation: Int) {
    val session = Store(ctx).session
    val mgr = GlanceAppWidgetManager(ctx)
    for (widget in allWidgets()) {
        for (id in mgr.getGlanceIds(widget.javaClass)) updateAppWidgetState(ctx, id) {
            if (session.value.generation == generation) WidgetModes.forget(it)
        }
    }
    redrawWidgets(ctx)
}

private fun allWidgets(): List<GlanceAppWidget> = listOf(NextBusWidget(), PlacesWidget(), NearbyWidget())

internal var updateWidget: suspend (GlanceAppWidget, Context, GlanceId) -> Unit = { widget, ctx, id -> widget.update(ctx, id) }

suspend fun redrawWidgets(ctx: Context) {
    val mgr = GlanceAppWidgetManager(ctx)
    for (widget in allWidgets()) {
        for (id in mgr.getGlanceIds(widget.javaClass)) {
            updateAppWidgetState(ctx, id) { it[VERSION] = System.currentTimeMillis() }
            updateWidget(widget, ctx, id)
        }
    }
}

class RefreshAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        Refresher.refreshTapped(context)
    }
}

const val UPDATING = "Updating…"

open class BusWidgetReceiver(widget: GlanceAppWidget) : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = widget

    override fun onEnabled(context: Context) {
        super.onEnabled(context)
        Refresher.schedule(context)
        Refresher.refreshSoon(context)
    }

    override fun onDisabled(context: Context) {
        super.onDisabled(context)
        if (Refresher.widgetCount(context) == 0) Refresher.widgetsGone(context)
    }
}

class NextBusWidgetReceiver : BusWidgetReceiver(NextBusWidget())

class PlacesWidgetReceiver : BusWidgetReceiver(PlacesWidget())

fun clock(ctx: Context, ms: Long): String {
    val locale = ctx.resources.configuration.locales[0]
    val pattern = DateFormat.getBestDateTimePattern(locale, if (hour12(ctx)) "hmm" else "HHmm")
    return SimpleDateFormat(pattern, locale)
        .apply { timeZone = TimeZone.getTimeZone("Asia/Singapore") }
        .format(Date(ms))
        .replace(Regex("([上下]午)(\\d)"), "$1 $2")
}
