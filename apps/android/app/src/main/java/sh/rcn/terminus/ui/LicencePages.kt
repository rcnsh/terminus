package sh.rcn.terminus.ui

import android.content.Context
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import sh.rcn.terminus.Licence
import sh.rcn.terminus.R
import sh.rcn.terminus.licenceParagraphs
import sh.rcn.terminus.licencesFrom

private fun Context.assetText(name: String): String = assets.open(name).use { it.reader().readText() }

@Composable
internal fun rememberLicences(): List<Licence> {
    val ctx = LocalContext.current
    return remember(ctx) { licencesFrom(ctx::assetText) }
}

@Composable
internal fun LicencesPage(onOpen: (Licence) -> Unit) {
    val licences = rememberLicences()
    Group(null) {
        licences.forEachIndexed { i, entry ->
            if (i > 0) RowDivider()
            LinkRow(entry.name, { onOpen(entry) }, sub = entry.licence)
        }
    }
}

@Composable
internal fun LicencePane(entry: Licence, list: LazyListState, top: Dp, bottom: Dp, back: () -> Unit) {
    val ctx = LocalContext.current
    val paragraphs by
        produceState<List<String>?>(null, ctx, entry) {
            value = withContext(Dispatchers.IO) { licenceParagraphs(ctx.assetText(entry.file)) }
        }
    Column(Modifier.fillMaxSize().padding(bottom = bottom)) {
        SkyBand(skyPhase(), top) { BackHeader(entry.name, back) }
        val text = paragraphs ?: return@Column
        SelectionContainer {
            LazyColumn(
                state = list,
                horizontalAlignment = Alignment.CenterHorizontally,
                contentPadding = PaddingValues(top = 16.dp, bottom = 32.dp),
                modifier = Modifier.fillMaxSize(),
            ) {
                item {
                    Box(Modifier.column().padding(horizontal = 16.dp).padding(bottom = 16.dp)) {
                        Group(null) {
                            LinkRow(
                                stringResource(R.string.website),
                                { ctx.openWeb(entry.url) },
                                sub = entry.url.removePrefix("https://"),
                                away = true,
                            )
                        }
                    }
                }
                items(text) {
                    Text(
                        it,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.column().fillMaxWidth().padding(horizontal = 20.dp).padding(bottom = 10.dp),
                    )
                }
            }
        }
    }
}
