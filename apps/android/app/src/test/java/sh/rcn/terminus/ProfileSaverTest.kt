package sh.rcn.terminus

import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ProfileSaverTest {
    private class Settings(scope: CoroutineScope, slowMs: Long) : ProfileServer {
        var token = "mine"
        var inSetup = false
        var failure: Exception = IOException("offline")
        val puts = mutableListOf<JSONObject>()
        val versions = mutableListOf<String?>()
        var gate = CompletableDeferred(Unit)
        val fails = ArrayDeque<Boolean>()
        var shown = ProfileDoc(JSONObject("""{"walkPace":"normal","preferBus":true,"homeWalkMin":5}"""))
        private var kept = shown.json.toString()
        val said = mutableListOf<SaveNote>()
        var onScreen: SaveNote? = null
        val notes =
            SaveNotes(
                scope,
                {
                    it?.let(said::add)
                    onScreen = it
                },
                { onScreen },
                slowMs,
            )
        private val events =
            object : ProfileSaver.Events {
                override fun sent() = Unit

                override fun shown(doc: ProfileDoc) {
                    shown = doc
                }

                override fun saved(save: SavedProfile, before: ProfileDoc?, more: Boolean) = notes.saved(more)

                override suspend fun refused(e: Exception, by: ProfileServer) = notes.refused("no")
            }
        val saver =
            ProfileSaver(scope, scope, { token }, { this }, events, holdMs = 40, keepsFailed = { inSetup }).also {
                it.adopt(shown, "\"1\"", token)
            }

        fun takes(askedAt: Int) = saver.takes(token, askedAt)

        fun tap(tell: Boolean = true, change: ProfileChange) {
            if (tell) notes.changed()
            saver.edit(shown, change = change)
        }

        fun type(change: ProfileChange) {
            notes.changed()
            saver.edit(shown, inARun = true, change)
        }

        override suspend fun load() = Tagged(JSONObject(kept), "\"1\"")

        override suspend fun save(json: JSONObject, version: String?): Tagged {
            puts += JSONObject(json.toString())
            versions += version
            val fail = fails.removeFirstOrNull() == true
            gate.await()
            if (fail) throw failure
            kept = json.toString()
            return Tagged(json, "\"${puts.size + 1}\"")
        }
    }

    private fun on(slowMs: Long = 1_000, test: suspend Settings.() -> Unit) = onScope({ Settings(it, slowMs) }, test)

    private suspend fun rest() = repeat(10) { yield() }

    private suspend fun until(done: () -> Boolean) = withTimeout(5_000) { while (!done()) delay(5) }

    @Test
    fun tenQuickTapsMakeTwoSavesTheLastValueWinsAndNothingIsSaid() = on {
        gate = CompletableDeferred()
        for (i in 1..10) {
            tap { it.homeWalkMin = i }
            rest()
        }
        assertEquals(1, puts.size)
        assertEquals(10, shown.homeWalkMin)
        val first = gate
        gate = CompletableDeferred()
        first.complete(Unit)
        rest()
        assertEquals("one more is on its way", 2, puts.size)
        assertTrue(said.isEmpty())
        gate.complete(Unit)
        rest()
        assertEquals(listOf(1, 10), puts.map { ProfileDoc(it).homeWalkMin })
        assertEquals(listOf<String?>("\"1\"", "\"2\""), versions)
        assertEquals(10, shown.homeWalkMin)
        assertTrue(said.isEmpty())
    }

    @Test
    fun aProfileAskedForBeforeAChangeIsNotShownOverIt() = on {
        val before = saver.revision
        assertTrue(takes(before))
        gate = CompletableDeferred()
        tap { it.homeWalkMin = 9 }
        rest()
        assertFalse("while it is being saved", takes(before))
        gate.complete(Unit)
        rest()
        assertFalse(saver.saving)
        assertFalse("or once it has been", takes(before))
        assertTrue(takes(saver.revision))
        token = "another"
        assertTrue("another account's is always taken", takes(before))
    }

    @Test
    fun aProfileAskedForWhileAChangeIsBeingSavedIsNotShownOverIt() = on {
        gate = CompletableDeferred()
        tap { it.homeWalkMin = 9 }
        rest()
        val during = saver.revision
        gate.complete(Unit)
        rest()
        assertFalse(saver.saving)
        assertFalse(takes(during))
    }

    @Test
    fun aChangeHeldAsAnotherAccountArrivesIsNeverSentToIt() = on {
        gate = CompletableDeferred()
        tap { it.preferBus = false }
        rest()
        tap { it.homeWalkMin = 9 }
        type { it.walkPace = "slow" }
        token = "another"
        gate.complete(Unit)
        rest()
        delay(60)
        saver.flush()
        rest()
        assertEquals("only the save already on its way to the first account", 1, puts.size)
        assertFalse(saver.saving)
        val theirs = ProfileDoc(JSONObject("""{"walkPace":"normal","preferBus":true,"homeWalkMin":2}"""))
        shown = saver.adopt(theirs, "\"7\"", "another")
        tap { it.preferBus = false }
        rest()
        assertEquals(2 to "normal", ProfileDoc(puts.last()).let { it.homeWalkMin to it.walkPace })
    }

    @Test
    fun anotherAccountsProfileDropsWhatWasHeldForThisOne() = on {
        gate = CompletableDeferred()
        tap { it.preferBus = false }
        rest()
        tap { it.homeWalkMin = 9 }
        token = "another"
        shown = saver.adopt(ProfileDoc(JSONObject("""{"walkPace":"normal","preferBus":true,"homeWalkMin":2}""")), "\"7\"", "another")
        gate.complete(Unit)
        rest()
        assertEquals(2, shown.homeWalkMin)
        assertEquals(1, puts.size)
        assertFalse(saver.saving)
    }

    @Test
    fun aRunOfStepsMakesOneSaveAfterTheLast() = on {
        for (i in 1..5) {
            type { it.homeWalkMin += 1 }
            delay(10)
        }
        assertTrue(puts.isEmpty())
        until { puts.isNotEmpty() && !saver.saving }
        assertEquals(10, ProfileDoc(puts.single()).homeWalkMin)
        assertTrue(said.isEmpty())
    }

    @Test
    fun leavingThePageSendsTheRunAtOnce() = on {
        type { it.homeWalkMin = 7 }
        saver.flush()
        rest()
        assertEquals(7, ProfileDoc(puts.single()).homeWalkMin)
        delay(60)
        assertEquals(1, puts.size)
    }

    @Test
    fun aFailureTakesBackOnlyTheChangeThatFailedAndTheNextIsStillSent() = on {
        gate = CompletableDeferred()
        fails += true
        tap { it.preferBus = false }
        rest()
        tap { it.walkPace = "fast" }
        val first = gate
        gate = CompletableDeferred()
        first.complete(Unit)
        rest()
        assertEquals("the waiting change stays on screen", "fast", shown.walkPace)
        assertTrue(shown.preferBus)
        gate.complete(Unit)
        rest()
        assertEquals(2, puts.size)
        assertTrue(ProfileDoc(puts[1]).preferBus)
        assertTrue(shown.preferBus)
        assertEquals("fast", shown.walkPace)
        assertEquals("the failure stays on screen", listOf<SaveNote>(SaveNote.NotSaved("no")), said)
    }

    @Test
    fun aHomeChosenInSetupStaysThroughAFailedSaveAndIsSentAgain() = on {
        inSetup = true
        fails += true
        tap { it.setHomeStops(listOf("KR-MRT")) }
        rest()
        assertEquals(listOf("KR-MRT"), shown.homeStops)
        assertEquals(listOf<SaveNote>(SaveNote.NotSaved("no")), said)
        saver.flush()
        rest()
        assertEquals(listOf("KR-MRT"), ProfileDoc(puts[1]).homeStops)
        assertFalse(saver.saving)
    }

    private suspend fun Settings.chosenInSetup(vararg failing: Boolean) {
        inSetup = true
        gate = CompletableDeferred()
        fails += failing.toList()
        tap(tell = false) { it.setHomeStops(listOf("KR-MRT")) }
        rest()
        assertEquals(1, puts.size)
    }

    private suspend fun Settings.replies() {
        gate.complete(Unit)
        rest()
    }

    private val Settings.homesSent
        get() = puts.map { ProfileDoc(it).homeStops }

    @Test
    fun continuePressedBeforeTheSaveFailsSendsItOnceMoreAndSaysNothing() = on {
        chosenInSetup(true)
        saver.press()
        replies()
        assertEquals(List(2) { listOf("KR-MRT") }, homesSent)
        assertEquals(listOf("KR-MRT") to false, shown.homeStops to saver.saving)
        assertEquals(emptyList<SaveNote>(), said)
    }

    @Test
    fun theSecondFailureIsSaidAndWaitsForTheNextPress() = on {
        chosenInSetup(true, true, true)
        saver.press()
        saver.press()
        replies()
        assertEquals("once more, however often it was pressed", 2, puts.size)
        assertEquals(listOf<SaveNote>(SaveNote.NotSaved("no")), said)
        assertEquals(listOf("KR-MRT") to true, shown.homeStops to saver.saving)
        saver.press()
        rest()
        assertEquals("a press that starts the save is not one made during it", 3, puts.size)
        saver.press()
        rest()
        assertEquals(4 to false, puts.size to saver.saving)
    }

    @Test
    fun aNewerStopIsSentWhenTheFirstFails() = on {
        chosenInSetup(true)
        tap(tell = false) { it.setHomeStops(listOf("PGP")) }
        replies()
        assertEquals(listOf(listOf("KR-MRT"), listOf("PGP")), homesSent)
        assertEquals(listOf("PGP") to false, shown.homeStops to saver.saving)
        assertEquals(emptyList<SaveNote>(), said)
    }

    @Test
    fun setupFinishedBeforeTheFailureArrivesStillSendsTheHomeOnceMore() = on {
        chosenInSetup(true)
        tap(tell = false) { it.markSeen("onboarding") }
        inSetup = false
        replies()
        assertEquals(List(2) { listOf("KR-MRT") }, homesSent)
        assertTrue("onboarding" in ProfileDoc(puts[1]).seen)
        assertEquals(emptyList<SaveNote>(), said)
    }

    @Test
    fun aHomeThatFailsTwiceAfterSetupIsSaidAndTakenBack() = on {
        chosenInSetup(true, true)
        saver.press()
        inSetup = false
        replies()
        assertEquals(2, puts.size)
        assertEquals(listOf<SaveNote>(SaveNote.NotSaved("no")), said)
        assertEquals(emptyList<String>() to false, shown.homeStops to saver.saving)
    }

    @Test
    fun aHomeTheServerRefusesIsNotSentAgainByAPress() = on {
        failure = ApiError(400, "no")
        chosenInSetup(true)
        saver.press()
        replies()
        assertEquals(1, puts.size)
        assertEquals(listOf<SaveNote>(SaveNote.NotSaved("no")), said)
        assertEquals(emptyList<String>() to false, shown.homeStops to saver.saving)
    }

    @Test
    fun nothingIsSentAgainForAnotherAccount() = on {
        chosenInSetup(true)
        saver.press()
        token = "another"
        replies()
        assertEquals(1, puts.size)
        assertEquals(emptyList<SaveNote>() to false, said to saver.saving)
    }

    @Test
    fun aChangeTheServerWillNeverTakeIsNotKeptInSetup() = on {
        inSetup = true
        failure = ApiError(400, "no")
        fails += true
        tap { it.setHomeStops(listOf("KR-MRT")) }
        rest()
        assertEquals(emptyList<String>(), shown.homeStops)
        assertFalse(saver.saving)
    }

    @Test
    fun aChangeWaitingAsAnotherFailsNeverReplacesNotSaved() =
        on(slowMs = 30) {
            gate = CompletableDeferred()
            fails += true
            tap { it.preferBus = false }
            rest()
            tap { it.walkPace = "fast" }
            val first = gate
            gate = CompletableDeferred()
            first.complete(Unit)
            delay(60)
            assertEquals("no Saving… over it", SaveNote.NotSaved("no"), onScreen)
            gate.complete(Unit)
            rest()
            assertEquals("fast" to false, shown.walkPace to saver.saving)
            assertEquals("and it stays once the other is saved", SaveNote.NotSaved("no"), onScreen)
        }

    @Test
    fun aChangeMadeWhileNotSavedShowsLeavesItThereAndALaterOneSaysNothing() =
        on(slowMs = 30) {
            fails += true
            tap { it.preferBus = false }
            rest()
            gate = CompletableDeferred()
            tap { it.walkPace = "fast" }
            delay(60)
            assertEquals("no Saving… over it", SaveNote.NotSaved("no"), onScreen)
            gate.complete(Unit)
            rest()
            assertEquals("fast" to false, shown.walkPace to saver.saving)
            assertEquals("and it stays once the other is saved", SaveNote.NotSaved("no"), onScreen)
            onScreen = null
            tap { it.homeWalkMin = 9 }
            rest()
            assertEquals(listOf<SaveNote>(SaveNote.NotSaved("no")), said)
        }

    @Test
    fun aSlowSaveSaysSavingUntilItsReply() =
        on(slowMs = 30) {
            gate = CompletableDeferred()
            tap { it.preferBus = false }
            until { said.isNotEmpty() }
            assertEquals(listOf<SaveNote>(SaveNote.Saving), said)
            gate.complete(Unit)
            rest()
            assertEquals(listOf<SaveNote>(SaveNote.Saving), said)
            assertEquals(null, onScreen)
        }

    @Test
    fun whatTheAppSavesByItselfSaysNothingUnlessItFails() = on {
        tap(tell = false) { it.markSeen("onboarding") }
        rest()
        assertEquals(1, puts.size)
        assertTrue(said.isEmpty())
        fails += true
        tap(tell = false) { it.lang = "zh" }
        rest()
        assertEquals(listOf<SaveNote>(SaveNote.NotSaved("no")), said)
        assertFalse(notes.owed)
    }
}
