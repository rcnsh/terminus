package sh.rcn.terminus.phone

import java.util.Random
import org.junit.Assert.assertEquals
import org.junit.Test

abstract class WalkTest(private val seeds: LongRange) {
    private fun fate(r: Random) =
        when (r.nextInt(8)) {
            0 -> Fate.Cut
            1 -> Fate.Lost
            2 -> Fate.Refused
            else -> Fate.Taken
        }

    @Test
    fun theNewestPressDecidesWhicheverReplyIsLast() {
        val seen = sortedMapOf<String, String>()
        for (seed in seeds) {
            val r = Random(seed)
            val p = RealPhone()
            fun note(what: String) = seen.getOrPut(what) { "seed $seed: ${p.log}, record ${p.prefs.values["day-out"]}" }
            fun <T> List<T>.any(act: (T) -> Unit) {
                if (isNotEmpty()) act(this[r.nextInt(size)])
            }
            p.log.clear()
            repeat(22) {
                when (r.nextInt(15)) {
                    0,
                    1 -> p.screen.orEmpty().any(p::remove)
                    2 -> p.undo()
                    3 -> p.vm.state.value.nextAnswer?.card?.actions.orEmpty().any(p::press)
                    4,
                    5,
                    6 -> p.signals().any { p.answerSignal(it, fate(r)) }
                    7,
                    8,
                    9 -> p.lists().any { p.answerList(it, r.nextBoolean(), fate(r)) }
                    10 -> p.cards().firstOrNull()?.let { p.answerCard(it, fate(r)) }
                    11 -> p.polls(due = r.nextBoolean(), waiting = r.nextBoolean())
                    12 -> p.widgetAsks()
                    13 -> if (r.nextInt(3) == 0) p.notification(KEYS[r.nextInt(KEYS.size)])
                    else -> if (r.nextInt(3) == 0) p.reopen(r.nextBoolean())
                }
                p.faults().forEach(::note)
            }
            p.answerAll()
            p.polls(due = true, restart = true)
            p.answerAll()
            if (p.screen != p.srv.keys() || p.kept != p.srv.keys()) note("the last list is not the server's")
            close(p.vm)
        }
        assertEquals(seen.entries.joinToString("\n") { "${it.key}\n   ${it.value}" }, 0, seen.size)
    }
}

class WalkTest1 : WalkTest(0L until 75L)

class WalkTest2 : WalkTest(75L until 150L)

class WalkTest3 : WalkTest(150L until 225L)

class WalkTest4 : WalkTest(225L until 300L)
