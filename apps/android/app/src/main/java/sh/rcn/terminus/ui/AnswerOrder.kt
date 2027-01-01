package sh.rcn.terminus.ui

internal class AnswerOrder<T> {
    private var last = 0
    private val shown = mutableMapOf<T, Int>()
    private val pressShown = mutableMapOf<T, Int>()
    private val pressLanded = mutableMapOf<T, Int>()
    private val askedAgain = mutableSetOf<T>()

    fun asked(): Int = ++last

    fun isOld(target: T, ask: Int) = ask < (shown[target] ?: 0)

    fun askTakes(target: T, ask: Int): Boolean {
        if (isOld(target, ask)) return false
        shown[target] = ask
        return true
    }

    fun pressTakes(target: T, press: Int): Boolean {
        if (crossedPress(target, press)) askedAgain += target else askedAgain -= target
        if (press < (pressShown[target] ?: 0)) return false
        pressShown[target] = press
        val landed = asked()
        pressLanded[target] = landed
        shown[target] = landed
        return true
    }

    fun crossedPress(target: T, press: Int) = press < (pressLanded[target] ?: 0)

    fun asksAgain(target: T, ask: Int) = ask > (pressShown[target] ?: ask) && ask < pressLanded.getValue(target) && askedAgain.add(target)
}
