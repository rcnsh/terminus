package sh.rcn.terminus.ui

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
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

internal val LocalStopPage = compositionLocalOf<(String) -> Unit> { {} }

internal fun Context.openWalking(to: WalkTo): Boolean =
    try {
        startActivity(Intent(Intent.ACTION_VIEW, to.mapsUri()))
        true
    } catch (_: ActivityNotFoundException) {
        false
    } catch (_: SecurityException) {
        false
    }

internal fun walkOn(onFoot: OnFoot, to: WalkTo?, openMaps: (WalkTo) -> Boolean, openStop: (String) -> Unit) {
    if (to == null || !openMaps(to)) openStop(onFoot.stop)
}

@Composable
internal fun WalkButton(card: Card?, turn: Int) {
    val onFoot = card?.onFoot ?: return
    val ctx = LocalContext.current
    val openStop = LocalStopPage.current
    Button(
        onClick = { walkOn(onFoot, card.walkTo, ctx::openWalking, openStop) },
        modifier = Modifier.nowPart(turn).fillMaxWidth().padding(top = 14.dp).heightIn(min = 48.dp),
    ) {
        Icon(painterResource(R.drawable.ic_walk), contentDescription = null, modifier = Modifier.size(20.dp))
        Spacer(Modifier.width(8.dp))
        Text(onFoot.button, textAlign = TextAlign.Center)
    }
}
