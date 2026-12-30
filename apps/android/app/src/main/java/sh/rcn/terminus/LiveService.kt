package sh.rcn.terminus

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.os.IBinder
import android.os.PowerManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import sh.rcn.terminus.widget.Refresher
import sh.rcn.terminus.widget.clock
import sh.rcn.terminus.widget.redrawWidgets

class LiveService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var loop: Job? = null
    @Volatile private var lastStartId = 0
    @Volatile private var handledStartId = 0
    private val wake = Channel<Unit>(Channel.CONFLATED)
    private val force = java.util.concurrent.atomic.AtomicBoolean(false)

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            Store(this).liveUpdates = false
            getSystemService(AlarmManager::class.java)?.cancel(startIntent(this))
            stopForeground(STOP_FOREGROUND_REMOVE)
            val app = applicationContext
            CoroutineScope(Dispatchers.Default).launch { redrawWidgets(app) }
            stopSelf()
            return START_NOT_STICKY
        }
        lastStartId = startId
        if (intent?.getBooleanExtra(EXTRA_FORCE, false) == true) force.set(true)
        val store = Store(this)
        val cached = showable(store.lastAnswer()?.first, ServerClock.now())
        if (runCatching { foreground(cached) }.isFailure) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (!LeaveAlerts.canNotify(this, CHANNEL)) {
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }
        if (loop?.isActive != true) {
            wake.tryReceive()
            loop = scope.launch { run() }
        } else {
            wake.trySend(Unit)
        }
        return START_STICKY
    }

    private fun foreground(answer: NextAnswer?) {
        val n = build(this, answer)
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(NOTIFICATION_ID, n)
        }
    }

    private suspend fun run() {
        val store = Store(this)
        val power = getSystemService(PowerManager::class.java)
        var failures = 0
        store.liveWakeOwed = false
        while (scope.isActive) {
            handledStartId = lastStartId
            val pushed = force.getAndSet(false)
            if (!store.liveUpdates || !store.paired || !LeaveAlerts.canNotify(this, CHANNEL)) break
            val fresh = !pushed && store.lastAnswer()?.second?.let { System.currentTimeMillis() - it in 0 until FRESH_MS } == true
            if (!fresh) {
                if (Refresher.refresh(this, force = pushed) != null) failures = 0 else failures++
            }
            if (Outdated.holding() || !store.paired) break
            val every = if (power?.isInteractive != false) SCREEN_ON_MS else SCREEN_OFF_MS
            val wait = maxOf(every, liveBackoffMs(failures), Quiet.waitMs())
            if (!holdLive(wait, wake, Store.answerChanges) { draw(store) }) break
        }
        withContext(Dispatchers.Main) {
            if (lastStartId != handledStartId && scope.isActive) {
                loop = scope.launch { run() }
            } else {
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelfResult(handledStartId)
            }
        }
    }

    private fun draw(store: Store): Long? {
        val now = ServerClock.now()
        val kept = store.lastAnswer()?.first
        val answer = showable(kept, now)
        if (answer == null || answer.mode == "rest" || answer.card?.phase !in TRIP_PHASES) {
            betweenTripsWakeAt(kept, now)?.let { wakeAt(this, ServerClock.toDevice(it)) }
            store.liveWakeOwed = answer == null
            return null
        }
        getSystemService(NotificationManager::class.java)?.notify(NOTIFICATION_ID, build(this, answer))
        return countdownAt(answer)?.let { it - now + 1_000 }?.takeIf { it > 0 } ?: Long.MAX_VALUE
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    internal data class Words(val title: String?, val text: String?, val big: String, val countdownAt: Long?)

    companion object {
        const val CHANNEL = "live"
        private const val NOTIFICATION_ID = 2
        private const val SCREEN_ON_MS = 30_000L
        private const val SCREEN_OFF_MS = 120_000L
        private const val FRESH_MS = 10_000L
        internal const val MIN_WAKE_MS = 60_000L
        const val ACTION_STOP = "sh.rcn.terminus.LIVE_STOP"
        const val ACTION_START = "sh.rcn.terminus.LIVE_START"
        private const val EXTRA_FORCE = "force"
        val TRIP_PHASES = setOf("due", "heading", "waiting", "riding", "missed")

        fun start(ctx: Context, force: Boolean = false): Boolean {
            val store = Store(ctx)
            if (!store.liveUpdates || !store.paired || !LeaveAlerts.canNotify(ctx, CHANNEL)) return false
            val intent = Intent(ctx, LiveService::class.java).putExtra(EXTRA_FORCE, force)
            return runCatching { ctx.startForegroundService(intent) }.isSuccess
        }

        fun stop(ctx: Context) {
            Store(ctx).liveWakeOwed = false
            ctx.stopService(Intent(ctx, LiveService::class.java))
            ctx.getSystemService(AlarmManager::class.java)?.cancel(startIntent(ctx))
        }

        private fun wakeAt(ctx: Context, at: Long) {
            ctx.getSystemService(AlarmManager::class.java)?.setWhileIdle(at, startIntent(ctx))
        }

        internal fun armOwed(ctx: Context, answer: NextAnswer) {
            val store = Store(ctx)
            if (!store.liveWakeOwed) return
            val at = owedWakeAt(answer, ServerClock.now()) ?: return
            store.liveWakeOwed = false
            wakeAt(ctx, ServerClock.toDevice(at))
        }

        internal fun owedWakeAt(answer: NextAnswer, now: Long): Long? {
            val shown = showable(answer, now) ?: return null
            return if (shown.card?.phase in TRIP_PHASES) now + MIN_WAKE_MS else betweenTripsWakeAt(shown, now)
        }

        private fun startIntent(ctx: Context): PendingIntent =
            ctx.pendingBroadcast(3, Intent(ctx, LiveReceiver::class.java).setAction(ACTION_START))

        internal fun betweenTripsWakeAt(answer: NextAnswer?, now: Long): Long? =
            listOfNotNull(answer?.card?.remindAtMs, answer?.refreshAtMs).filter { it > now }.minOrNull()?.coerceAtLeast(now + MIN_WAKE_MS)

        internal fun showable(kept: NextAnswer?, now: Long): NextAnswer? =
            KeptCard.toShow(kept, now)?.takeIf { answer ->
                !KeptCard.old(answer, now) || KeptCard.tripOverAt(answer)?.let { now < it } ?: true
            }

        internal fun countdownAt(answer: NextAnswer): Long? {
            val card = answer.card
            return when {
                card?.phase == "riding" && card.ride != null -> card.ride.arriveMs
                card?.phase == "waiting" && card.journey?.boardAtMs != null -> card.journey?.boardAtMs
                card?.phase == "waiting" && answer.isClassPlan -> null
                answer.isClassPlan -> answer.leaveAtMs
                card?.step?.moved == true -> card.journey?.boardAtMs
                else -> answer.departsAtMs?.takeIf { answer.quality != "unknown" }
            }
        }

        private fun build(ctx: Context, answer: NextAnswer?): Notification {
            val nm = ctx.getSystemService(NotificationManager::class.java)
            nm?.createNotificationChannel(
                NotificationChannel(CHANNEL, L.s(R.string.channel_live), NotificationManager.IMPORTANCE_LOW).apply {
                    description = L.s(R.string.channel_live_desc)
                    setShowBadge(false)
                }
            )
            val now = ServerClock.now()
            val open = ctx.pendingOpenApp()
            val stop =
                PendingIntent.getService(
                    ctx,
                    4,
                    Intent(ctx, LiveService::class.java).setAction(ACTION_STOP),
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                )
            val b =
                Notification.Builder(ctx, CHANNEL)
                    .setSmallIcon(Icon.createWithResource(ctx, R.drawable.ic_bus))
                    .setOngoing(true)
                    .setOnlyAlertOnce(true)
                    .setContentIntent(open)
                    .setCategory(Notification.CATEGORY_STATUS)
            b.addAction(Notification.Action.Builder(null, L.s(R.string.turn_off), stop).build())
            if (answer == null) return b.setContentTitle("terminus").setContentText(L.s(R.string.checking)).build()
            val card = answer.card
            val fmt = { ms: Long -> clock(ctx, ms) }
            val standing = KeptCard.standing(answer, now)
            val unchecked = standing.checked(Store(ctx).lastAnswer()?.second, fmt)
            if (
                android.os.Build.VERSION.SDK_INT >= 36 &&
                    android.os.Build.VERSION.SDK_INT_FULL >= android.os.Build.VERSION_CODES_FULL.BAKLAVA_1 &&
                    card?.phase in TRIP_PHASES
            ) {
                b.setRequestPromotedOngoing(true)
                if (!standing.old) card?.glance?.let { b.setShortCriticalText(it) }
            }
            val ride = card?.ride
            if (card != null && card.phase == "riding" && ride != null) {
                b.setSubText(answer.destLabel)
                RideStyle.apply(ctx, b, card, ride, now, unchecked)
                return b.build()
            }
            val words = words(answer, standing, unchecked, now, fmt)
            b.setContentTitle(words.title).setContentText(words.text).setStyle(Notification.BigTextStyle().bigText(words.big))
            if (answer.isClassPlan)
                b.setSubText(listOfNotNull(answer.destLabel, answer.classAtMs?.let { L.s(answer.startsRes, fmt(it)) }).joinToString(" · "))
            else answer.destLabel?.let { b.setSubText(it) }
            return b.countdownTo(words.countdownAt, now).build()
        }

        internal fun words(answer: NextAnswer, standing: KeptCard.Standing, unchecked: String?, now: Long, fmt: (Long) -> String): Words {
            val card = answer.card
            val old = standing.old
            val countdownAt = countdownAt(answer).takeIf { !old }
            fun text(usable: String?) =
                if (old) unchecked ?: usable else listOfNotNull(unchecked, usable).filter { it.isNotEmpty() }.joinToString(" · ")
            fun lines(vararg parts: String?) = parts.filterNotNull().joinToString("\n")
            if (answer.isClassPlan) {
                val catch = answer.catchLine
                val gone = card?.gone == true && card.line != null
                val title =
                    when {
                        gone -> card?.line
                        old -> card?.leaveBy ?: answer.leaveHeadline(now)
                        else -> answer.leaveHeadline(now)
                    }
                val phase = card?.phaseText.takeIf { gone }
                val big = lines(unchecked, phase, catch, answer.goNowLine.takeIf { !old })
                return Words(title, text(phase ?: catch), big, countdownAt)
            }
            val leave = answer.leaveText(now).takeIf { !old }
            val title = if (answer.arrived) answer.label else answer.title
            val detail = if (card?.step?.moved == true) card.journey?.text?.arrive else answer.detail
            return Words(title, text(leave ?: detail), lines(unchecked, leave, detail), countdownAt)
        }
    }
}

internal suspend fun holdLive(waitMs: Long, wake: ReceiveChannel<Unit>, changes: StateFlow<Int>, draw: () -> Long?): Boolean {
    val until = System.nanoTime() + waitMs * 1_000_000
    while (true) {
        val left = (until - System.nanoTime()) / 1_000_000
        if (left <= 0) return true
        val seen = changes.value
        val redrawIn = draw() ?: return false
        val woken =
            withTimeoutOrNull(minOf(left, redrawIn)) {
                val changed = async { changes.first { it != seen } }
                select {
                    wake.onReceive { true }
                    changed.onAwait { false }
                }
                    .also { changed.cancel() }
            }
        if (woken == true) return true
    }
}

internal fun liveBackoffMs(failures: Int): Long = if (failures <= 0) 0 else 60_000L shl (failures - 1).coerceAtMost(3)

class LiveReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == LiveService.ACTION_START) LiveService.start(context)
    }
}
