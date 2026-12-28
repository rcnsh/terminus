package sh.rcn.terminus.ui

import androidx.compose.runtime.saveable.listSaver
import kotlinx.coroutines.flow.Flow

internal enum class LineAim {
    YourStop,
    Message,
    Nowhere;

    companion object {
        fun of(running: Boolean?, failure: LineFailure?): LineAim =
            when {
                running == null && failure != null -> Message
                running == false -> Nowhere
                else -> YourStop
            }
    }
}

internal class LineScroll(private var reached: Boolean = false, private var told: Boolean = false) {
    suspend fun follow(aim: LineAim, at: () -> Int, yourStop: Flow<Int>, go: suspend (Int) -> Unit) {
        when (aim) {
            LineAim.Nowhere -> Unit
            LineAim.Message -> {
                if (told) return
                told = true
                reached = false
                go(0)
            }
            LineAim.YourStop -> {
                val movedByHand = told && at() > 0
                if (!reached && !movedByHand) reachOnce(yourStop, go)
                reached = true
            }
        }
    }

    companion object {
        val Saver = listSaver<LineScroll, Boolean>(save = { listOf(it.reached, it.told) }, restore = { LineScroll(it[0], it[1]) })
    }
}
