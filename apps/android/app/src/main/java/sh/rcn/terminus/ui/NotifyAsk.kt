package sh.rcn.terminus.ui

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.LifecycleResumeEffect
import kotlinx.coroutines.delay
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

internal data class NotifyTaps(val blocked: Set<String> = emptySet(), val sent: Set<String> = emptySet()) {
    fun blocked(channel: String) = copy(blocked = blocked + channel)

    fun opened(channel: String, access: (String) -> NotifyAccess): NotifyTaps {
        val wholeApp = access(channel) == NotifyAccess.AppBlocked
        return copy(sent = blocked.filter { it == channel || wholeApp }.toSet())
    }

    fun turnsOn(access: (String) -> NotifyAccess): List<String> = sent.filter { access(it) == NotifyAccess.Allowed }

    fun returned(access: (String) -> NotifyAccess) = NotifyTaps(blocked.filter { access(it).blocked }.toSet())

    companion object {
        val Saver: Saver<NotifyTaps, Any> =
            Saver(
                save = { listOf(it.blocked.toList(), it.sent.toList()) },
                restore = { saved ->
                    val (blocked, sent) = (saved as List<*>).map { list -> (list as List<*>).map { it as String }.toSet() }
                    NotifyTaps(blocked, sent)
                },
            )
    }
}

internal fun notifyWanted(leaveAlerts: Boolean, liveUpdates: Boolean): Set<String> =
    setOfNotNull(LeaveAlerts.CHANNEL.takeIf { leaveAlerts }, LiveService.CHANNEL.takeIf { liveUpdates })

internal class NotifyAsk(
    val access: (String) -> NotifyAccess,
    val refused: Set<String>,
    val justAllowed: Boolean,
    val ask: () -> Unit,
    val turnOn: (String) -> Unit,
    val openSettings: (String) -> Unit,
) {
    fun channelOff(channel: String, wanted: Set<String>) = channel in wanted && access(channel) == NotifyAccess.ChannelBlocked
}

@SuppressLint("InlinedApi")
@Composable
internal fun rememberNotifyAsk(onTurnOn: (channel: String) -> Unit): NotifyAsk {
    val ctx = LocalContext.current
    val turnedOn by rememberUpdatedState(onTurnOn)
    var status by remember { mutableStateOf(NotifyStatus.of(ctx)) }
    var taps by rememberSaveable(stateSaver = NotifyTaps.Saver) { mutableStateOf(NotifyTaps()) }
    var askedFor by rememberSaveable { mutableStateOf<String?>(null) }
    var justAllowed by remember { mutableStateOf(false) }
    val answered by
        rememberUpdatedState<(NotifyAccess, String) -> Unit> { access, channel ->
            if (access == NotifyAccess.Allowed) turnedOn(channel) else if (access.blocked) taps = taps.blocked(channel)
        }
    lateinit var permission: PermissionAsk
    val access = { channel: String -> status.access(channel, permission.blocked) }
    permission =
        rememberPermissionAsk(
            listOf(Manifest.permission.POST_NOTIFICATIONS),
            NOTIFY_BLOCKED,
            isAllowed = { !LeaveAlerts.needsPermission(ctx) },
        ) {
            status = NotifyStatus.of(ctx)
            askedFor?.let { answered(access(it), it) }
            askedFor = null
        }
    LifecycleResumeEffect(Unit) {
        val before = status
        status = NotifyStatus.of(ctx)
        permission.recheck()
        if (status.allowed != before.allowed) justAllowed = status.allowed
        taps.turnsOn(access).forEach(turnedOn)
        taps = taps.returned(access)
        onPauseOrDispose {}
    }
    LaunchedEffect(justAllowed) {
        if (justAllowed) {
            delay(ALLOWED_SHOWS_MS)
            justAllowed = false
        }
    }
    return NotifyAsk(
        access,
        taps.blocked,
        justAllowed,
        ask = permission.ask,
        turnOn = { channel ->
            status = NotifyStatus.of(ctx)
            if (access(channel) == NotifyAccess.Ask) {
                askedFor = channel
                permission.ask()
            } else answered(access(channel), channel)
        },
        openSettings = { channel ->
            taps = taps.opened(channel, access)
            ctx.openNotificationSettings(channel.takeIf { access(it) == NotifyAccess.ChannelBlocked })
        },
    )
}
