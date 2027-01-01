package sh.rcn.terminus.ui

import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.withTimeoutOrNull
import sh.rcn.terminus.L
import sh.rcn.terminus.R
import sh.rcn.terminus.ServerClock

class Skipped(val key: String, val name: String, val untilMs: Long?, val saidAt: Int)

class LostPress(val said: String, val key: String? = null)

@Composable
internal fun SkipNotices(vm: MainViewModel, notices: SnackbarHostState, onNow: Boolean) {
    val skipped by vm.skipped.collectAsStateWithLifecycle()
    val lost by vm.lostPress.collectAsStateWithLifecycle()
    LaunchedEffect(skipped, onNow, lost == null) {
        val one = skipped ?: return@LaunchedEffect
        val left = one.untilMs?.minus(ServerClock.now()) ?: Long.MAX_VALUE
        if (onNow && left > 0) {
            if (lost != null) return@LaunchedEffect
            val notice = Notice(L.s(R.string.taken_off_today, one.name), actionLabel = L.s(R.string.undo))
            val ended = withTimeoutOrNull(left) { notices.showSnackbar(notice) }
            if (ended == SnackbarResult.ActionPerformed) vm.undoSkip(one.key)
        }
        vm.skippedSaid(one)
    }
    LaunchedEffect(lost) {
        val one = lost ?: return@LaunchedEffect
        notices.showSnackbar(Notice(one.said, duration = SnackbarDuration.Long, error = true))
        vm.lostPressSaid(one)
    }
}
