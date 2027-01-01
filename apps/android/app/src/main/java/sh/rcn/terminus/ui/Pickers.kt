package sh.rcn.terminus.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenu
import androidx.compose.material3.ExposedDropdownMenuAnchorType
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimePicker
import androidx.compose.material3.TimePickerDefaults
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import sh.rcn.terminus.Destination
import sh.rcn.terminus.R
import sh.rcn.terminus.hhmm
import sh.rcn.terminus.hhmm12
import sh.rcn.terminus.hour12
import sh.rcn.terminus.id
import sh.rcn.terminus.whereResults

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun <T> Choice(
    label: String,
    options: List<Pair<T, String>>,
    selected: T?,
    onSelect: (T?) -> Unit,
    blank: String? = null,
) {
    var open by rememberSaveable { mutableStateOf(false) }
    val shown = options.firstOrNull { it.first == selected }?.second ?: blank.orEmpty()
    val pick = { v: T? ->
        onSelect(v)
        open = false
    }
    ExposedDropdownMenuBox(expanded = open, onExpandedChange = { open = it }, modifier = Modifier.fillMaxWidth()) {
        OutlinedTextField(
            value = shown,
            onValueChange = {},
            readOnly = true,
            label = { Text(label) },
            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = open) },
            modifier = Modifier.fillMaxWidth().menuAnchor(ExposedDropdownMenuAnchorType.PrimaryNotEditable),
        )
        ExposedDropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            if (blank != null) DropdownMenuItem(text = { Text(blank) }, onClick = { pick(null) })
            for ((value, text) in options) DropdownMenuItem(text = { Text(text) }, onClick = { pick(value) })
        }
    }
}

internal fun onOneLine(text: String) = text.filterNot { it in "\n\r\t" }

internal fun oneLineKey(key: Key, shift: Boolean, move: (FocusDirection) -> Unit): Boolean {
    if (key == Key.Tab) move(if (shift) FocusDirection.Previous else FocusDirection.Next)
    return key in setOf(Key.Tab, Key.Enter, Key.NumPadEnter)
}

@Composable
internal fun WherePicker(
    label: String,
    destinations: List<Destination>,
    picked: Destination?,
    pinned: List<Destination> = emptyList(),
    enabled: Boolean = true,
    supportingText: (@Composable () -> Unit)? = null,
    timetableRow: (@Composable (Destination) -> Unit)? = null,
    folds: Boolean = false,
    onPick: (Destination?) -> Unit,
) {
    var query by rememberSaveable(enabled) { mutableStateOf("") }
    val focus = LocalFocusManager.current
    OutlinedTextField(
        enabled = enabled,
        value = picked?.label ?: query,
        onValueChange = {
            val typed = onOneLine(it)
            if (typed != picked?.label) {
                query = typed
                if (picked != null) onPick(null)
            }
        },
        label = { Text(label) },
        placeholder = { Text(stringResource(R.string.search_placeholder)) },
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
        modifier =
            Modifier.fillMaxWidth().onPreviewKeyEvent { event ->
                oneLineKey(event.key, event.isShiftPressed) { if (event.type == KeyEventType.KeyDown) focus.moveFocus(it) }
            },
    )
    supportingText?.invoke()
    if (picked != null) return
    val (top, rest) = whereResults(destinations, pinned, query)
    if (top.isEmpty() && rest.isEmpty() && query.isBlank()) return
    Column {
        if (top.isEmpty() && rest.isEmpty() && destinations.isNotEmpty()) {
            Text(
                stringResource(R.string.search_none),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(vertical = 8.dp),
            )
        }
        if (top.isNotEmpty()) {
            Text(
                stringResource(R.string.in_your_timetable).uppercase(),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(top = 12.dp, bottom = 4.dp).semantics { heading() },
            )
        }
        for ((i, d) in (top + rest).withIndex()) {
            if (i == top.size && top.isNotEmpty()) HorizontalDivider(thickness = 2.dp)
            key(d.id) {
                if (d.kind == "timetable" && timetableRow != null) timetableRow(d)
                else {
                    Column {
                        Column(
                            Modifier.fillMaxWidth()
                                .clickable(role = Role.Button) {
                                    if (!folds) query = ""
                                    onPick(d)
                                }
                                .padding(vertical = 8.dp)
                        ) {
                            Text(d.label)
                            Text(
                                when (d.kind) {
                                    "stop" -> stringResource(R.string.bus_stop)
                                    "landmark" -> d.detail ?: stringResource(R.string.place)
                                    "building" -> stringResource(R.string.building)
                                    else -> stringResource(R.string.room_code, d.code)
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        HorizontalDivider()
                    }
                }
            }
        }
    }
}

internal const val USUAL_START_MIN = 9 * 60

@Composable
internal fun TimeButton(
    label: String,
    minutes: Int?,
    onPick: (Int) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    initial: () -> Int = { USUAL_START_MIN },
) {
    val h12 = hour12(LocalContext.current)
    var open by rememberSaveable { mutableStateOf(false) }
    LineButton(onClick = { open = true }, modifier = modifier, enabled = enabled) {
        Text(if (minutes == null) label else listOf(label, minuteClock(minutes, h12)).filter { it.isNotEmpty() }.joinToString(" "))
    }
    if (open) TimeDialog({ minutes ?: initial() }, { open = false }, onPick = onPick)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun TimeDialog(initial: () -> Int, onClose: () -> Unit, allows: (Int) -> Boolean = { true }, onPick: (Int) -> Unit) {
    val h12 = hour12(LocalContext.current)
    val m = remember { initial() }
    val state = rememberTimePickerState(initialHour = m / 60, initialMinute = m % 60, is24Hour = !h12)
    AlertDialog(
        onDismissRequest = onClose,
        confirmButton = {
            TextButton(
                enabled = allows(state.hour * 60 + state.minute),
                onClick = {
                    onClose()
                    onPick(state.hour * 60 + state.minute)
                },
            ) {
                Text(stringResource(R.string.ok))
            }
        },
        dismissButton = { TextButton(onClick = onClose) { Text(stringResource(R.string.cancel)) } },
        text = {
            TimePicker(
                state,
                colors =
                    TimePickerDefaults.colors(
                        periodSelectorSelectedContainerColor = MaterialTheme.colorScheme.primaryContainer,
                        periodSelectorSelectedContentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                    ),
            )
        },
    )
}

internal fun minuteClock(min: Int, h12: Boolean): String = if (h12) hhmm12(min) else hhmm(min)

@Composable
internal fun Hint(text: String, modifier: Modifier = Modifier) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = modifier)
}
