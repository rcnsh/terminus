package sh.rcn.terminus.ui

internal class FakeActivity {
    var questionOpen = false
}

internal class FakePrompt(
    override val sdk: Int,
    var wontShow: Boolean = false,
    override var knownBlocked: Boolean = false,
    private val showsAtOnce: Boolean = true,
    private val activity: FakeActivity = FakeActivity(),
) : PromptHost {
    var granted = false
    var onAnswered: () -> Unit = {}
    var launched = 0
    var refusals = 0
    var ask = PermissionAsk(this)
    private var waiting: Map<String, Boolean>? = null

    override fun allowed() = granted

    override fun explains() = !granted && !wontShow && refusals == 1

    override fun launch() {
        launched++
        if (activity.questionOpen) return deliver(emptyMap())
        activity.questionOpen = true
        if (if (wontShow) sdk < 36 else showsAtOnce) shows()
        if (wontShow) answer()
    }

    fun shows() = ask.paused()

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

    fun cancelled() = answer(emptyMap())

    fun goneWithoutAnswer() {
        activity.questionOpen = false
    }

    fun givenWhileThePageIsAway() {
        activity.questionOpen = false
        granted = true
        waiting = mapOf("permission" to true)
    }

    fun deliverWaiting() {
        waiting?.let(::deliver)
        waiting = null
    }

    private fun answer(result: Map<String, Boolean> = mapOf("permission" to granted)) {
        activity.questionOpen = false
        deliver(result)
        ask.resumed()
        ask.recheck()
    }

    private fun deliver(result: Map<String, Boolean>) {
        if (ask.answered(result)) onAnswered()
    }
}
