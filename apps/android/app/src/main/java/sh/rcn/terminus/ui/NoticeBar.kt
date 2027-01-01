package sh.rcn.terminus.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarData
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.SnackbarVisuals
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import sh.rcn.terminus.L
import sh.rcn.terminus.ProfileDoc
import sh.rcn.terminus.R
import sh.rcn.terminus.RemovedPlace

internal val LocalNotices = staticCompositionLocalOf<SnackbarHostState?> { null }

internal class Notice(
    message: String,
    override val actionLabel: String? = null,
    override val duration: SnackbarDuration = if (actionLabel == null) SnackbarDuration.Short else SnackbarDuration.Long,
    val error: Boolean = false,
    private val words: LostWords = LostWords(message, null),
) : SnackbarVisuals {
    override val message: String
        get() = words.shown

    val spoken: String
        get() = words.spoken

    override val withDismissAction: Boolean
        get() = false
}

internal val LocalFavouriteEdits = staticCompositionLocalOf<FavouriteEdits> { error("Missing favourite actions") }

internal class FavouriteEdits(
    private val account: AccountViewModel,
    private val notices: SnackbarHostState,
    private val scope: CoroutineScope,
) {
    private var undo: Job? = null
    private var pending: RemovedPlace? = null

    private fun dismissUndo() {
        pending = null
        undo?.cancel()
        undo = null
    }

    fun checkUndo(profile: ProfileDoc?) {
        if (pending?.canRestore(profile) == false) dismissUndo()
    }

    fun star(to: String, label: String, tell: Boolean = true) {
        val removed = pending?.takeIf { it.to == to }
        if (removed != null) dismissUndo()
        account.edit(tell = tell) {
            if (removed != null) it.restorePlace(removed) else it.addPlace(label, to)
        }
    }

    fun remove(to: String, recoverable: Boolean = false, tell: Boolean = true) {
        var removed: RemovedPlace? = null
        account.edit(tell = tell) { removed = it.removePlaceAt(to) }
        val r = removed ?: return
        if (recoverable && r.usual.isEmpty()) return
        dismissUndo()
        pending = r
        val generation = account.state.value.generation
        undo = scope.launch {
            try {
                val message = if (r.usual.isEmpty()) R.string.favourite_removed else R.string.favourite_trips_removed
                val result = notices.showSnackbar(Notice(L.s(message, r.label), actionLabel = L.s(R.string.undo)))
                val current = account.state.value
                if (result == SnackbarResult.ActionPerformed && current.generation == generation && r.canRestore(current.profile))
                    account.edit(tell = tell) { it.restorePlace(r) }
            } finally {
                if (pending === r) pending = null
            }
        }
    }
}

@Composable
internal fun NoticeBar(data: SnackbarData) {
    val c = MaterialTheme.colorScheme
    val visuals = data.visuals
    val action = visuals.actionLabel
    val swipe = rememberSwipeToDismissBoxState()
    LaunchedEffect(swipe.currentValue) {
        if (swipe.currentValue != SwipeToDismissBoxValue.Settled) data.dismiss()
    }
    val shape = RoundedCornerShape(16.dp)
    SwipeToDismissBox(
        state = swipe,
        backgroundContent = {},
        modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp).widthIn(max = 560.dp),
    ) {
        Row(
            Modifier.fillMaxWidth()
                .shadow(3.dp, shape, ambientColor = Color.Black.copy(alpha = 0.25f), spotColor = Color.Black.copy(alpha = 0.25f))
                .clip(shape)
                .background(c.surface)
                .border(1.dp, c.outlineVariant, shape)
                .heightIn(min = 56.dp)
                .padding(start = 16.dp, end = if (action != null) 8.dp else 16.dp, top = 4.dp, bottom = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                visuals.message,
                color = if ((visuals as? Notice)?.error == true) c.error else c.onSurface,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium,
                modifier = Modifier.weight(1f).semantics { (visuals as? Notice)?.let { contentDescription = it.spoken } },
            )
            if (action != null) {
                TextButton(onClick = data::performAction) { Text(action) }
            }
        }
    }
}
