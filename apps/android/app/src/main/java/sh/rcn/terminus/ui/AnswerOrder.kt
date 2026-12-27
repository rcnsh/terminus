package sh.rcn.terminus.ui

import sh.rcn.terminus.Target

internal class AnswerOrder {
    private var last = 0
    private val shown = mutableMapOf<Target, Int>()
    private val pressShown = mutableMapOf<Target, Int>()

    fun asked(): Int = ++last

    fun isOld(target: Target, ask: Int) = ask < (shown[target] ?: 0)

    fun askTakes(target: Target, ask: Int): Boolean {
        if (isOld(target, ask)) return false
        shown[target] = ask
        return true
    }

    fun pressTakes(target: Target, press: Int): Boolean {
        if (press < (pressShown[target] ?: 0)) return false
        pressShown[target] = press
        shown[target] = asked()
        return true
    }
}
