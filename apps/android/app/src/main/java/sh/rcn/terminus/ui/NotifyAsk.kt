package sh.rcn.terminus.ui

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.lifecycle.compose.LifecycleResumeEffect
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.filter
import sh.rcn.terminus.LeaveAlerts
import sh.rcn.terminus.LiveService

private const val NOTIFY_BLOCKED = "notify_blocked"
private const val ALLOWED_SHOWS_MS = 5_000L

internal enum class NotifyAccess {
    Allowed,
    Ask,
    AppBlocked,
    ChannelBlocked;

    val blocked: Boolean
        get() = this == AppBlocked || this == ChannelBlocked
}

internal data class NotifyStatus(val permitted: Boolean, val appOn: Boolean, val channelsOff: Set<String> = emptySet()) {
    val allowed: Boolean
        get() = permitted && appOn

    fun access(channel: String, promptBlocked: Boolean): NotifyAccess =
        when {
            !permitted -> if (promptBlocked) NotifyAccess.AppBlocked else NotifyAccess.Ask
            !appOn -> NotifyAccess.AppBlocked
            channel in channelsOff -> NotifyAccess.ChannelBlocked
            else -> NotifyAccess.Allowed
        }

    companion object {
        fun of(ctx: Context) =
            NotifyStatus(
                permitted = !LeaveAlerts.needsPermission(ctx),
                appOn = LeaveAlerts.appOn(ctx),
                channelsOff = setOf(LeaveAlerts.CHANNEL, LiveService.CHANNEL).filterNot { LeaveAlerts.channelOn(ctx, it) }.toSet(),
            )
    }
}

internal data class NotifyTaps(val blocked: List<String> = emptyList(), val unanswered: String? = null, val sent: String? = null) {
    fun blocked(channel: String) = copy(blocked = blocked - channel + channel)

    fun turnedOff(channel: String) = NotifyTaps(blocked - channel, unanswered.takeIf { it != channel }, sent.takeIf { it != channel })

    fun opened(channel: String, access: (String) -> NotifyAccess): NotifyTaps =
        copy(
            sent =
                when (access(channel)) {
                    NotifyAccess.AppBlocked -> blocked.lastOrNull()
                    NotifyAccess.Ask -> unanswered
                    else -> channel.takeIf { it in blocked }
                }
        )

    fun turnsOn(access: (String) -> NotifyAccess): String? = sent?.takeIf { access(it) == NotifyAccess.Allowed }

    fun returned(access: (String) -> NotifyAccess) =
        NotifyTaps(blocked.filter { access(it).blocked }, unanswered?.takeIf { access(it) == NotifyAccess.Ask })
}

internal fun notifyWanted(leaveAlerts: Boolean, liveUpdates: Boolean): Set<String> =
    setOfNotNull(LeaveAlerts.CHANNEL.takeIf { leaveAlerts }, LiveService.CHANNEL.takeIf { liveUpdates })

internal class NotifyAsk(
    private val status: () -> NotifyStatus,
    private val permission: PermissionAsk,
    private val open: (channel: String?) -> Unit,
    private val turnOn: (channel: String) -> Unit,
    askedFor: MutableState<String?> = mutableStateOf(null),
) {
    private var askedFor by askedFor
    private var now by mutableStateOf(status())
    private var taps by mutableStateOf(NotifyTaps())
    var justAllowed by mutableStateOf(false)

    val refused: Set<String>
        get() = taps.blocked.toSet()

    val offersSettings: Boolean
        get() = !now.permitted && permission.offersSettings

    fun access(channel: String): NotifyAccess = now.access(channel, permission.blocked)

    fun channelOff(channel: String, wanted: Set<String>) = channel in wanted && access(channel) == NotifyAccess.ChannelBlocked

    fun ask() {
        if (permission.asking) return
        askedFor = null
        taps = taps.copy(unanswered = null)
        permission.ask()
    }

    fun turn(channel: String) {
        if (permission.asking) return
        now = status()
        if (access(channel) == NotifyAccess.Ask) {
            askedFor = channel
            permission.ask()
        } else settle(channel)
    }

    fun turnedOff(channel: String) {
        taps = taps.turnedOff(channel)
    }

    fun answered() {
        now = status()
        askedFor?.let(::settle)
        askedFor = null
    }

    fun openSettings(channel: String) {
        taps = taps.opened(channel, ::access)
        open(channel.takeIf { access(it) == NotifyAccess.ChannelBlocked })
    }

    fun lookAgain() {
        val before = now
        now = status()
        permission.recheck()
        if (now.allowed != before.allowed) justAllowed = now.allowed
        val on = taps.turnsOn(::access)
        taps = taps.returned(::access)
        on?.let(turnOn)
    }

    private fun settle(channel: String) {
        when (access(channel)) {
            NotifyAccess.Allowed -> turnOn(channel)
            NotifyAccess.Ask -> taps = taps.copy(unanswered = channel)
            else -> taps = taps.blocked(channel)
        }
    }
}

@SuppressLint("InlinedApi")
@Composable
internal fun rememberNotifyAsk(account: Int, onTurnOn: (channel: String) -> Unit): NotifyAsk {
    val ctx = LocalContext.current
    return rememberNotifyAsk(
        account,
        status = { NotifyStatus.of(ctx) },
        open = { ctx.openNotificationSettings(it) },
        permission = { onAnswered ->
            rememberPermissionAsk(
                listOf(Manifest.permission.POST_NOTIFICATIONS),
                NOTIFY_BLOCKED,
                isAllowed = { !LeaveAlerts.needsPermission(ctx) },
                onAnswered,
            )
        },
        onTurnOn,
    )
}

@Composable
internal fun rememberNotifyAsk(
    account: Int,
    status: () -> NotifyStatus,
    open: (channel: String?) -> Unit,
    permission: @Composable (onAnswered: () -> Unit) -> PermissionAsk,
    onTurnOn: (channel: String) -> Unit,
): NotifyAsk {
    val turnOn by rememberUpdatedState(onTurnOn)
    val askedFor = rememberSaveable(account) { mutableStateOf<String?>(null) }
    lateinit var notify: NotifyAsk
    val prompt = permission { notify.answered() }
    notify = remember(account) { NotifyAsk(status, prompt, open, { turnOn(it) }, askedFor) }
    LookAgain(notify::lookAgain)
    LaunchedEffect(notify.justAllowed) {
        if (notify.justAllowed) {
            delay(ALLOWED_SHOWS_MS)
            notify.justAllowed = false
        }
    }
    return notify
}

@Composable
internal fun LookAgain(look: () -> Unit) {
    val latest by rememberUpdatedState(look)
    val window = LocalWindowInfo.current
    LifecycleResumeEffect(Unit) {
        latest()
        onPauseOrDispose {}
    }
    LaunchedEffect(window) { snapshotFlow { window.isWindowFocused }.drop(1).filter { it }.collect { latest() } }
}
