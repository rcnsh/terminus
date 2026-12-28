package sh.rcn.terminus.ui

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.Easing
import androidx.compose.runtime.MonotonicFrameClock
import androidx.compose.ui.MotionDurationScale
import kotlin.math.PI
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class SetupMotionTest {
    private val out = CubicBezierEasing(0.23f, 1f, 0.32f, 1f)
    private val inOut = CubicBezierEasing(0.77f, 0f, 0.175f, 1f)
    private val drawer = CubicBezierEasing(0.32f, 0.72f, 0f, 1f)
    private val ease = CubicBezierEasing(0.25f, 0.1f, 0.25f, 1f)

    private fun row(piece: Piece) = listOf(piece.lasts, piece.starts, piece.gap, piece.curve)

    private fun row(lasts: Int, starts: Int = 0, gap: Int = 0, curve: Easing = out) = listOf(lasts, starts, gap, curve)

    @Test
    fun aPieceWaitsForItsTurnThenMovesForAsLongAsItLasts() {
        val blocks = Piece(420, starts = 270, gap = 45, curve = out)
        assertEquals(0f, blocks.at(0f))
        assertEquals(0f, blocks.at(270f))
        assertTrue(blocks.at(271f) > 0f)
        assertTrue(blocks.at(689f) < 1f)
        assertEquals(1f, blocks.at(690f))
        assertEquals("the third block starts two gaps later", 0f, blocks.at(360f, turn = 2))
        assertTrue(blocks.at(361f, turn = 2) > 0f)
        assertEquals(1f, blocks.at(780f, turn = 2))
        assertEquals(780, blocks.ends(turns = 3))
        assertEquals("at rest", 1f, blocks.at(MotionClock.REST, turn = 6))
    }

    @Test
    fun aPieceFollowsItsCurve() {
        val half = Piece(100, curve = inOut).at(50f)
        assertEquals(inOut.transform(0.5f), half)
        assertTrue("out is nearly there halfway", Piece(100).at(50f) > 0.9f)
        assertTrue("in-out has barely left a fifth of the way in", Piece(100, curve = inOut).at(20f) < 0.05f)
    }

    @Test
    fun theFirstLaunchKeepsTheSharedNumbers() {
        val o = SetupMotion.Open
        assertEquals(row(220), row(o.tile))
        assertEquals(row(320, starts = 140), row(o.pole))
        assertEquals(row(320, starts = 360), row(o.flag))
        assertEquals(row(220, starts = 600), row(o.dot))
        assertEquals(row(520, starts = 800, curve = inOut), row(o.climb))
        assertEquals(row(520, starts = 900, gap = 18, curve = inOut), row(o.stripes))
        assertEquals(row(400, starts = 1_240), row(o.wordmark))
        assertEquals(row(400, starts = 1_300), row(o.tagline))
        assertEquals(row(400, starts = 1_360), row(o.badges))
        assertEquals(row(400, starts = 1_410), row(o.start))
        assertEquals(row(300, starts = 1_410), row(o.language))
        assertEquals(row(400, starts = 1_450), row(o.signIn))
        assertEquals(row(400, starts = 1_490), row(o.links))
        assertEquals(1_890, Move.Open().lasts)
        assertTrue("buttons work once they can be seen", o.start.at(o.BUTTONS_WORK_MS) > 0.5f)
    }

    @Test
    fun theLogoStartsLargeAndSettlesAtItsOwnSize() {
        assertEquals(0.95f * 1.25f, SetupMotion.Open.markScale(0f), 0.001f)
        assertEquals(1.25f, SetupMotion.Open.markScale(800f), 0.001f)
        assertEquals(1f, SetupMotion.Open.markScale(MotionClock.REST), 0.001f)
    }

    @Test
    fun aTapEndsTheOpeningButNoOtherMove() {
        val moves = Moves()
        moves.start(Move.Open())
        assertTrue(moves.opening)
        moves.endOpening()
        assertFalse(moves.opening)
        assertNull(moves.move)
        val enter = Move.Enter(Showing.Welcome)
        moves.start(enter)
        assertFalse(moves.opening)
        moves.endOpening()
        assertSame(enter, moves.move)
    }

    @Test
    fun welcomeToSetupKeepsTheSharedNumbers() {
        val e = SetupMotion.Enter
        assertEquals(row(360, gap = 12, curve = inOut), row(e.stripes))
        assertEquals(row(180), row(e.mark))
        assertEquals(listOf(40f, 0.95f), listOf(e.MARK_SLIDE, e.MARK_SHRINK))
        assertEquals(row(140), row(e.language))
        assertEquals(row(200), row(e.words))
        assertEquals(48f, e.WORDS_SLIDE)
        assertEquals(row(460, starts = 180), row(e.track))
        assertEquals(row(260, starts = 180), row(e.marker))
        assertEquals(row(260, starts = 300, gap = 80), row(e.stops))
        assertEquals(0.6f, e.STOP_FROM)
        assertEquals(row(220, starts = 220, gap = 80), row(e.names))
        assertEquals(row(220, starts = 320), row(e.skip))
        assertEquals(row(420, starts = 270, gap = 45), row(e.blocks))
        assertEquals(56f, e.BLOCK_SLIDE)
        assertEquals(row(380, starts = 320), row(e.buttons))
        assertEquals(24f, e.BUTTONS_RISE)
    }

    @Test
    fun stepToStepKeepsTheSharedNumbers() {
        val s = SetupMotion.Step
        assertEquals(row(170), row(s.old))
        assertEquals(48f, s.OLD_SLIDE)
        assertEquals(row(400, starts = 50, gap = 45), row(s.blocks))
        assertEquals(72f, s.BLOCK_SLIDE)
        assertEquals(row(380, curve = inOut), row(s.line))
        assertEquals(row(160, starts = 140, curve = ease), row(s.passed))
        assertEquals(row(200, curve = ease), row(s.names))
        assertEquals(listOf(200, 260), listOf(s.LOOK_MS, s.BACK_MS))
    }

    @Test
    fun theFirstLookAtNowKeepsTheSharedNumbers() {
        val n = SetupMotion.ToNow
        assertEquals(row(200), row(n.old))
        assertEquals(16f, n.OLD_DROP)
        assertEquals(row(560, curve = drawer), row(n.sky))
        assertEquals(row(320, starts = 260, gap = 40), row(n.words))
        assertEquals(12f, n.WORDS_RISE)
        assertEquals(row(380, starts = 320, gap = 55), row(n.parts))
        assertEquals(24f, n.PARTS_RISE)
        assertEquals(row(420, starts = 320, curve = drawer), row(n.bar))
        assertEquals(row(800, starts = 420), row(n.bus))
        assertEquals(row(420, curve = drawer), row(SetupMotion.Push.page))
        assertEquals(0.3f, SetupMotion.Push.UNDER)
    }

    @Test
    fun insideAStepKeepsTheSharedNumbers() {
        val i = SetupMotion.Inside
        assertEquals(listOf(0.97f, 140), listOf(i.PRESSED, i.PRESS_MS))
        assertEquals(listOf(180, 220, 0.7f), listOf(i.TILE_MS, i.TICK_MS, i.TICK_FROM))
        assertEquals(row(260, gap = 45), row(i.added))
        assertEquals(10f, i.ADDED_RISE)
        assertEquals(row(220, gap = 30), row(i.tiles))
        assertEquals(8f, i.TILES_RISE)
        assertEquals(row(220), row(i.on))
        assertEquals(0.9f, i.ON_FROM)
        assertEquals(180, SetupMotion.FADE_MS)
    }

    @Test
    fun theLowestServiceStripeGoesFirstAndTheAccentLineLast() {
        val drawn = listOf("accent") + LIVERY.map { it.first }.filter { it != "P" }.asReversed()
        assertEquals(SetupMotion.STRIPES, drawn.size)
        val order = drawn.indices.sortedBy { SetupMotion.stripeTurn(it, drawn.size) }.map(drawn::get)
        assertEquals(listOf("R2", "R1", "K", "D2", "D1", "A2", "A1", "accent"), order)
        val stripes = SetupMotion.Enter.stripes
        assertTrue("R2 is moving while the accent line waits", stripes.at(80f, SetupMotion.stripeTurn(1)) > 0f)
        assertEquals(0f, stripes.at(84f, SetupMotion.stripeTurn(0)))
        assertTrue(stripes.at(85f, SetupMotion.stripeTurn(0)) > 0f)
        assertEquals("every stripe is off the screen", 1f, stripes.at(444f, SetupMotion.stripeTurn(0)))
    }

    @Test
    fun theBottomButtonSaysWhatTheStepNeeds() {
        assertEquals(NextLabel.Later, NextLabel.of(step = 0, steps = 3, chosen = false))
        assertEquals(NextLabel.Continue, NextLabel.of(step = 0, steps = 3, chosen = true))
        assertEquals(NextLabel.Later, NextLabel.of(step = 1, steps = 3, chosen = false))
        assertEquals(NextLabel.Continue, NextLabel.of(step = 1, steps = 3, chosen = true))
        assertEquals(NextLabel.Start, NextLabel.of(step = 2, steps = 3, chosen = false))
        assertEquals(NextLabel.Start, NextLabel.of(step = 2, steps = 3, chosen = true))
        assertEquals("only I'll do this later is outlined", listOf(false, true, true), NextLabel.entries.map { it.filled })
    }

    @Test
    fun whatIsOnScreenFollowsTheAccount() {
        fun of(paired: Boolean = false, setup: Boolean = false, starting: Boolean = false, screen: Screen = Screen.Main) =
            Showing.of(paired, setup, starting, screen)
        assertEquals(Showing.Welcome, of())
        assertEquals(Showing.Setup, of(starting = true))
        assertEquals(Showing.Setup, of(paired = true, setup = true))
        assertEquals(Showing.Tabs, of(paired = true))
        assertEquals(Showing.SignIn, of(screen = Screen.SignIn))
        assertEquals("adding an email", Showing.SignIn, of(paired = true, screen = Screen.SignIn))
        assertEquals(Showing.Pair, of(screen = Screen.Pair))
        assertEquals("paired, before the screen is told", Showing.Pair, of(paired = true, screen = Screen.Pair))
    }

    @Test
    fun aStepsButtonsTakeNoTapJustAfterTheStepChanges() {
        val taps = StepTaps()
        assertTrue("before any step has changed", taps.taken(0))
        taps.stepChanged(10_000)
        for (later in listOf(0L, 80L, 150L, 250L, 299L)) assertFalse("$later ms after", taps.taken(10_000 + later))
        assertTrue(taps.taken(10_300))
        taps.stepChanged(10_400)
        assertFalse("each change starts the wait again", taps.taken(10_650))
        assertTrue(taps.taken(10_700))
        assertEquals(300, SetupMotion.Step.HOLD_MS)
    }

    private fun between(from: Showing, to: Showing, onNow: Boolean = true, signedIn: Boolean = false) =
        SetupMotion.between(from, to, onNow, signedIn)

    @Test
    fun onlyTheSetupSequenceMoves() {
        assertTrue(between(Showing.Welcome, Showing.Setup) is Move.Enter)
        assertTrue(between(Showing.SignIn, Showing.Setup, signedIn = true) is Move.Enter)
        assertTrue(between(Showing.Setup, Showing.Tabs) is Move.ToNow)
        assertTrue(between(Showing.Pair, Showing.Tabs) is Move.ToNow)
        assertTrue(between(Showing.Welcome, Showing.Tabs) is Move.ToNow)
        assertTrue(between(Showing.SignIn, Showing.Tabs, signedIn = true) is Move.ToNow)
        assertNull("a sign-in given up", between(Showing.SignIn, Showing.Tabs))
        assertNull("setup left on another tab", between(Showing.Setup, Showing.Tabs, onNow = false))
        for (to in Showing.entries) assertNull("from the tabs to $to", between(Showing.Tabs, to))
        for (same in Showing.entries) assertNull("$same again", between(same, same))
        assertNull(between(Showing.Setup, Showing.Welcome))
    }

    @Test
    fun aPageFromWelcomePushesInAndBackOut() {
        for (page in listOf(Showing.SignIn, Showing.Pair)) {
            val push = between(Showing.Welcome, page) as Move.Push
            assertFalse(push.back)
            assertFalse("the new page slides in over the welcome screen", push.leavingOnTop)
            val back = between(page, Showing.Welcome) as Move.Push
            assertTrue(back.back)
            assertTrue("the old page slides out over the welcome screen", back.leavingOnTop)
            assertEquals(page, back.leaving)
            assertEquals(420, back.leaves)
        }
    }

    @Test
    fun theOldScreenStaysOnlyWhileItLeaves() {
        assertEquals("until the accent line is gone", 444, Move.Enter(Showing.Welcome).leaves)
        assertEquals(200, Move.Enter(Showing.SignIn).leaves)
        assertEquals(170, Move.Step(0, 1).leaves)
        assertEquals(200, Move.ToNow(Showing.Setup).leaves)
        assertEquals(Showing.Setup, Move.ToNow(Showing.Setup).leaving)
        assertNull("a step is no screen", Move.Step(0, 1).leaving)
    }

    @Test
    fun aMoveLastsUntilItsLastPieceIsThere() {
        val e = SetupMotion.Enter
        val enter = Move.Enter(Showing.Welcome).lasts
        for (ends in
            listOf(e.stripes.ends(8), e.track.ends(), e.stops.ends(2), e.names.ends(3), e.skip.ends(), e.buttons.ends())) assertTrue(
            "$ends",
            ends <= enter,
        )
        assertEquals(1f, e.blocks.at(enter.toFloat(), SetupMotion.LAST_BLOCK))
        assertEquals(1f, SetupMotion.Step.blocks.at(Move.Step(0, 1).lasts.toFloat(), SetupMotion.LAST_BLOCK))
        val n = SetupMotion.ToNow
        val toNow = Move.ToNow(Showing.Setup).lasts
        assertEquals(1220, toNow)
        for (ends in listOf(n.sky.ends(), n.words.ends(8), n.parts.ends(7), n.bar.ends())) assertTrue("$ends", ends <= toNow)
    }

    @Test
    fun theStepLineTravelsAndTheStopBehindTakesTheAccent() {
        val on = Move.Step(0, 1)
        assertEquals(1, on.d)
        assertEquals(0f, SetupMotion.lineAt(on, 0f))
        assertTrue(SetupMotion.lineAt(on, 190f) in 0.4f..0.6f)
        assertEquals(1f, SetupMotion.lineAt(on, 380f))
        assertEquals("not yet", 0f, SetupMotion.passed(stop = 0, step = 1, on, 140f))
        assertEquals(1f, SetupMotion.passed(stop = 0, step = 1, on, 300f))
        assertEquals(0f, SetupMotion.passed(stop = 1, step = 1, on, 300f))
        assertEquals("the new step's name", 1f, SetupMotion.named(stop = 1, step = 1, on, 200f))
        assertEquals(0f, SetupMotion.named(stop = 0, step = 1, on, 200f))
        assertEquals("the old one still, as it starts", 1f, SetupMotion.named(stop = 0, step = 1, on, 0f))

        val back = Move.Step(2, 1)
        assertEquals(-1, back.d)
        assertEquals(2f, SetupMotion.lineAt(back, 0f))
        assertEquals(1f, SetupMotion.lineAt(back, 380f))
        assertEquals("the stop left behind was passed", 1f, SetupMotion.passed(stop = 1, step = 1, back, 0f))
        assertEquals(0f, SetupMotion.passed(stop = 1, step = 1, back, 300f))

        assertEquals("at rest", listOf(1f, 0f, 0f), (0..2).map { SetupMotion.passed(it, step = 1, null, 0f) })
        assertEquals(listOf(0f, 1f, 0f), (0..2).map { SetupMotion.named(it, step = 1, null, 0f) })
        assertEquals("a move of another kind", 1f, SetupMotion.passed(0, step = 1, Move.Enter(Showing.Welcome), 0f))
    }

    @Test
    fun theOtherStopsArriveInOrderAroundTheMarker() {
        assertEquals(listOf(0, 1), listOf(1, 2).map { SetupMotion.stopTurn(it, step = 0) })
        assertEquals(listOf(0, 1), listOf(0, 2).map { SetupMotion.stopTurn(it, step = 1) })
    }

    @Test
    fun theRoadsBusDrivesInFromOffTheLeadingEdge() {
        val place = 180f
        assertTrue("all of the bus is off the road", SetupMotion.busX(place, 0f) + 38f < 0f)
        assertEquals(SetupMotion.busX(place, 0f), SetupMotion.busX(place, 420f))
        assertTrue(SetupMotion.busX(place, 500f) > SetupMotion.busX(place, 420f))
        assertEquals(place, SetupMotion.busX(place, 1220f))
        assertEquals("two turns of the wheels", (-4 * PI).toFloat(), SetupMotion.wheel(420f))
        assertEquals(0f, SetupMotion.wheel(1220f), 0f)
    }

    private class Frames(private val stepMs: Long, private val each: (Int) -> Unit = {}) : MonotonicFrameClock {
        var drawn = 0

        override suspend fun <R> withFrameNanos(onFrame: (frameTimeNanos: Long) -> R): R {
            each(drawn)
            return onFrame(drawn++ * stepMs * 1_000_000)
        }
    }

    @Test
    fun aMovePlaysThroughAndThenRests() = runBlocking {
        val moves = Moves()
        val seen = mutableListOf<Pair<Float, Showing?>>()
        moves.start(Move.ToNow(Showing.Setup))
        assertEquals(0f, moves.ms)
        assertEquals(Showing.Setup, moves.leaving)
        withContext(Frames(100) { seen += moves.ms to moves.leaving }) { moves.play() }
        assertNull(moves.move)
        assertNull(moves.leaving)
        assertEquals(
            "setup is dropped once it has left",
            listOf(Showing.Setup, Showing.Setup, Showing.Setup, null),
            seen.take(4).map { it.second },
        )
        assertEquals(listOf(0f, 0f, 100f, 200f), seen.take(4).map { it.first })
        assertTrue("it played to the end of the bus", seen.last().first >= 1100f)
    }

    @Test
    fun aNewMoveEndsTheOneBefore() = runBlocking {
        val moves = Moves()
        val enter = Move.Enter(Showing.Welcome)
        val step = Move.Step(0, 1)
        moves.start(enter)
        withContext(Frames(100) { if (it == 3) moves.start(step) }) { moves.play() }
        assertSame("the first move's play leaves the second alone", step, moves.move)
        assertEquals(0f, moves.ms)
        assertNull("the welcome screen is gone at once", moves.leaving)
        assertEquals(0, moves.leavingStep)
        moves.end()
        assertNull(moves.move)
        assertNull(moves.leavingStep)
    }

    @Test
    fun aSlowedPhoneSlowsEveryPieceAlike() = runBlocking {
        val moves = Moves()
        val seen = mutableListOf<Float>()
        val slow =
            object : MotionDurationScale {
                override val scaleFactor = 5f
            }
        moves.start(Move.Step(0, 1))
        withContext(Frames(100) { seen += moves.ms } + slow) { moves.play() }
        assertEquals(listOf(0f, 0f, 20f, 40f), seen.take(4))
    }

    @Test
    fun withAnimationsOffNothingMoves() = runBlocking {
        val moves = Moves()
        val frames = Frames(16)
        val off =
            object : MotionDurationScale {
                override val scaleFactor = 0f
            }
        moves.start(Move.ToNow(Showing.Setup))
        withContext(frames + off) { moves.play() }
        assertNull(moves.move)
        assertEquals("no frame was waited for", 0, frames.drawn)
    }

    @Test
    fun signInsStepsAreInOrder() {
        val steps = listOf(null, SignIn.Email, SignIn.Waiting("you@u.nus.edu", 42), SignIn.Choose("you@u.nus.edu"))
        assertEquals(listOf(0, 0, 1, 2), steps.map { it.order() })
    }
}
