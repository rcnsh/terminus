package sh.rcn.terminus

import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.util.Properties
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SetupTest {
    private val fixtures = File("../../../fixtures/setup")

    private val made =
        JSONObject("""{"token": "t", "me": {"email": null, "anonymous": true, "onboarding": "full"}, "profileVersion": "\"0\""}""")
            .put("profile", JSONObject(File(fixtures, "profile.json").readText()))

    private inner class Phone(scope: CoroutineScope) : ProfileServer {
        var token: String? = null
        var reply = CompletableDeferred<JSONObject>()
        var calls = 0
        val puts = mutableListOf<Pair<JSONObject, String?>>()
        var gets = 0
        private var kept = made.getJSONObject("profile").toString()
        var putFails = false
        var shown = ProfileDoc(JSONObject(File(fixtures, "profile.json").readText()))
        var account: NewAccount? = null
        var refused = 0
        var late = false
        var leaving: Leaving? = null
        var left = 0
        var stayed = 0

        private val events =
            object : ProfileSaver.Events {
                override fun sent() = Unit

                override fun shown(doc: ProfileDoc) {
                    shown = doc
                }

                override fun saved(save: SavedProfile, before: ProfileDoc?, more: Boolean) = Unit

                override suspend fun refused(e: Exception, by: ProfileServer) {
                    refused++
                }
            }
        val saver = ProfileSaver(scope, scope, { token }, { this }, events, holdMs = 20)
        val maker =
            AccountMaker(
                scope,
                make = {
                    calls++
                    val got = MadeAccount.parse(reply.await())
                    saver.accountMade(got.token)
                    yield()
                    if (token == null) {
                        token = got.token
                        shown = saver.adopt(ProfileDoc(got.profile!!.json), got.profile!!.version, got.token)
                        saver.flush()
                        true
                    } else false
                },
                why = { NewAccount.Failed("no") },
                show = { account = it },
                late = { late = it },
                lateMs = 60,
            )
        val leave = SetupLeave(scope, account = { token != null || maker.made() }, show = { leaving = it })

        fun leave(from: Leaving) = leave.start(from, left = { left++ }, stayed = { stayed++ })

        fun choose(change: ProfileChange) = saver.edit(shown, change = change)

        override suspend fun load(): Tagged {
            gets++
            return Tagged(JSONObject(kept), "\"9\"")
        }

        override suspend fun save(json: JSONObject, version: String?): Tagged {
            puts += JSONObject(json.toString()) to version
            delay(5)
            if (putFails) throw IOException("offline")
            kept = json.toString()
            return Tagged(json, "\"${puts.size}\"")
        }
    }

    private fun on(test: suspend Phone.() -> Unit): Unit = runBlocking {
        val job = Job(coroutineContext[Job])
        Phone(CoroutineScope(coroutineContext + job)).test()
        job.cancel()
    }

    private suspend fun rest() = repeat(10) { yield() }

    private val home: ProfileChange = {
        it.setHomeStops(listOf("PGP"))
        it.homeWalkMin = 3
    }

    @Test
    fun choicesMadeBeforeTheAccountExistsShowAtOnceAndGoInOneSaveOnItsProfile() = on {
        maker.start()
        choose(home)
        choose { it.walkPace = "fast" }
        delay(60)
        assertEquals(NewAccount.Making, account)
        assertEquals(listOf("PGP"), shown.homeStops)
        assertTrue(puts.isEmpty())
        reply.complete(made)
        rest()
        assertEquals("the choice stays on screen as the account's profile lands", listOf("PGP"), shown.homeStops)
        saver.settled()
        assertNull(account)
        val (sent, version) = puts.single()
        assertEquals("\"0\"", version)
        assertEquals(listOf("PGP"), ProfileDoc(sent).homeStops)
        assertEquals("fast", ProfileDoc(sent).walkPace)
        assertEquals(0, gets)
        assertFalse(saver.saving)
    }

    @Test
    fun withNothingChosenNothingIsSaved() = on {
        maker.start()
        reply.complete(made)
        rest()
        delay(30)
        assertTrue(puts.isEmpty())
        assertFalse(saver.saving)
    }

    @Test
    fun aFailedAccountKeepsTheChoicesAndTryAgainMakesOneCall() = on {
        maker.start()
        choose(home)
        reply.completeExceptionally(IOException("offline"))
        rest()
        assertEquals(NewAccount.Failed("no"), account)
        assertNull(token)
        assertEquals(listOf("PGP"), shown.homeStops)
        reply = CompletableDeferred()
        maker.start()
        maker.start()
        rest()
        assertEquals(2, calls)
        reply.complete(made)
        rest()
        saver.settled()
        assertEquals(listOf("PGP"), ProfileDoc(puts.single().first).homeStops)
    }

    @Test
    fun theLastButtonWaitsForTheCallOnItsWayAndTriesAgainAfterAFailure() = on {
        maker.start()
        rest()
        val first = maker.start()
        assertEquals(1, calls)
        reply.completeExceptionally(IOException("offline"))
        assertFalse(first.await())
        reply = CompletableDeferred(made)
        assertTrue(maker.start().await())
        assertEquals(2, calls)
    }

    @Test
    fun aLeaveSaysSoFromTheTapAndEndsSetupOnce() = on {
        maker.start()
        choose(home)
        leave(Leaving.SKIP)
        assertEquals("busy before anything is waited for", Leaving.SKIP, leaving)
        leave(Leaving.LAST_BUTTON)
        assertEquals("one leave at a time", Leaving.SKIP, leaving)
        rest()
        assertFalse(late)
        delay(120)
        assertTrue("a long wait says what it is for", late)
        assertEquals(0, left)
        reply.complete(made)
        rest()
        assertEquals(1 to 0, left to stayed)
        assertFalse(late)
        assertEquals("the step stays out of use until setup is off the screen", Leaving.SKIP, leaving)
        leave(Leaving.SKIP)
        rest()
        assertEquals(1, left)
        assertEquals(1, calls)
        leave.over()
        assertNull(leaving)
    }

    @Test
    fun aLeaveWhoseAccountFailsGivesTheStepBackWithItsChoices() = on {
        maker.start()
        choose(home)
        leave(Leaving.LAST_BUTTON)
        delay(120)
        reply.completeExceptionally(IOException("offline"))
        rest()
        assertNull(leaving)
        assertFalse(late)
        assertEquals(0 to 1, left to stayed)
        assertEquals(NewAccount.Failed("no"), account)
        assertEquals(listOf("PGP"), shown.homeStops)
        reply = CompletableDeferred(made)
        maker.start().await()
        rest()
        assertEquals("trying again makes the account and leaves nothing pending", 0, left)
        leave(Leaving.LAST_BUTTON)
        rest()
        assertEquals(1, left)
    }

    @Test
    fun aQuickAccountNeverSaysItIsLate() = on {
        reply.complete(made)
        leave(Leaving.SKIP)
        delay(120)
        assertFalse(late)
        assertEquals(1, left)
    }

    @Test
    fun aLeaveIsForgottenWithTheAccountItWaitedFor() = on {
        leave(Leaving.SKIP)
        rest()
        maker.forget()
        rest()
        assertNull(leaving)
        assertEquals(0 to 0, left to stayed)
    }

    @Test
    fun setupsChoicesNeverGoToAnAccountPairedMeanwhile() = on {
        maker.start()
        choose(home)
        leave(Leaving.SKIP)
        rest()
        token = "paired"
        saver.flush()
        choose { it.walkPace = "fast" }
        reply.complete(made)
        rest()
        saver.flush()
        delay(60)
        assertTrue("sent to the paired account: $puts", puts.isEmpty())
        assertEquals("paired", token)
        assertFalse(saver.saving)
        assertEquals(0 to 1, left to stayed)
        assertNull(leaving)
    }

    @Test
    fun aChoiceMadeAsTheAccountsTokenIsBeingKeptIsNotLost() = on {
        maker.start()
        reply.complete(made)
        while (calls == 0 || token == null) {
            choose { it.walkPace = "fast" }
            yield()
        }
        rest()
        saver.settled()
        assertEquals("fast", ProfileDoc(puts.last().first).walkPace)
    }

    @Test
    fun whileATimetableImportsNothingElseIsSaved() = on {
        maker.start()
        saver.held = true
        choose(home)
        reply.complete(made)
        rest()
        delay(40)
        assertTrue(puts.isEmpty())
        shown = saver.adopt(ProfileDoc(made.getJSONObject("profile")).copy().also { it.walkPace = "slow" }, "\"1\"", "t")
        saver.held = false
        saver.flush()
        saver.settled()
        val (sent, version) = puts.single()
        assertEquals("\"1\"", version)
        assertEquals("slow" to listOf("PGP"), ProfileDoc(sent).walkPace to ProfileDoc(sent).homeStops)
    }

    @Test
    fun aRefusedSaveGoesBackToTheProfileTheAccountCameWith() = on {
        reply.complete(made)
        maker.start().await()
        putFails = true
        choose(home)
        saver.flush()
        saver.settled()
        assertEquals(1, refused)
        assertEquals(emptyList<String>(), shown.homeStops)
    }

    @Test
    fun anOlderServersReplyHasNoProfile() {
        val old = MadeAccount.parse(JSONObject("""{"token": "t"}"""))
        assertEquals("t", old.token)
        assertNull(old.profile)
        assertNull(old.me)
    }

    @Test
    fun theListInTheAppIsTheOneInTheRepo() {
        val config =
            Properties().apply { SetupTest::class.java.getResourceAsStream("/com/android/tools/test_config.properties").use(::load) }
        val assets = File(config.getProperty("android_merged_assets"))
        for (file in fixtures.listFiles()!!) assertArrayEquals(file.name, file.readBytes(), File(assets, file.name).readBytes())
        assertEquals(5, fixtures.listFiles()!!.size)
    }

    @Test
    fun theBundledListIsKeptDueForACheckAndAKeptOneIsNotReplaced() {
        val dir = Files.createTempDirectory("campus").toFile()
        val asked = mutableListOf<String>()
        val bundled = { name: String ->
            asked += name
            File(fixtures, name).readBytes()
        }
        for (lang in listOf("en", "zh")) assertTrue(MapFiles.keptOrBundledCampus(dir, lang, bundled).residences.isNotEmpty())
        val kept = File(dir, "campus-en.json")
        assertEquals(File(fixtures, "campus-en.json").readText(), kept.readText())
        assertEquals(File(fixtures, "campus-en.etag").readText(), File(dir, "campus-en.etag").readText())
        assertEquals(
            MapFiles.CampusStep.KEPT_THEN_CHECK,
            MapFiles.campusStep(kept = true, System.currentTimeMillis() - kept.lastModified()),
        )
        asked.clear()
        MapFiles.keptOrBundledCampus(dir, "en", bundled)
        assertTrue(asked.isEmpty())
        kept.writeText("<html>")
        MapFiles.keptOrBundledCampus(dir, "en", bundled)
        assertEquals(2, asked.size)
        dir.deleteRecursively()
    }
}
