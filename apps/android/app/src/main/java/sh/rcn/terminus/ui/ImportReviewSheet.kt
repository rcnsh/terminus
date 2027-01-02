package sh.rcn.terminus.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalBottomSheetProperties
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import sh.rcn.terminus.ImportClass
import sh.rcn.terminus.ImportGroup
import sh.rcn.terminus.ImportReview
import sh.rcn.terminus.R

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ImportReviewSheet(review: ImportReview, onConfirm: () -> Unit, onCancel: () -> Unit) {
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val scope = rememberCoroutineScope()
    val list = rememberLazyListState()
    LaunchedEffect(review.preview) { list.scrollToItem(0) }
    ModalBottomSheet(
        onDismissRequest = onCancel,
        sheetState = sheet,
        sheetMaxWidth = Widths.sheetMax(LocalWindowDp.current).dp,
        sheetGesturesEnabled = !review.saving,
        properties = ModalBottomSheetProperties(shouldDismissOnBackPress = !review.saving, shouldDismissOnClickOutside = !review.saving),
    ) {
        LazyColumn(Modifier.fillMaxWidth().weight(1f, fill = false), list, PaddingValues(start = 20.dp, end = 20.dp, bottom = 16.dp)) {
            item { Text(review.preview.title, style = MaterialTheme.typography.titleLarge, modifier = Modifier.semantics { heading() }) }
            review.preview.groups.forEach { group(it) }
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        Column(Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, top = 12.dp, bottom = 16.dp)) {
            ErrorLine(review.error, Modifier.padding(bottom = 12.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                val each = Modifier.weight(1f).heightIn(min = 48.dp)
                LineButton(
                    onClick = { scope.launch { sheet.hide() }.invokeOnCompletion { if (!sheet.isVisible) onCancel() } },
                    modifier = each,
                    enabled = !review.saving,
                ) {
                    Text(stringResource(R.string.cancel))
                }
                Button(onClick = onConfirm, modifier = each, enabled = !review.saving) {
                    Text(if (review.saving) stringResource(R.string.saving) else review.preview.action)
                }
            }
        }
    }
}

private fun LazyListScope.group(group: ImportGroup) {
    item {
        Column(Modifier.padding(top = 18.dp, bottom = 4.dp)) {
            val c = MaterialTheme.colorScheme
            Text(
                group.title,
                style = MaterialTheme.typography.titleSmall,
                color = if (group.kind == "removed") c.error else c.onSurface,
                modifier = Modifier.semantics { heading() },
            )
            if (group.classes.isEmpty() && group.text != null) Hint(group.text)
        }
    }
    itemsIndexed(group.classes) { i, row ->
        if (i > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        ClassLine(row)
    }
}

@Composable
private fun ClassLine(row: ImportClass) {
    Column(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}.padding(vertical = 8.dp)) {
        Text(row.name, style = MaterialTheme.typography.bodyLarge)
        Hint(row.where)
        if (row.note != null) Hint(row.note)
    }
}
