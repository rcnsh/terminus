package sh.rcn.terminus.ui

internal class FakePrompt(override val sdk: Int, var wontShow: Boolean = false, override var knownBlocked: Boolean = false) : PromptHost {
    var granted = false
    var onAnswered: () -> Unit = {}
    var launched = 0
    var refusals = 0
    val ask = PermissionAsk(this)

    override fun allowed() = granted

    override fun explains() = !granted && !wontShow && refusals == 1

    override fun launch() {
        launched++
        if (!wontShow || sdk < 36) ask.paused()
        if (wontShow) answer()
    }

    fun closedWithBack() = answer()

    fun refused() {
        refusals++
        wontShow = refusals > 1
        answer()
    }

    fun given() {
        granted = true
        answer()
    }

    private fun answer() {
        ask.answered()
        onAnswered()
        ask.recheck()
    }
}
