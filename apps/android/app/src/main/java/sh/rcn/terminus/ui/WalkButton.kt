package sh.rcn.terminus.ui

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import androidx.annotation.DrawableRes
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import sh.rcn.terminus.Card
import sh.rcn.terminus.OnFoot
import sh.rcn.terminus.R
import sh.rcn.terminus.WalkTo

internal val LocalStopOnMap = compositionLocalOf<(String) -> Unit> { {} }

internal fun Context.openWalking(to: WalkTo): Boolean =
    try {
        startActivity(Intent(Intent.ACTION_VIEW, to.mapsUri()))
        true
    } catch (_: ActivityNotFoundException) {
        false
    } catch (_: SecurityException) {
        false
    }

internal fun Context.openWalkingOrSay(to: WalkTo) = walkOrSay(to, ::openWalking, ::sayNoBrowser)

internal fun walkOrSay(to: WalkTo, openMaps: (WalkTo) -> Boolean, say: () -> Unit) {
    if (!openMaps(to)) say()
}

internal fun walkOn(onFoot: OnFoot, to: WalkTo?, openMaps: (WalkTo) -> Boolean, showOnMap: (String) -> Unit) {
    if (to == null || !openMaps(to)) showOnMap(onFoot.stop)
}

internal fun stopOnMap(map: MapViewModel, onTab: (Tab) -> Unit): (String) -> Unit = { code ->
    map.showStop(code)
    onTab(Tab.Map)
}

@DrawableRes internal fun walkIcon(card: Card): Int = if (card.walkTo == null) R.drawable.ic_pin else R.drawable.ic_walk

@Composable
internal fun WalkButton(card: Card?, turn: Int) {
    val onFoot = card?.onFoot ?: return
    val ctx = LocalContext.current
    val showOnMap = LocalStopOnMap.current
    Button(
        onClick = { walkOn(onFoot, card.walkTo, ctx::openWalking, showOnMap) },
        modifier = Modifier.nowPart(turn).fillMaxWidth().padding(top = 14.dp).heightIn(min = 48.dp),
    ) {
        Icon(painterResource(walkIcon(card)), contentDescription = null, modifier = Modifier.size(20.dp))
        Spacer(Modifier.width(8.dp))
        Text(onFoot.button, textAlign = TextAlign.Center)
    }
}
