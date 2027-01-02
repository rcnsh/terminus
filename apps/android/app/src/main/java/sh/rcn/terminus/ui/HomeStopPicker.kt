package sh.rcn.terminus.ui

import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import sh.rcn.terminus.Campus
import sh.rcn.terminus.HomeStop
import sh.rcn.terminus.Locator
import sh.rcn.terminus.R
import sh.rcn.terminus.findHomeStops
import sh.rcn.terminus.homeStops

@Composable
internal fun HomeStopField(campus: Campus, selected: String?, pick: HomePick) {
    val c = MaterialTheme.colorScheme
    val stop = remember(campus) { homeStops(campus) }.flatten().firstOrNull { it.code == selected }
    Row(
        Modifier.fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .border(1.dp, c.outline, RoundedCornerShape(16.dp))
            .clickable(role = Role.Button) { pick.searching = true }
            .padding(horizontal = 14.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Hint(stringResource(R.string.home_stop))
            StopNames(stop?.name ?: selected ?: stringResource(R.string.choose_stop), stop?.short)
        }
        Chevron(Modifier.padding(start = 4.dp))
    }
}

@Composable
internal fun HomeStopRow(campus: Campus, selected: String?, pick: HomePick) {
    val stop = remember(campus) { homeStops(campus) }.flatten().firstOrNull { it.code == selected }
    OpensRow(stringResource(R.string.your_stop), stop?.name ?: selected ?: stringResource(R.string.choose_stop)) { pick.searching = true }
}

@Composable
internal fun NearestStop(campus: Campus, pick: HomePick, modifier: Modifier = Modifier) {
    val reveal = remember { BringIntoViewRequester() }
    LaunchedEffect(pick.locating, pick.stuck) { if (pick.locating != null) reveal.bringIntoView() }
    Column(modifier.bringIntoViewRequester(reveal)) {
        if (Locator.hasForeground(LocalContext.current)) {
            TextButton(onClick = { pick.nearest(campus) }) { Text(stringResource(R.string.pick_nearest)) }
        }
        pick.locating?.let {
            Hint(it, Modifier.padding(start = 12.dp, end = 12.dp, bottom = 4.dp).semantics { liveRegion = LiveRegionMode.Polite })
        }
        if (pick.stuck) TextButton(onClick = { pick.searching = true }) { Text(stringResource(R.string.search_your_stop)) }
    }
}

@Composable
private fun StopNames(name: String, short: String?, weight: FontWeight? = null) {
    Text(name, style = MaterialTheme.typography.bodyLarge, fontWeight = weight)
    short?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun HomeStopSheet(campus: Campus, selected: String?, pick: HomePick) {
    if (!pick.searching) return
    val groups = remember(campus) { homeStops(campus) }
    var query by rememberSaveable { mutableStateOf("") }
    val found = remember(groups, query) { findHomeStops(groups, query) }
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    val list = rememberLazyListState(groups.indexOfFirst { g -> g.any { it.code == selected } }.let { if (it > 1) it else 0 })
    var shown by rememberSaveable { mutableStateOf(query) }
    LaunchedEffect(query) {
        if (query != shown) list.scrollToItem(0)
        shown = query
    }
    var closing by remember { mutableStateOf(false) }
    val close: () -> Unit = {
        closing = true
        focus.clearFocus()
        scope.launch { sheet.hide() }.invokeOnCompletion { pick.searching = false }
    }
    val choose = { code: String? ->
        if (!closing && sheet.targetValue != SheetValue.Hidden) {
            pick.stop(campus, code)
            close()
        }
    }
    ModalBottomSheet(
        onDismissRequest = { pick.searching = false },
        sheetState = sheet,
        sheetMaxWidth = Widths.sheetMax(LocalWindowDp.current).dp,
    ) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(0.94f).imePadding()) {
            Row(Modifier.padding(start = 20.dp, end = 8.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    stringResource(R.string.choose_home_stop),
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.weight(1f).semantics { heading() },
                )
                IconButton(onClick = close) { Icon(painterResource(R.drawable.ic_close), stringResource(R.string.close)) }
            }
            StopSearch(query, { focus.clearFocus() }, Modifier.padding(horizontal = 20.dp)) { query = it }
            LazyColumn(
                Modifier.weight(1f),
                state = list,
                contentPadding = PaddingValues(start = 20.dp, end = 20.dp, top = 10.dp, bottom = 24.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                item(key = "sides") { Hint(stringResource(R.string.home_stop_sides)) }
                items(found, key = { it.first().code }) { StopGroup(it, selected, choose) }
                if (found.isEmpty())
                    item(key = "none") {
                        Text(
                            stringResource(R.string.home_stop_none),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(vertical = 8.dp).semantics { liveRegion = LiveRegionMode.Polite },
                        )
                    }
                if (selected != null && query.isBlank())
                    item(key = "remove") { TextButton(onClick = { choose(null) }) { Text(stringResource(R.string.remove_home_stop)) } }
            }
        }
    }
}

@Composable
private fun StopSearch(query: String, done: () -> Unit, modifier: Modifier, onQuery: (String) -> Unit) {
    OutlinedTextField(
        value = query,
        onValueChange = onQuery,
        placeholder = { Text(stringResource(R.string.search_stops)) },
        leadingIcon = { Icon(painterResource(R.drawable.ic_search), contentDescription = null, modifier = Modifier.size(20.dp)) },
        trailingIcon =
            if (query.isEmpty()) null
            else {
                {
                    IconButton(onClick = { onQuery("") }) {
                        Icon(painterResource(R.drawable.ic_close), stringResource(R.string.clear_search), Modifier.size(20.dp))
                    }
                }
            },
        singleLine = true,
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { done() }),
        shape = RoundedCornerShape(14.dp),
        modifier = modifier.fillMaxWidth(),
    )
}

@Composable
private fun StopGroup(group: List<HomeStop>, selected: String?, choose: (String?) -> Unit) {
    Column(Modifier.fillMaxWidth().outlined(16.dp)) {
        for ((i, stop) in group.withIndex()) {
            if (i > 0) RowDivider()
            val chosen = stop.code == selected
            Row(
                Modifier.fillMaxWidth()
                    .selectable(chosen, role = Role.RadioButton) { choose(stop.code) }
                    .heightIn(min = 56.dp)
                    .padding(start = 16.dp, end = 14.dp, top = 9.dp, bottom = 9.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) { StopNames(stop.name, stop.short, FontWeight.Medium) }
                if (chosen) Tick(Modifier.padding(start = 12.dp))
            }
        }
    }
}
