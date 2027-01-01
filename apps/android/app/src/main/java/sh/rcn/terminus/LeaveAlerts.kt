package sh.rcn.terminus

import android.Manifest
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.drawable.Icon
import kotlinx.coroutines.Dispatchers
import org.json.JSONObject
import sh.rcn.terminus.ui.MainActivity
import sh.rcn.terminus.widget.Refresher
import sh.rcn.terminus.widget.clock
import sh.rcn.terminus.widget.finishAsync

object LeaveAlerts {
    const val CHANNEL = "leave"
    const val NOTIFICATION_ID = 1
    private const val CHECK_AHEAD_MS = 2 * 60_000L
    private const val POST_SLACK_MS = 1_000L
    private const val RETRY_GAP_MS = 2 * 60_000L
    private const val GIVE_UP_MS = 10 * 60_000L

    const val ACTION_CHECK = "sh.rcn.terminus.LEAVE_CHECK"
    const val ACTION_NOW = "sh.rcn.terminus.LEAVE_NOW"
    const val ACTION_POST = "sh.rcn.terminus.LEAVE_POST"
    const val ACTION_RIDE = "sh.rcn.terminus.LEAVE_RIDE"
    const val ACTION_SKIP = "sh.rcn.terminus.LEAVE_SKIP"
    private const val EXTRA_TRIP = "trip"
    private const val EXTRA_DATE = "date"
    private const val EXTRA_SESSION = "session"

    internal class Skip(val trip: String, val date: String?, val session: String?) {
        fun into(intent: Intent): Intent = intent.putExtra(EXTRA_TRIP, trip).putExtra(EXTRA_DATE, date).putExtra(EXTRA_SESSION, session)

        companion object {
            fun of(intent: Intent): Skip? =
                intent.getStringExtra(EXTRA_TRIP)?.let { Skip(it, intent.getStringExtra(EXTRA_DATE), intent.getStringExtra(EXTRA_SESSION)) }
        }
    }

    fun canNotify(ctx: Context, channel: String? = null): Boolean {
        if (needsPermission(ctx) || !appOn(ctx)) return false
        return channel == null || channelOn(ctx, channel)
    }

    fun notifiable(ctx: Context): Set<String> = setOf(CHANNEL, LiveService.CHANNEL).filter { canNotify(ctx, it) }.toSet()

    fun appOn(ctx: Context): Boolean = ctx.getSystemService(NotificationManager::class.java)?.areNotificationsEnabled() != false

    fun channelOn(ctx: Context, channel: String): Boolean =
        ctx.getSystemService(NotificationManager::class.java)?.getNotificationChannel(channel)?.importance !=
            NotificationManager.IMPORTANCE_NONE

    fun needsPermission(ctx: Context): Boolean =
        android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.TIRAMISU &&
            ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED

    fun canBeExact(ctx: Context): Boolean = ctx.getSystemService(AlarmManager::class.java)?.canScheduleExactAlarms() == true

    fun exactAlarmSettings(ctx: Context): Intent =
        Intent(android.provider.Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, android.net.Uri.fromParts("package", ctx.packageName, null))

    fun arm(ctx: Context, answer: NextAnswer, now: Long = ServerClock.now()) {
        val store = Store(ctx)
        when (val step = decide(answer, state(ctx, store), showing(ctx), Push.active(ctx), now)) {
            Step.Keep -> Unit
            Step.Cancel -> cancel(ctx)
            Step.StopChecking -> {
                cancelAlarm(ctx, ACTION_CHECK)
                cancelAlarm(ctx, ACTION_POST)
            }
            is Step.Follow -> {
                if (step.post) post(ctx, answer, now)
                if (step.checkAt != null) setAlarm(ctx, ACTION_CHECK, step.checkAt) else cancelAlarm(ctx, ACTION_CHECK)
            }
            is Step.HeadsUp -> {
                cancelAlarm(ctx, ACTION_CHECK)
                cancelAlarm(ctx, ACTION_POST)
                if (post(ctx, answer, now)) {
                    store.leaveNotifiedFor = step.trip
                    if (step.leaveNowAt != null) setAlarm(ctx, ACTION_NOW, step.leaveNowAt)
                }
            }
            is Step.PostAt -> {
                cancelAlarm(ctx, ACTION_CHECK)
                setAlarm(ctx, ACTION_POST, step.at)
            }
            is Step.GiveUp -> {
                cancelAlarm(ctx, ACTION_CHECK)
                cancelAlarm(ctx, ACTION_POST)
                store.leaveNotifiedFor = step.trip
            }
            is Step.CheckAt -> {
                cancelAlarm(ctx, ACTION_POST)
                setAlarm(ctx, ACTION_CHECK, step.at)
            }
        }
    }

    private fun state(ctx: Context, store: Store) =
        State(
            alertsOn = store.leaveAlerts && canNotify(ctx, CHANNEL),
            notifiedFor = store.leaveNotifiedFor,
            exact = canBeExact(ctx),
        )

    fun unconfirm(ctx: Context) {
        if (!showing(ctx)) return
        val store = Store(ctx)
        store.whileFailed {
            val now = ServerClock.now()
            store.lastAnswer()?.first?.takeIf { isAbout(it, state(ctx, store), now) }?.let { post(ctx, it, now, quiet = true) }
        }
    }

    internal fun isAbout(answer: NextAnswer, state: State, now: Long): Boolean =
        decide(answer, state, showing = true, pushActive = true, now) is Step.Follow

    fun postDue(ctx: Context) {
        val answer = Store(ctx).lastAnswer()?.first ?: return
        arm(ctx, answer)
    }

    data class State(val alertsOn: Boolean, val notifiedFor: Long, val exact: Boolean = false)

    sealed interface Step {
        data object Keep : Step

        data object Cancel : Step

        data object StopChecking : Step

        data class Follow(val post: Boolean, val checkAt: Long?) : Step

        data class HeadsUp(val trip: Long, val leaveNowAt: Long?) : Step

        data class PostAt(val at: Long) : Step

        data class GiveUp(val trip: Long) : Step

        data class CheckAt(val at: Long) : Step
    }

    fun decide(answer: NextAnswer, state: State, showing: Boolean, pushActive: Boolean, now: Long): Step {
        val leaveAt = answer.leaveAtMs
        val classAt = answer.classAtMs
        val card = answer.card
        val remindAt = card?.remindAtMs
        val date = OfflineDay.sgtDate(classAt ?: leaveAt ?: now)
        val ids = listOfNotNull(card?.actions?.firstOrNull()?.trip?.let { "$it@$date".hashCode().toLong() }, classAt, remindAt)
        val trip = ids.firstOrNull()
        val noted = trip != null && state.notifiedFor != 0L && state.notifiedFor in ids
        val following = noted && showing
        if (card?.phase == "arrived") return if (following) Step.Cancel else Step.Keep
        if (!state.alertsOn || trip == null || (classAt != null && now >= classAt) || (remindAt == null && !following))
            return Step.StopChecking
        if (noted) return Step.Follow(post = showing, checkAt = if (showing) followUpAt(answer, pushActive, now) else null)
        if (remindAt == null) return Step.Keep
        if (remindAt > now + CHECK_AHEAD_MS) return Step.CheckAt(remindAt - CHECK_AHEAD_MS)
        if (remindAt > now + POST_SLACK_MS && state.exact) return Step.PostAt(remindAt)
        if (sayable(answer, now)) return Step.HeadsUp(trip, leaveAt?.takeIf { it > now })
        if (now - remindAt > GIVE_UP_MS) return Step.GiveUp(trip)
        return card.nextChangeAtMs?.takeIf { it > now }?.let { Step.CheckAt(maxOf(it + 2_000, now + RETRY_GAP_MS)) } ?: Step.StopChecking
    }

    private fun sayable(answer: NextAnswer, now: Long): Boolean {
        val phase = answer.card?.phase
        return phase == "riding" || phase == "missed" || answer.card?.gone == true || answer.leaveHeadline(now) != null
    }

    fun cancel(ctx: Context) {
        cancelAlarm(ctx, ACTION_CHECK)
        cancelAlarm(ctx, ACTION_POST)
        cancelAlarm(ctx, ACTION_NOW)
        cancelAlarm(ctx, ACTION_RIDE)
        ctx.getSystemService(NotificationManager::class.java)?.cancel(NOTIFICATION_ID)
    }

    fun leaveNow(ctx: Context) {
        if (!showing(ctx)) return
        val answer = Store(ctx).lastAnswer()?.first ?: return
        post(ctx, answer, ServerClock.now())
    }

    private fun showing(ctx: Context): Boolean =
        ctx.getSystemService(NotificationManager::class.java)?.activeNotifications?.any { it.id == NOTIFICATION_ID } == true

    private fun followUpAt(answer: NextAnswer, pushActive: Boolean, now: Long): Long? {
        val next = answer.card?.nextChangeAtMs
        val until = answer.classAtMs ?: Long.MAX_VALUE
        return if (pushActive || next == null || next <= now || next >= until) null else next + 2_000
    }

    private fun post(ctx: Context, answer: NextAnswer, now: Long, quiet: Boolean = false): Boolean {
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return false
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL, L.s(R.string.channel_leave), NotificationManager.IMPORTANCE_HIGH).apply {
                description = L.s(R.string.channel_leave_desc)
            }
        )
        val fmt = { ms: Long -> clock(ctx, ms) }
        val card = answer.card
        val ride = card?.ride?.takeIf { card.phase == "riding" }
        val after = pastLeaving(card)
        val store = Store(ctx)
        val unchecked = KeptCard.standing(answer, now).checked(store.lastAnswer()?.second, fmt)
        val (title, body) = words(answer, unchecked, now) ?: return false
        val where = listOfNotNull(answer.destLabel, answer.classAtMs?.let { L.s(answer.startsRes, fmt(it)) }).joinToString(" · ")
        val open = ctx.pendingOpenApp()
        val moment =
            if (after) store.leaveAlertedMoment
            else "leave:${answer.classAtMs ?: "${answer.destLabel}:${answer.leaveAtMs?.let(OfflineDay::sgtDate)}"}"
        val alert = !quiet && moment != store.leaveAlertedMoment
        if (!quiet) store.leaveAlertedMoment = moment
        val n =
            android.app.Notification.Builder(ctx, CHANNEL)
                .setSmallIcon(Icon.createWithResource(ctx, R.drawable.ic_bus))
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(android.app.Notification.BigTextStyle().bigText(body))
                .setSubText(where)
                .setContentIntent(open)
                .setAutoCancel(true)
                .setCategory(android.app.Notification.CATEGORY_REMINDER)
                .setOnlyAlertOnce(!alert)
                .apply { answer.classAtMs?.let { setTimeoutAfter((it - now).coerceAtLeast(60_000)) } }
                .apply { ride?.let { RideStyle.apply(ctx, this, card, it, now, unchecked) } }
                .apply { skipAction(ctx, answer, now)?.let { addAction(it) } }
                .build()
        nm.notify(NOTIFICATION_ID, n)
        if (quiet) return true
        val redraw = ride?.let { RideStyle.nextRedrawAt(it, now) }?.plus(1_000)
        if (redraw != null) setAlarm(ctx, ACTION_RIDE, redraw) else cancelAlarm(ctx, ACTION_RIDE)
        return true
    }

    private fun pastLeaving(card: Card?): Boolean = card?.phase == "riding" || card?.phase == "missed" || card?.gone == true

    internal fun words(answer: NextAnswer, unchecked: String?, now: Long): Pair<String, String>? {
        val (title, said) =
            if (pastLeaving(answer.card)) (answer.card?.line ?: answer.label) to answer.detail
            else (answer.leaveHeadline(now) ?: return null) to (answer.catchLine ?: answer.destLabel.orEmpty())
        return title to listOfNotNull(unchecked, said).filter { it.isNotEmpty() }.joinToString(" · ")
    }

    private fun skipAction(ctx: Context, answer: NextAnswer, now: Long): android.app.Notification.Action? {
        val card = answer.card ?: return null
        if (card.phase == "riding" || card.phase == "missed") return null
        val skip = card.actions.firstOrNull { it.id == "skipped" } ?: return null
        val press = Skip(skip.trip, OfflineDay.sgtDate(answer.classAtMs ?: now), Store(ctx).token?.let(Push::tag))
        val pi = ctx.pendingBroadcast(6, press.into(Intent(ctx, LeaveReceiver::class.java).setAction(ACTION_SKIP)))
        return android.app.Notification.Action.Builder(null, skip.label, pi).build()
    }

    internal fun isToday(skip: Skip) = skip.date == OfflineDay.sgtDate(ServerClock.now())

    internal suspend fun press(store: Store, token: String, skip: Skip, send: suspend () -> JSONObject): JSONObject {
        val counts = isToday(skip) && skip.session == Push.tag(token)
        val place = if (counts) store.press(skip.date, skip.trip, off = true, token) else null
        return try {
            onceTaken({ if (place != null) store.taken(place, token) }, send)
        } catch (e: ParseError) {
            throw e
        } catch (e: Exception) {
            if (place != null) store.failed(place, token)
            throw e
        }
    }

    internal suspend fun skip(ctx: Context, skip: Skip) {
        val store = Store(ctx)
        val token = store.token ?: return
        if (skip.session != null && skip.session != Push.tag(token)) return cancel(ctx)
        if (!isToday(skip)) return cancel(ctx)
        try {
            val json = press(store, token, skip) { Api(token, fast = true, hour12 = hour12(ctx)).signal("skipped", skip.trip) }
            val now = System.currentTimeMillis()
            val answer = store.saveAnswer(json, now, sentWith = token) ?: return
            ctx.getSystemService(NotificationManager::class.java)?.cancel(NOTIFICATION_ID)
            Refresher.scheduleNext(ctx, answer, now)
            sh.rcn.terminus.widget.redrawWidgets(ctx)
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: ApiError) {
            if (e.status == 401) Session.rejected(ctx, token)
        } catch (_: java.io.IOException) {} catch (_: ParseError) {
            sh.rcn.terminus.widget.redrawWidgets(ctx)
        } catch (e: Exception) {
            CrashReports.caught(ctx, e)
        }
    }

    fun redrawRide(ctx: Context) {
        if (!showing(ctx)) return
        val answer = Store(ctx).lastAnswer()?.first ?: return
        if (answer.card?.phase == "riding") post(ctx, answer, ServerClock.now())
    }

    private fun setAlarm(ctx: Context, action: String, serverAt: Long) {
        ctx.getSystemService(AlarmManager::class.java)?.setWhileIdle(ServerClock.toDevice(serverAt), alarmIntent(ctx, action))
    }

    private fun cancelAlarm(ctx: Context, action: String) {
        ctx.getSystemService(AlarmManager::class.java)?.cancel(alarmIntent(ctx, action))
    }

    private fun alarmIntent(ctx: Context, action: String): PendingIntent =
        ctx.pendingBroadcast(
            when (action) {
                ACTION_CHECK -> 1
                ACTION_NOW -> 2
                ACTION_POST -> 7
                else -> 5
            },
            Intent(ctx, LeaveReceiver::class.java).setAction(action),
        )
}

internal fun Context.pendingBroadcast(code: Int, intent: Intent): PendingIntent =
    PendingIntent.getBroadcast(this, code, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

internal fun Context.pendingOpenApp(code: Int = 0): PendingIntent =
    PendingIntent.getActivity(this, code, MainActivity.intentFor(this), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

internal fun AlarmManager.setWhileIdle(at: Long, pi: PendingIntent, wake: Boolean = true) {
    val type = if (wake) AlarmManager.RTC_WAKEUP else AlarmManager.RTC
    if (canScheduleExactAlarms()) setExactAndAllowWhileIdle(type, at, pi) else setAndAllowWhileIdle(type, at, pi)
}

class LeaveReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            LeaveAlerts.ACTION_CHECK -> finishAsync(context, Dispatchers.IO) { LiveService.refreshThenStart(context) }
            LeaveAlerts.ACTION_POST -> LeaveAlerts.postDue(context)
            LeaveAlerts.ACTION_NOW -> LeaveAlerts.leaveNow(context)
            LeaveAlerts.ACTION_RIDE -> LeaveAlerts.redrawRide(context)
            LeaveAlerts.ACTION_SKIP -> {
                val skip = LeaveAlerts.Skip.of(intent) ?: return
                finishAsync(context, Dispatchers.IO) { LeaveAlerts.skip(context, skip) }
            }
        }
    }
}
