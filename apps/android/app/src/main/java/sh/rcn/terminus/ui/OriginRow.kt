package sh.rcn.terminus.ui

import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Card
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import sh.rcn.terminus.NextAnswer
import sh.rcn.terminus.R

internal fun hasOriginRow(refused: Boolean, card: NextAnswer?, failed: Boolean): Boolean =
    refused && (if (card != null) card.origin != null else !failed)

@Composable
internal fun OriginRow(card: NextAnswer?, modifier: Modifier, onChange: () -> Unit) {
    val text = card?.origin?.text
    val change = stringResource(R.string.change_start)
    val style = MaterialTheme.typography.bodyLarge
    Card(
        onClick = onChange,
        modifier = Modifier.fillMaxWidth().then(modifier).semantics { role = Role.Button }.outOfReach(text == null),
    ) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (text == null) return@Row Text(" ", style = style)
            Icon(painterResource(R.drawable.ic_pin), contentDescription = null, Modifier.size(20.dp))
            Spacer(Modifier.width(8.dp))
            BesideOrUnder(
                label = { Text(text, style = style) },
                value = { Text(change, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold) },
                modifier = Modifier.weight(1f),
                of = text,
            )
        }
    }
}

@Composable
internal fun LocationLine(location: LocationAsk) {
    val title = stringResource(R.string.location_title)
    val action = stringResource(if (location.blocked) R.string.open_settings else R.string.continue_)
    BesideOrUnder(
        label = { Text(title) },
        value = {
            TextButton(onClick = if (location.blocked) location.openSettings else location.ask) {
                Text(action, Modifier.clearAndSetSemantics { contentDescription = "$action, $title" })
            }
        },
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
        valueLast = true,
        of = title,
    )
}
