package sh.rcn.terminus.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp
import sh.rcn.terminus.R

private const val OPEN_DATA_LICENCE = "https://datamall.lta.gov.sg/content/datamall/en/SingaporeOpenDataLicence.html"
private const val USE_POLICY = "https://nus.edu.sg/registrar/docs/info/registration-guides/aup-form.pdf"

@Composable
internal fun DataSourcesPage() {
    val ctx = LocalContext.current
    Column {
        Group(null) {
            FieldRow(stringResource(R.string.source_nus), sub = stringResource(R.string.source_nus_what)) {}
            RowDivider()
            LinkRow("LTA DataMall", { ctx.openWeb(OPEN_DATA_LICENCE) }, sub = stringResource(R.string.source_lta_what), away = true)
            RowDivider()
            LinkRow(
                "OpenStreetMap",
                { ctx.openWeb("https://www.openstreetmap.org/copyright") },
                sub = stringResource(R.string.source_osm_what),
                away = true,
            )
            RowDivider()
            LinkRow("NUSMods", { ctx.openWeb("https://nusmods.com") }, sub = stringResource(R.string.source_nusmods_what), away = true)
        }
        UsePolicy()
    }
}

@Composable
private fun UsePolicy() {
    val ctx = LocalContext.current
    val policy = stringResource(R.string.aup)
    val (before, after) = stringResource(R.string.about_aup, "\n").split("\n")
    val link =
        LinkAnnotation.Clickable("policy", TextLinkStyles(SpanStyle(textDecoration = TextDecoration.Underline))) { ctx.openWeb(USE_POLICY) }
    Text(
        buildAnnotatedString {
            append(before)
            withLink(link) { append(policy) }
            append(after)
        },
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(start = 4.dp, end = 4.dp, top = 6.dp),
    )
}
