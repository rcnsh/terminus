package sh.rcn.terminus.ui

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import sh.rcn.terminus.BuildConfig
import sh.rcn.terminus.R

val BrandLight =
    lightColorScheme(
        primary = Color(0xFFC2410C),
        onPrimary = Color.White,
        primaryContainer = Color(0xFFFFF1E6),
        onPrimaryContainer = Color(0xFF7C2D12),
        secondary = Color(0xFF6B6560),
        onSecondary = Color.White,
        secondaryContainer = Color(0xFFF5F4F2),
        onSecondaryContainer = Color(0xFF1C1917),
        tertiary = Color(0xFF92400E),
        onTertiary = Color.White,
        error = Color(0xFFB91C1C),
        onError = Color.White,
        background = Color(0xFFFAFAF9),
        onBackground = Color(0xFF1C1917),
        surface = Color(0xFFFFFFFF),
        onSurface = Color(0xFF1C1917),
        surfaceVariant = Color(0xFFEFEDEA),
        onSurfaceVariant = Color(0xFF6B6560),
        surfaceContainerHighest = Color(0xFFF5F4F2),
        surfaceContainerHigh = Color(0xFFF5F4F2),
        surfaceContainer = Color(0xFFFFFFFF),
        surfaceContainerLow = Color(0xFFFFFFFF),
        outline = Color(0xFF8A847E),
        outlineVariant = Color(0xFFE7E5E2),
        inverseSurface = Color(0xFF1C1917),
        inverseOnSurface = Color(0xFFF2EFEB),
        inversePrimary = Color(0xFFFB923C),
    )

val BrandDark =
    darkColorScheme(
        primary = Color(0xFFFB923C),
        onPrimary = Color(0xFF1C1917),
        primaryContainer = Color(0xFF2A1A0E),
        onPrimaryContainer = Color(0xFFFED7AA),
        secondary = Color(0xFFA39D97),
        onSecondary = Color(0xFF1C1917),
        secondaryContainer = Color(0xFF2C2926),
        onSecondaryContainer = Color(0xFFF2EFEB),
        tertiary = Color(0xFFFBBF24),
        onTertiary = Color(0xFF1C1917),
        error = Color(0xFFF87171),
        onError = Color(0xFF1C1917),
        background = Color(0xFF0F0E0D),
        onBackground = Color(0xFFF2EFEB),
        surface = Color(0xFF1A1816),
        onSurface = Color(0xFFF2EFEB),
        surfaceVariant = Color(0xFF282522),
        onSurfaceVariant = Color(0xFFA39D97),
        surfaceContainerHighest = Color(0xFF211F1C),
        surfaceContainerHigh = Color(0xFF211F1C),
        surfaceContainer = Color(0xFF1A1816),
        surfaceContainerLow = Color(0xFF1A1816),
        outline = Color(0xFF6F6964),
        outlineVariant = Color(0xFF2C2926),
        inverseSurface = Color(0xFFF2EFEB),
        inverseOnSurface = Color(0xFF1C1917),
        inversePrimary = Color(0xFFC2410C),
    )

@Composable
fun Wordmark(style: TextStyle) {
    val accent = MaterialTheme.colorScheme.primary
    Text(
        buildAnnotatedString {
            append("termi")
            withStyle(SpanStyle(color = accent)) { append("nus") }
            if (BuildConfig.FLAVOR == "beta")
                withStyle(SpanStyle(color = accent, fontSize = style.fontSize * 0.45f, fontWeight = FontWeight.SemiBold)) {
                    append(" BETA")
                }
        },
        style = style.copy(fontWeight = FontWeight.Bold),
    )
}

internal class MarkParts(val pole: Float = 1f, val flag: Float = 1f, val dot: Float = 1f)

@Composable
internal fun BrandMark(modifier: Modifier = Modifier, parts: () -> MarkParts = { MarkParts() }) {
    Canvas(modifier) {
        val u = size.minDimension / 64f
        val orange = Color(0xFFFB923C)
        drawRoundRect(Color(0xFF1C1917), cornerRadius = CornerRadius(15 * u))
        val built = parts()
        val dot = SetupMotion.Open.DOT_FROM + (1f - SetupMotion.Open.DOT_FROM) * built.dot
        scale(built.flag, 1f, Offset(32 * u, 18.5f * u)) {
            drawRoundRect(orange, Offset(14 * u, 14 * u), Size(36 * u, 9 * u), CornerRadius(4.5f * u))
        }
        scale(1f, built.pole, Offset(32 * u, 50 * u)) {
            drawRoundRect(orange, Offset(27.5f * u, 14 * u), Size(9 * u, 36 * u), CornerRadius(4.5f * u))
        }
        drawCircle(Color(0xFFFAFAF9), radius = 4.5f * u * dot, center = Offset(44 * u, 37 * u), alpha = built.dot)
    }
}

@Composable
fun TabHeader(modifier: Modifier = Modifier, content: @Composable RowScope.() -> Unit) {
    Row(modifier.fillMaxWidth().heightIn(min = 56.dp), verticalAlignment = Alignment.CenterVertically, content = content)
}

@Composable
internal fun BackHeader(title: String, onBack: () -> Unit) {
    TabHeader {
        IconButton(onClick = onBack, modifier = Modifier.offset(x = (-12).dp)) {
            Icon(painterResource(R.drawable.ic_back), contentDescription = stringResource(R.string.back))
        }
        val fade = tween<Float>(SetupMotion.Step.LOOK_MS, easing = SetupMotion.Ease)
        AnimatedContent(
            title,
            Modifier.offset(x = (-12).dp),
            transitionSpec = { fadeIn(fade) togetherWith fadeOut(fade) using SizeTransform(clip = false) { _, _ -> snap() } },
            label = "title",
        ) {
            Text(
                it,
                style = MaterialTheme.typography.titleLarge,
                modifier = Modifier.outOfReach(it != title).semantics { heading() },
            )
        }
    }
}

@Composable
internal fun TitleBand(title: String, phase: Phase, top: Dp, page: Boolean = false) {
    SkyBand(phase, top) {
        Column(Modifier.pullLead(LocalPull.current)) {
            PullRoom(above = 8.dp, below = 8.dp)
            TabHeader {
                Text(
                    title,
                    style = if (page) MaterialTheme.typography.titleLarge else MaterialTheme.typography.headlineMedium,
                    fontWeight = if (page) null else FontWeight.ExtraBold,
                    modifier = Modifier.semantics { heading() },
                )
            }
        }
    }
}

val GoodLight = Color(0xFF166534)
val GoodDark = Color(0xFF4ADE80)
