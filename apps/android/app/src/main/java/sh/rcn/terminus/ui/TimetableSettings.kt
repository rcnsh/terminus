package sh.rcn.terminus.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import sh.rcn.terminus.ProfileDoc
import sh.rcn.terminus.R
import sh.rcn.terminus.Unplaced
import sh.rcn.terminus.dayShort
import sh.rcn.terminus.hour12

@Composable
internal fun FoldChevron(open: Boolean) {
    val turn by animateFloatAsState(if (open) 90f else 0f, label = "chevron")
    Chevron(Modifier.rotate(turn))
}

@Composable
internal fun NusmodsImport(profile: ProfileDoc, state: AccountState, account: AccountViewModel) {
    var shared by rememberSaveable { mutableStateOf(state.sharedLink) }
    var link by rememberSaveable { mutableStateOf(state.sharedLink ?: profile.share.orEmpty()) }
    if (shared != state.sharedLink) {
        shared = state.sharedLink
        link = state.sharedLink ?: profile.share.orEmpty()
    }
    var changing by rememberSaveable { mutableStateOf(false) }
    val result = state.imported
    var seen by remember { mutableStateOf(result) }
    var landed by remember { mutableStateOf(false) }
    LaunchedEffect(result) {
        if (result === seen) return@LaunchedEffect
        seen = result
        landed = result != null
        if (landed) {
            changing = false
            link = profile.share.orEmpty()
        }
    }
    val saved = state.hasImport
    val open = state.importOpen(changing)
    Column {
        if (saved)
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(start = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    state.term ?: stringResource(R.string.heading_from_nusmods),
                    style = MaterialTheme.typography.titleSmall,
                    modifier = Modifier.weight(1f),
                )
                if (!state.savingImport && !state.needsReimport)
                    TextButton(
                        onClick = {
                            if (open) {
                                account.cancelImport()
                                changing = false
                                link = profile.share.orEmpty()
                                account.clearImportError()
                                account.dismissShared()
                            } else changing = true
                        }
                    ) {
                        Text(stringResource(if (open) R.string.cancel else R.string.change_nusmods_link))
                    }
            }
        AnimatedVisibility(open, enter = unfold, exit = foldAway) {
            Column(Modifier.outOfReach(!open)) {
                Group(if (saved) null else stringResource(R.string.heading_from_nusmods), stringResource(R.string.nusmods_hint)) {
                    Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            LinkField(state, link, Modifier.weight(1f)) {
                                account.cancelImport()
                                link = it
                                changing = true
                                account.clearImportError()
                            }
                            InkButton(
                                stringResource(if (state.importing) R.string.importing else R.string.import_action),
                                { account.import(link) },
                                Modifier.padding(start = 8.dp, top = 6.dp),
                                enabled = link.isNotBlank() && !state.importing,
                            )
                        }
                        ErrorLine(state.importError, Modifier.padding(top = 8.dp))
                    }
                }
            }
        }
        if (state.imported != null)
            Column(Modifier.padding(horizontal = 4.dp)) {
                if (landed)
                    Text(
                        importedText(state.imported),
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    )
                ImportNotices(state.imported)
            }
    }
}

@Composable
internal fun PendingVenues(state: AccountState, account: AccountViewModel) {
    val rows = state.unplaced
    if (rows.isEmpty() || state.importing) return
    val c = MaterialTheme.colorScheme
    var open by rememberSaveable { mutableStateOf(false) }
    var picking by rememberSaveable { mutableStateOf<String?>(null) }
    val said = stringResource(if (open) R.string.a11y_expanded else R.string.a11y_collapsed)
    Group(null) {
        Row(
            Modifier.fillMaxWidth()
                .background(c.primaryContainer)
                .clickable(role = Role.Button) { open = !open }
                .semantics { stateDescription = said }
                .heightIn(min = 60.dp)
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(painterResource(R.drawable.ic_pin), contentDescription = null, tint = c.primary, modifier = Modifier.size(22.dp))
            Spacer(Modifier.width(12.dp))
            Text(
                unplacedCount(rows.size),
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                color = c.onPrimaryContainer,
                modifier = Modifier.weight(1f),
            )
            FoldChevron(open)
        }
        AnimatedVisibility(open, enter = unfold, exit = foldAway) {
            Column(Modifier.outOfReach(!open)) {
                rows.forEachIndexed { i, u ->
                    key(u) {
                        if (i > 0) RowDivider()
                        val id = "${u.module}|${u.venue}|${u.day}|${u.arriveByMin}|${u.endMin}"
                        val only = rows.size == 1
                        PendingVenue(u, state, account, expanded = only || picking == id, fixed = only) {
                            picking = if (picking == id) null else id
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun unplacedWhen(u: Unplaced, h12: Boolean) =
    listOfNotNull(
            "${dayShort(u.day)} ${minuteClock(u.arriveByMin, h12)}",
            if (u.offCampus) stringResource(R.string.off_campus_venue) else null,
        )
        .joinToString(" · ")

@Composable
private fun PendingVenue(
    u: Unplaced,
    state: AccountState,
    account: AccountViewModel,
    expanded: Boolean,
    fixed: Boolean,
    onToggle: () -> Unit,
) {
    val h12 = hour12(LocalContext.current)
    val said = stringResource(if (expanded) R.string.a11y_expanded else R.string.a11y_collapsed)
    val press = if (fixed) Modifier else Modifier.clickable(role = Role.Button, onClick = onToggle).semantics { stateDescription = said }
    Row(Modifier.fillMaxWidth().then(press).padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text("${u.module} · ${u.venue}", style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold)
            Hint(unplacedWhen(u, h12))
        }
        if (!fixed) FoldChevron(expanded)
    }
    AnimatedVisibility(expanded, enter = unfold, exit = foldAway) {
        Column(Modifier.outOfReach(!expanded).padding(start = 16.dp, end = 16.dp, bottom = 12.dp)) {
            WherePicker(stringResource(R.string.choose_stop), state.campus?.destinations.orEmpty(), null) { d ->
                if (d != null) account.place(u, if (d.kind == "landmark") d.code else d.stopCode)
            }
            TextButton(onClick = { account.skip(u) }) { Text(stringResource(R.string.skip_class)) }
            Hint(stringResource(R.string.skip_class_hint), Modifier.padding(horizontal = 12.dp))
        }
    }
}

@Composable
internal fun SkippedClasses(profile: ProfileDoc, state: AccountState, account: AccountViewModel) {
    val rows = profile.skipped
    if (rows.isEmpty() || state.importing) return
    val h12 = hour12(LocalContext.current)
    var open by rememberSaveable { mutableStateOf(false) }
    val said = stringResource(if (open) R.string.a11y_expanded else R.string.a11y_collapsed)
    Column {
        Row(
            Modifier.fillMaxWidth()
                .clickable(role = Role.Button) { open = !open }
                .semantics { stateDescription = said }
                .heightIn(min = 48.dp)
                .padding(start = 4.dp, end = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                stringResource(R.string.skipped_classes),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.weight(1f),
            )
            FoldChevron(open)
        }
        AnimatedVisibility(open, enter = unfold, exit = foldAway) {
            Column(Modifier.outOfReach(!open)) {
                Group(null) {
                    rows.forEachIndexed { i, u ->
                        key(u) {
                            if (i > 0) RowDivider()
                            Row(
                                Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text("${u.module} · ${u.venue}", style = MaterialTheme.typography.bodyLarge)
                                    Hint(unplacedWhen(u, h12))
                                }
                                val restores = stringResource(R.string.a11y_restore_class, u.module)
                                TextButton(onClick = { account.restoreSkipped(u) }) {
                                    Text(stringResource(R.string.restore), Modifier.semantics { contentDescription = restores })
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
