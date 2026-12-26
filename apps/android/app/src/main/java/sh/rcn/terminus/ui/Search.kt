package sh.rcn.terminus.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import sh.rcn.terminus.L
import sh.rcn.terminus.R
import sh.rcn.terminus.SearchRank
import sh.rcn.terminus.Target
import sh.rcn.terminus.rankDestinations

@Composable
internal fun Search(state: UiState, vm: MainViewModel, open: Boolean, onClose: () -> Unit) {
    var query by rememberSaveable { mutableStateOf("") }
    val focus = remember { FocusRequester() }
    BackHandler(enabled = open, onBack = onClose)
    val keys = LocalFocusManager.current
    var typing by remember { mutableStateOf(false) }
    var closed by remember { mutableStateOf(false) }
    LaunchedEffect(open) {
        if (open) {
            if (closed) query = ""
            closed = false
            vm.loadDestinations()
            focus.requestFocus()
        } else {
            closed = true
            if (typing) keys.clearFocus()
        }
    }
    Column(Modifier.outOfReach(!open).padding(top = 12.dp)) {
        SearchField(
            state,
            vm,
            query,
            query.trim(),
            { query = it },
            Modifier.focusRequester(focus).onFocusChanged { typing = it.hasFocus },
            onPicked = onClose,
        )
    }
}

@Composable
private fun SearchField(
    state: UiState,
    vm: MainViewModel,
    query: String,
    q: String,
    setQuery: (String) -> Unit,
    modifier: Modifier,
    onPicked: () -> Unit,
) {
    val walkSpeed = state.answer?.walkSpeedMs ?: 1.3
    OutlinedTextField(
        value = query,
        onValueChange = {
            setQuery(it)
            vm.loadDestinations()
        },
        label = { Text(stringResource(R.string.go_somewhere_else)) },
        placeholder = { Text(stringResource(R.string.search_placeholder)) },
        singleLine = true,
        modifier = modifier.fillMaxWidth(),
    )
    if (q.isEmpty()) return
    val matches = remember(state.destinations, q) { SearchRank.grouped(rankDestinations(state.destinations, q)) { it.kind } }
    val stopName = { code: String -> state.destinations.firstOrNull { it.kind == "stop" && it.code == code }?.label ?: code }
    val groups =
        mapOf(
            "stop" to stringResource(R.string.group_stops),
            "landmark" to stringResource(R.string.group_places),
            "building" to stringResource(R.string.group_buildings),
            "room" to stringResource(R.string.group_rooms),
        )
    Column {
        if (matches.isEmpty() && state.destinations.isNotEmpty()) {
            Text(
                stringResource(R.string.search_none),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(vertical = 12.dp),
            )
        }
        var group: String? = null
        for (d in matches) {
            if (d.kind != group) {
                group = d.kind
                Text(
                    groups[d.kind].orEmpty().uppercase(),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = 12.dp, bottom = 4.dp).semantics { heading() },
                )
            }
            val meta =
                when (d.kind) {
                    "stop" -> L.s(R.string.bus_stop)
                    "landmark" ->
                        listOfNotNull(d.detail, L.s(R.string.stop_suffix, d.stops.joinToString(L.s(R.string.or_list)) { stopName(it) }))
                            .joinToString(" · ")
                    else ->
                        buildString {
                            if (d.label != d.code) append("${d.code} · ")
                            append(L.s(R.string.stop_suffix, stopName(d.stopCode)))
                            d.walkM?.let { append(L.s(R.string.min_walk_comma, maxOf(1, Math.round(it / walkSpeed / 60).toInt()))) }
                        }
                }
            Column(
                Modifier.fillMaxWidth()
                    .clickable(role = Role.Button) {
                        setQuery("")
                        vm.select(Target.Code(d.code, if (d.kind == "stop" || d.kind == "landmark") d.label else d.code))
                        onPicked()
                    }
                    .padding(vertical = 10.dp)
            ) {
                Text(d.label)
                Text(meta, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            HorizontalDivider()
        }
    }
}
