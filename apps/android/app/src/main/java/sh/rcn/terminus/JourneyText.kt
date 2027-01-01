package sh.rcn.terminus

import androidx.annotation.StringRes

object JourneyText {
    fun leaveIn(answer: NextAnswer, journey: Journey, now: Long): String {
        if (answer.card?.phase == "waiting") return answer.leaveHeadline(now) ?: L.s(R.string.leave_now)
        val left = secondsToLeave(answer, journey, now) ?: return leaveNow(answer)
        return countdown(left, R.string.leave_in_min, R.string.leave_in_min_s, R.string.leave_in_s)
    }

    fun leaveNow(answer: NextAnswer): String = answer.card?.onFoot?.headline ?: L.s(R.string.leave_now)

    fun leaveTime(answer: NextAnswer, journey: Journey, now: Long): String? {
        val left = secondsToLeave(answer, journey, now) ?: return null
        return countdown(left, R.string.n_min, R.string.dur_min_s, R.string.dur_s)
    }

    private fun secondsToLeave(answer: NextAnswer, journey: Journey, now: Long): Long? {
        if (answer.card?.phase == "waiting") return null
        val at = answer.leaveAtMs
        if (at == null || journey.leave == null || now >= at) return null
        return (at - now) / 1000
    }

    private fun countdown(left: Long, @StringRes min: Int, @StringRes minS: Int, @StringRes s: Int): String =
        when {
            left >= 120 -> L.s(min, ((left + 30) / 60).toInt())
            left >= 60 -> L.s(minS, (left / 60).toInt(), (left % 60).toInt())
            else -> L.s(s, left.coerceAtLeast(1).toInt())
        }

    fun by(answer: NextAnswer, journey: Journey, now: Long): String? {
        if (answer.card?.phase == "waiting") return null
        val at = answer.leaveAtMs ?: return null
        if (now >= at) return null
        return journey.text.by
    }

    fun service(svc: String, paid: Boolean): String = if (paid) "$svc ($)" else svc

    fun busIn(journey: Journey, now: Long): String? {
        val left = ((journey.boardAtMs ?: return null) - now) / 1000
        if (left <= 0) return null
        return when {
            left >= 120 -> L.s(R.string.in_min, ((left + 30) / 60).toInt())
            left >= 60 -> L.s(R.string.in_min_s, (left / 60).toInt(), (left % 60).toInt())
            else -> L.s(R.string.in_s, left.toInt())
        }
    }
}
