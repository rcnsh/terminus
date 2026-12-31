package sh.rcn.terminus.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import sh.rcn.terminus.Destination
import sh.rcn.terminus.R
import sh.rcn.terminus.hour12

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ChooseStopSheet(choosing: Choosing, destinations: List<Destination>, onPick: (String) -> Unit, onClose: () -> Unit) {
    val row = choosing.row
    ModalBottomSheet(
        onDismissRequest = onClose,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        sheetMaxWidth = Widths.sheetMax(LocalWindowDp.current).dp,
    ) {
        Column(
            Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, bottom = 20.dp)
        ) {
            Text("${row.module} · ${row.venue}", style = MaterialTheme.typography.titleLarge, modifier = Modifier.semantics { heading() })
            Hint(unplacedWhen(row, hour12(LocalContext.current)), Modifier.padding(top = 2.dp, bottom = 12.dp))
            if (choosing.saving) {
                val said = stringResource(R.string.saving)
                LinearProgressIndicator(Modifier.fillMaxWidth().padding(bottom = 12.dp).semantics { contentDescription = said })
            }
            ErrorLine(choosing.error, Modifier.padding(bottom = 12.dp))
            WherePicker(stringResource(R.string.choose_stop), destinations, null, enabled = !choosing.saving) { d ->
                if (d != null && !choosing.saving) onPick(if (d.kind == "landmark") d.code else d.stopCode)
            }
        }
    }
}
