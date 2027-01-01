package sh.rcn.terminus.ui

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import sh.rcn.terminus.DeviceKind
import sh.rcn.terminus.R

@Composable
internal fun Group(title: String?, hint: String? = null, content: @Composable ColumnScope.() -> Unit) {
    Column {
        title?.let { Label(it, Modifier.padding(start = 4.dp, bottom = 8.dp)) }
        Card(
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(content = content)
        }
        hint?.let { Hint(it, Modifier.padding(start = 4.dp, end = 4.dp, top = 6.dp)) }
    }
}

@Composable
internal fun Groups(content: @Composable ColumnScope.() -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(20.dp), modifier = Modifier.padding(top = 16.dp), content = content)
}

@Composable
internal fun FieldRow(label: String, modifier: Modifier = Modifier, sub: String? = null, control: @Composable () -> Unit) {
    Row(
        modifier.fillMaxWidth().heightIn(min = 52.dp).padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(label, style = MaterialTheme.typography.bodyLarge)
            sub?.let { Hint(it) }
        }
        Spacer(Modifier.width(12.dp))
        control()
    }
}

@Composable
internal fun ToggleFieldRow(label: String, on: Boolean, sub: String? = null, onChange: (Boolean) -> Unit) {
    FieldRow(label, Modifier.toggleable(value = on, role = Role.Switch, onValueChange = onChange), sub = sub) {
        Switch(checked = on, onCheckedChange = null)
    }
}

@Composable internal fun RowDivider() = HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

@Composable
internal fun <T> Pills(options: List<Pair<T, String>>, selected: T, onSelect: (T) -> Unit, modifier: Modifier = Modifier) {
    val c = MaterialTheme.colorScheme
    val chosen = if (c.background.luminance() < 0.5f) c.onSurface.copy(alpha = 0.14f).compositeOver(c.surface) else c.surface
    val round = RoundedCornerShape(20.dp)
    val style = MaterialTheme.typography.labelLarge
    val measurer = rememberTextMeasurer()
    val sides = with(LocalDensity.current) { 2 * 8.dp.roundToPx() }
    val widest =
        choiceWidths(options.map { it.second }) { text, weight ->
            measurer.measure(text, style.copy(fontWeight = weight)).size.width + sides
        }
    SharedOrStacked(
        widest,
        modifier.fillMaxWidth().clip(RoundedCornerShape(23.dp)).background(c.surfaceContainerHighest).padding(3.dp).selectableGroup(),
    ) {
        for ((value, text) in options) {
            val on = value == selected
            Box(
                Modifier.heightIn(min = 40.dp)
                    .then(if (on) Modifier.shadow(1.dp, round) else Modifier)
                    .clip(round)
                    .background(if (on) chosen else Color.Transparent)
                    .selectable(on, role = Role.RadioButton) { onSelect(value) },
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text,
                    style = style,
                    fontWeight = if (on) CHOSEN_WEIGHT else FontWeight.Normal,
                    color = if (on) c.onSurface else c.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.padding(horizontal = 8.dp),
                )
            }
        }
    }
}

@Composable
internal fun LineButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    contentPadding: PaddingValues = ButtonDefaults.ContentPadding,
    interactionSource: MutableInteractionSource? = null,
    content: @Composable RowScope.() -> Unit,
) {
    val c = MaterialTheme.colorScheme
    OutlinedButton(
        onClick = onClick,
        modifier = modifier,
        enabled = enabled,
        colors = ButtonDefaults.outlinedButtonColors(contentColor = c.onSurface),
        border = BorderStroke(1.dp, if (enabled) c.outline else c.outlineVariant),
        contentPadding = contentPadding,
        interactionSource = interactionSource,
        content = content,
    )
}

@Composable
internal fun InkButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    icon: Int? = null,
) {
    val c = MaterialTheme.colorScheme
    Button(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier,
        colors =
            ButtonDefaults.buttonColors(
                containerColor = c.onSurface,
                contentColor = c.background,
                disabledContainerColor = c.onSurface.copy(alpha = 0.3f),
                disabledContentColor = c.background,
            ),
    ) {
        icon?.let { Icon(painterResource(it), contentDescription = null, Modifier.padding(end = 8.dp).size(18.dp)) }
        Text(text)
    }
}

@Composable
internal fun ClickRow(onClick: () -> Unit, content: @Composable RowScope.() -> Unit) {
    Row(
        Modifier.fillMaxWidth()
            .clickable(role = Role.Button, onClick = onClick)
            .heightIn(min = 52.dp)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        content = content,
    )
}

@Composable
internal fun AddRow(text: String, onClick: () -> Unit) {
    val c = MaterialTheme.colorScheme
    ClickRow(onClick) {
        Box(Modifier.size(24.dp).background(c.surfaceContainerHighest, CircleShape), contentAlignment = Alignment.Center) {
            Text("+", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
        }
        Spacer(Modifier.width(12.dp))
        Text(text, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
    }
}

@Composable
internal fun RemoveButton(onClick: () -> Unit) {
    TextButton(onClick = onClick, colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.onSurfaceVariant)) {
        Text(stringResource(R.string.remove))
    }
}

@Composable
internal fun LinkRow(title: String, onClick: () -> Unit, sub: String? = null, away: Boolean = false, color: Color = Color.Unspecified) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    ClickRow(onClick) {
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, color = color)
            sub?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = muted) }
        }
        Icon(
            painterResource(if (away) R.drawable.ic_open else R.drawable.ic_chevron),
            contentDescription = null,
            tint = muted,
            modifier = Modifier.size(20.dp),
        )
    }
}

@Composable
internal fun Chevron(modifier: Modifier = Modifier) {
    Icon(
        painterResource(R.drawable.ic_chevron),
        contentDescription = null,
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = modifier.size(20.dp),
    )
}

@Composable
internal fun OpensRow(label: String, value: String, sub: String? = null, role: Role = Role.Button, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth()
            .clickable(role = role, onClick = onClick)
            .heightIn(min = 52.dp)
            .padding(start = 16.dp, end = 12.dp, top = 10.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        LabelledValue(label, value, Modifier.weight(1f), sub = sub, style = MaterialTheme.typography.bodyLarge)
        Chevron(Modifier.padding(start = 4.dp))
    }
}

@Composable
internal fun <T> ValueRow(
    label: String,
    options: List<Pair<T, String>>,
    selected: T?,
    onSelect: (T?) -> Unit,
    sub: String? = null,
    blank: String? = null,
    headings: Map<Int, String> = emptyMap(),
) {
    var open by rememberSaveable { mutableStateOf(false) }
    val shown = options.firstOrNull { it.first == selected }?.second ?: blank.orEmpty()
    val pick = { v: T? ->
        onSelect(v)
        open = false
    }
    Box {
        OpensRow(label, shown, sub, Role.DropdownList) { open = true }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }, modifier = Modifier.heightIn(max = 420.dp)) {
            if (blank != null) DropdownMenuItem(text = { Text(blank) }, onClick = { pick(null) })
            for ((i, option) in options.withIndex()) {
                headings[i]?.let { Label(it, Modifier.padding(start = 12.dp, end = 12.dp, top = 12.dp, bottom = 4.dp)) }
                val (value, text) = option
                DropdownMenuItem(text = { Text(text) }, onClick = { pick(value) })
            }
        }
    }
}

@Composable
internal fun ConfirmDialog(title: String, text: String, confirm: String, onDismiss: () -> Unit, onConfirm: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = { Text(text) },
        confirmButton = { TextButton(onClick = onConfirm) { Text(confirm) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) } },
    )
}

internal fun Context.openWeb(url: String) {
    try {
        startActivity(Intent(Intent.ACTION_VIEW, url.toUri()))
    } catch (_: android.content.ActivityNotFoundException) {
        sayNoBrowser()
    }
}

internal fun Context.sayNoBrowser() =
    android.widget.Toast.makeText(this, sh.rcn.terminus.L.s(DeviceKind.word(R.string.no_browser)), android.widget.Toast.LENGTH_SHORT).show()

internal fun Context.openEmail(address: String) {
    try {
        startActivity(Intent(Intent.ACTION_SENDTO, "mailto:$address".toUri()))
    } catch (_: android.content.ActivityNotFoundException) {
        getSystemService(android.content.ClipboardManager::class.java)
            ?.setPrimaryClip(android.content.ClipData.newPlainText("terminus", address))
        if (android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.TIRAMISU) {
            android.widget.Toast.makeText(this, sh.rcn.terminus.L.s(R.string.email_copied), android.widget.Toast.LENGTH_SHORT).show()
        }
    }
}

internal fun Context.openUpdate() {
    if (installedFromPlay(this)) {
        val market = Intent(Intent.ACTION_VIEW, "market://details?id=$packageName".toUri())
        if (runCatching { startActivity(market) }.isSuccess) return
        openWeb("https://play.google.com/store/apps/details?id=$packageName")
    } else {
        openWeb("${sh.rcn.terminus.BuildConfig.SITE}/download/android?abi=${android.os.Build.SUPPORTED_ABIS.firstOrNull().orEmpty()}")
    }
}

internal fun Context.openAppSettings() =
    startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))

internal fun Context.openNotificationSettings(channel: String?) {
    val intent =
        if (channel == null) Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
        else Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_CHANNEL_ID, channel)
    try {
        startActivity(intent.putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
    } catch (_: android.content.ActivityNotFoundException) {
        openAppSettings()
    }
}
