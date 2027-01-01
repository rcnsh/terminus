package sh.rcn.terminus.ui

import androidx.activity.compose.BackHandler
import androidx.annotation.StringRes
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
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
import sh.rcn.terminus.HOME_PLACE
import sh.rcn.terminus.L
import sh.rcn.terminus.ProfileDoc
import sh.rcn.terminus.R
import sh.rcn.terminus.Target
import sh.rcn.terminus.elsewhereResults

@Composable
internal fun Search(
    state: UiState,
    vm: MainViewModel,
    profile: ProfileDoc?,
    edit: TripEdit,
    location: LocationAsk,
    onEdit: (TripEdit) -> Unit,
) {
    val open = edit.open
    var to by rememberSaveable { mutableStateOf("") }
    var from by rememberSaveable { mutableStateOf("") }
    val focus = remember { FocusRequester() }
    BackHandler(enabled = open && LocalTabInUse.current) { onEdit(edit.back()) }
    val keys = LocalFocusManager.current
    var typing by remember { mutableStateOf(false) }
    var closed by remember { mutableStateOf(false) }
    LaunchedEffect(open, edit.end) {
        if (open) {
            if (closed) to = ""
            if (closed || edit.end == TripEnd.To) from = ""
            closed = false
            vm.loadDestinations()
            focus.requestFocus()
        } else {
            closed = true
            if (typing) keys.clearFocus()
        }
    }
    val field = Modifier.focusRequester(focus).onFocusChanged { typing = it.hasFocus }
    Column(Modifier.outOfReach(!open).padding(top = 12.dp)) {
        when (edit.end) {
            TripEnd.To ->
                SearchField(state, vm, profile, R.string.trip_to, to, { to = it }, field) {
                    vm.search(it, edit.from)
                    onEdit(edit.closed())
                }
            TripEnd.From -> {
                val pick = { start: Target.End? ->
                    if (!edit.choosingTo) vm.startFrom(start)
                    onEdit(edit.picked(start))
                }
                SearchField(
                    state,
                    vm,
                    profile,
                    R.string.trip_from,
                    from,
                    { from = it },
                    field,
                    automatic = edit.from?.let { { pick(null) } },
                    location = location.takeIf { it.refused },
                    onPick = pick,
                )
            }
        }
    }
}

@Composable
private fun SearchField(
    state: UiState,
    vm: MainViewModel,
    profile: ProfileDoc?,
    @StringRes label: Int,
    query: String,
    setQuery: (String) -> Unit,
    modifier: Modifier,
    automatic: (() -> Unit)? = null,
    location: LocationAsk? = null,
    onPick: (Target.End) -> Unit,
) {
    val q = query.trim()
    val walkSpeed = state.answer?.walkSpeedMs ?: 1.3
    OutlinedTextField(
        value = query,
        onValueChange = {
            setQuery(it)
            vm.loadDestinations()
        },
        label = { Text(stringResource(label)) },
        placeholder = { Text(stringResource(R.string.search_placeholder)) },
        singleLine = true,
        modifier = modifier.fillMaxWidth(),
    )
    if (q.isEmpty()) {
        if (location != null) LocationLine(location)
        if (automatic != null) Result(stringResource(R.string.automatic_start), state.automaticStart, automatic)
        if (state.places.isNotEmpty()) GroupHeading(stringResource(R.string.heading_favourites))
        for (p in state.places) Result(p.label, null) { onPick(Target.SavedPlace(p.key)) }
        return
    }
    val (saved, matches) =
        remember(state.places, profile, state.destinations, q) { elsewhereResults(state.places, profile, state.destinations, q) }
    val stopName = { code: String -> state.destinations.firstOrNull { it.kind == "stop" && it.code == code }?.label ?: code }
    val groups =
        mapOf(
            "stop" to stringResource(R.string.group_stops),
            "landmark" to stringResource(R.string.group_places),
            "building" to stringResource(R.string.group_buildings),
            "room" to stringResource(R.string.group_rooms),
            "places" to stringResource(R.string.group_mixed_places),
        )
    Column {
        if (saved.isNotEmpty()) GroupHeading(stringResource(R.string.heading_favourites))
        for ((place, destinations) in saved) {
            val names = destinations.joinToString(L.s(R.string.or_list)) { it.label }
            val detail =
                when {
                    names.isEmpty() || names == place.label -> stringResource(R.string.favourite)
                    place.key == HOME_PLACE || destinations.first().kind == "landmark" -> names
                    else -> stringResource(R.string.stop_suffix, names)
                }
            Result(place.label, detail) { onPick(Target.SavedPlace(place.key)) }
        }
        if (saved.isEmpty() && matches.isEmpty() && state.destinations.isNotEmpty()) {
            Text(
                stringResource(R.string.search_none),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(vertical = 12.dp),
            )
        }
        for ((heading, rows) in matches) {
            GroupHeading(groups[heading].orEmpty())
            for (d in rows) {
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
                Result(d.label, meta) { onPick(Target.Code(d.code, if (d.kind == "stop" || d.kind == "landmark") d.label else d.code)) }
            }
        }
    }
}

@Composable
private fun GroupHeading(text: String) {
    Text(
        text.uppercase(),
        style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(top = 12.dp, bottom = 4.dp).semantics { heading() },
    )
}

@Composable
private fun Result(label: String, meta: String?, onPick: () -> Unit) {
    Column(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onPick).heightIn(min = 48.dp).padding(vertical = 10.dp),
        verticalArrangement = Arrangement.Center,
    ) {
        Text(label)
        if (meta != null) Text(meta, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
    HorizontalDivider()
}
