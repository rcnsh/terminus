package sh.rcn.terminus.phone

import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.runtime.AbstractApplier
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.Composition
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.snapshots.Snapshot
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.L
import sh.rcn.terminus.R
import sh.rcn.terminus.ui.ComparisonPanel
import sh.rcn.terminus.ui.LocalComparison
import sh.rcn.terminus.ui.LostChoiceNotice
import sh.rcn.terminus.ui.Notice
import sh.rcn.terminus.ui.SkipNotices

class NoticeTurnsTest {
    private val key = KEYS[0]
    private val favourite = Notice("Home removed from favourites", actionLabel = "Undo")

    private class NoApplier : AbstractApplier<Any>(Any()) {
        override fun insertTopDown(index: Int, instance: Any) {}

        override fun insertBottomUp(index: Int, instance: Any) {}

        override fun remove(index: Int, count: Int) {}

        override fun move(from: Int, to: Int, count: Int) {}

        override fun onClear() {}
    }

    private inner class Screen(val p: RealPhone, val scope: CoroutineScope, private val clock: BroadcastFrameClock) {
        val notices = SnackbarHostState()

        val shown
            get() = notices.currentSnackbarData

        suspend fun settle() =
            repeat(4) {
                Net.settle()
                Snapshot.sendApplyNotifications()
                repeat(5) { yield() }
                clock.sendFrame(it * 16_000_000L)
                repeat(5) { yield() }
            }

        suspend fun skips(fate: Fate) {
            p.remove(key)
            p.answerSignal(p.signals().last(), fate)
            settle()
        }

        suspend fun losesABusChoice() {
            val compare = p.vm.state.value.answer!!.card!!.compare!!
            p.vm.choose(compare.trip!!, compare.rows.first { !it.selected })
            Net.settle()
            Net.open().single { it.path == "/api/me/step" }.reply.complete(Reply(0, "", lost = true))
            Net.settle()
            p.answerAll()
            settle()
        }
    }

    private fun screen(check: suspend Screen.() -> Unit) = runBlocking {
        val p = RealPhone()
        val clock = BroadcastFrameClock()
        val recomposer = Recomposer(coroutineContext + clock)
        val running = launch(clock, CoroutineStart.UNDISPATCHED) { recomposer.runRecomposeAndApplyChanges() }
        val owner =
            object : LifecycleOwner {
                override val lifecycle = LifecycleRegistry.createUnsafe(this).apply { currentState = Lifecycle.State.RESUMED }
            }
        val composition = Composition(NoApplier(), recomposer)
        val screen = Screen(p, this, clock)
        try {
            composition.setContent {
                CompositionLocalProvider(
                    LocalLifecycleOwner provides owner,
                    LocalComparison provides ComparisonPanel(p.vm.choice),
                ) {
                    SkipNotices(p.vm, screen.notices, onNow = true)
                    LostChoiceNotice(p.vm, screen.notices)
                }
            }
            screen.settle()
            screen.check()
        } finally {
            composition.dispose()
            recomposer.cancel()
            running.cancelAndJoin()
            close(p.vm)
        }
    }

    @Test
    fun aFailedBusChoiceOrSkipWaitsForAFavouritesUndo() {
        for (fails in listOf<suspend Screen.() -> Unit>({ losesABusChoice() }, { skips(Fate.Lost) })) screen {
            val undo = scope.async { notices.showSnackbar(favourite) }
            settle()
            fails()
            assertEquals("its Undo is still there", favourite, shown?.visuals)
            shown!!.performAction()
            settle()
            assertEquals(SnackbarResult.ActionPerformed, undo.await())
            assertTrue("then the error is said", (shown?.visuals as Notice).error)
        }
    }

    @Test
    fun aFailedBusChoiceWaitsForASkipsMessage() = screen {
        skips(Fate.Taken)
        losesABusChoice()
        assertEquals(L.s(R.string.undo), shown?.visuals?.actionLabel)
        shown!!.dismiss()
        settle()
        assertTrue((shown?.visuals as Notice).error)
    }

    @Test
    fun aFailedUndoIsSaidAtOnceAndASkipsMessageComesAfterIt() = screen {
        skips(Fate.Taken)
        shown!!.performAction()
        settle()
        assertNull("the message goes with its Undo", shown)
        p.answerSignal(p.signals().last(), Fate.Lost)
        settle()
        assertEquals(L.s(R.string.cant_put_back), shown?.visuals?.message)
        shown!!.dismiss()
        settle()
        assertNull(shown)
    }

    @Test
    fun aSkipThatFailsIsSaidBeforeAnEarlierSkipsMessageIsOver() = screen {
        skips(Fate.Taken)
        val message = shown!!.visuals.message
        p.remove(KEYS[2])
        p.answerSignal(p.signals().last(), Fate.Lost)
        settle()
        assertEquals(L.s(R.string.cant_remove), shown?.visuals?.message)
        shown!!.dismiss()
        settle()
        assertEquals("still true, so it is there again", message, shown?.visuals?.message)
    }
}
