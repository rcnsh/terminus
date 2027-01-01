package sh.rcn.terminus.ui

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import sh.rcn.terminus.R

internal fun plateName() = TextStyle(fontWeight = FontWeight.Bold, fontSize = 15.sp)

@Composable
internal fun StopPlate(
    name: String,
    onName: Modifier = Modifier,
    opens: Boolean = false,
    trailing: @Composable RowScope.() -> Unit = {},
) {
    val c = MaterialTheme.colorScheme
    val style = plateName().copy(color = c.onSurface)
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val line = remember(style, density) { with(density) { measurer.measure("Ag", style).size.height.toDp() } }
    val band = maxOf(38.dp, line + 12.dp)
    val top = (band - line) / 2
    val middle = with(density) { (band / 2).roundToPx() }
    val chevron =
        mapOf(
            CHEVRON to
                InlineTextContent(Placeholder(0.8.em, 1.2.em, PlaceholderVerticalAlign.TextCenter)) {
                    Icon(
                        painterResource(R.drawable.ic_chevron),
                        contentDescription = null,
                        tint = c.onSurfaceVariant,
                        modifier = Modifier.requiredSize(with(density) { (style.fontSize * 1.2f).toDp() }),
                    )
                }
        )
    Row(
        Modifier.fillMaxWidth()
            .background(c.secondaryContainer)
            .drawBehind {
                drawLine(c.outlineVariant, Offset(0f, size.height - 0.5f), Offset(size.width, size.height - 0.5f), 1.dp.toPx())
            }
            .padding(end = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(
            Modifier.weight(1f).alignBy { middle }.then(onName).padding(start = 14.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Box(Modifier.height(band), contentAlignment = Alignment.Center) {
                Icon(
                    painterResource(R.drawable.ic_bus),
                    contentDescription = null,
                    tint = c.primary,
                    modifier = Modifier.size(16.dp),
                )
            }
            Text(
                buildAnnotatedString {
                    append(name)
                    if (opens) {
                        append('\u00a0')
                        appendInlineContent(CHEVRON)
                    }
                },
                style = style,
                inlineContent = chevron,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).clearAndSetSemantics { text = AnnotatedString(name) }.padding(top = top, bottom = top),
            )
        }
        Row(
            Modifier.heightIn(min = band).alignBy { it.measuredHeight / 2 },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            CompositionLocalProvider(LocalContentColor provides c.onSurfaceVariant) { trailing() }
        }
    }
}

private const val CHEVRON = "chevron"

@Composable
internal fun StopSign(
    name: String,
    modifier: Modifier = Modifier,
    plate: Modifier = Modifier,
    opens: Boolean = false,
    trailing: @Composable RowScope.() -> Unit = {},
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(modifier.outlined(14.dp)) {
        StopPlate(name, onName = plate, opens = opens, trailing = trailing)
        content()
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ServiceBadges(services: List<String>, colors: Map<String, Long>, modifier: Modifier = Modifier) {
    FlowRow(modifier, horizontalArrangement = Arrangement.spacedBy(5.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
        for (svc in services) BusBadge(svc, colors[svc] ?: 0xFF8A939C, 12.sp)
    }
}

@Composable
internal fun ChoiceTile(
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit,
) {
    val c = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(16.dp)
    val press = remember { MutableInteractionSource() }
    val chosen by
        animateFloatAsState(
            if (selected) 1f else 0f,
            tween(SetupMotion.Inside.TILE_MS, easing = SetupMotion.Ease),
            label = "chosen",
        )
    val tick = animateFloatAsState(if (selected) 1f else 0f, tween(SetupMotion.Inside.TICK_MS, easing = SetupMotion.Out), label = "tick")
    val ticked =
        animateFloatAsState(
            if (selected) 1f else 0f,
            tween(SetupMotion.Inside.TICK_FADE_MS, easing = SetupMotion.Ease),
            label = "ticked",
        )
    val hasTick by remember { derivedStateOf { ticked.value > 0f } }
    Box(
        modifier
            .pressed(press)
            .heightIn(min = 64.dp)
            .clip(shape)
            .background(c.primaryContainer.copy(alpha = c.primaryContainer.alpha * chosen))
            .border(1.dp + 1.dp * chosen, lerp(c.outlineVariant, c.primary, chosen), shape)
            .selectable(
                selected,
                interactionSource = press,
                indication = LocalIndication.current,
                role = Role.RadioButton,
                onClick = onClick,
            )
            .padding(horizontal = TILE_SIDES, vertical = 11.dp)
    ) {
        Column(Modifier.padding(end = TICK_ROOM), content = content)
        if (selected || hasTick) {
            Tick(
                Modifier.align(Alignment.TopEnd).graphicsLayer {
                    alpha = ticked.value
                    val grown = SetupMotion.Inside.TICK_FROM + (1f - SetupMotion.Inside.TICK_FROM) * tick.value
                    scaleX = grown
                    scaleY = grown
                }
            )
        }
    }
}

@Composable
internal fun Tick(modifier: Modifier = Modifier) {
    val c = MaterialTheme.colorScheme
    Box(modifier.size(20.dp).background(c.primary, CircleShape), contentAlignment = Alignment.Center) {
        Icon(painterResource(R.drawable.ic_check), contentDescription = null, tint = c.onPrimary, modifier = Modifier.size(13.dp))
    }
}

@Composable
internal fun LinkTile(onClick: (() -> Unit)?, modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Column(
        modifier
            .outlined(18.dp)
            .then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier)
            .padding(14.dp),
        content = content,
    )
}

@Composable
internal fun Modifier.outlined(radius: Dp): Modifier {
    val shape = RoundedCornerShape(radius)
    return clip(shape).background(MaterialTheme.colorScheme.surface).border(1.dp, MaterialTheme.colorScheme.outlineVariant, shape)
}

@Composable
internal fun <T> TwoColumns(
    items: List<T>,
    modifier: Modifier = Modifier,
    gap: Dp = TILE_GAP,
    columns: Int = 2,
    cell: @Composable (T, Modifier) -> Unit,
) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(gap)) {
        for (row in items.chunked(columns)) {
            Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(gap)) {
                for (item in row) cell(item, Modifier.weight(1f).fillMaxHeight())
                if (row.size < columns) Spacer(Modifier.weight(1f))
            }
        }
    }
}

@Composable
internal fun Label(text: String, modifier: Modifier = Modifier, color: Color = MaterialTheme.colorScheme.onSurfaceVariant) {
    Text(
        text.uppercase(),
        style = MaterialTheme.typography.labelMedium,
        fontWeight = FontWeight.Bold,
        letterSpacing = 0.8.sp,
        color = color,
        modifier =
            modifier.semantics {
                heading()
                contentDescription = text
            },
    )
}
