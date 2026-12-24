package sh.rcn.terminus

import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AccountReadTest {
    private class Phone(private val scope: CoroutineScope) : AccountPhone {
        val me = CompletableDeferred<Me>()
        val profile = CompletableDeferred<Tagged>()
        val asked = mutableListOf<String>()
        val used = mutableListOf<String>()
        override var current = true
        var ends = true

        override suspend fun me(): Me {
            asked += "me"
            return me.await()
        }

        override suspend fun profile(): Tagged {
            asked += "profile"
            return profile.await()
        }

        override fun show(me: Me) {
            used += "me"
        }

        override fun show(profile: Tagged) {
            used += "profile"
        }

        override suspend fun signedOut(by: Exception): Boolean {
            if ((by as? ApiError)?.status != 401) return false
            used += "401"
            if (ends) current = false
            return ends
        }

        override fun noProfile(why: Exception) {
            used += "no profile"
        }

        fun read(): Deferred<Boolean> = scope.async { readAccount(this@Phone) }
    }

    private val account = Me(null, true, false)
    private val doc = Tagged(JSONObject(), null)
    private val refused = ApiError(401, "signed out")

    private fun on(test: suspend Phone.() -> Unit): Unit = runBlocking {
        val job = Job(coroutineContext[Job])
        Phone(CoroutineScope(coroutineContext + job)).test()
        job.cancel()
    }

    private suspend fun rest() = repeat(10) { yield() }

    @Test
    fun theAccountAndTheProfileAreAskedForTogether() = on {
        read()
        rest()
        assertEquals(listOf("me", "profile"), asked)
    }

    @Test
    fun theAccountIsUsedFirstWhicheverComesFirst() {
        for (profileFirst in listOf(true, false)) on {
            val read = read()
            rest()
            if (profileFirst) profile.complete(doc) else me.complete(account)
            rest()
            assertEquals(if (profileFirst) emptyList() else listOf("me"), used)
            if (profileFirst) me.complete(account) else profile.complete(doc)
            assertTrue(read.await())
            assertEquals(listOf("me", "profile"), used)
        }
    }

    @Test
    fun aRefusedAccountUsesNothingOfAProfileThatCame() {
        for (profileFirst in listOf(true, false)) on {
            val read = read()
            rest()
            if (profileFirst) profile.complete(doc)
            rest()
            me.completeExceptionally(refused)
            rest()
            profile.complete(doc)
            assertFalse(read.await())
            assertEquals(listOf("401"), used)
        }
    }

    @Test
    fun aSignOutDoesNotWaitForTheProfile() = on {
        val read = read()
        me.completeExceptionally(refused)
        assertFalse(read.await())
    }

    @Test
    fun aSessionAlreadyEndedByAnotherRequestUsesNoProfileEither() = on {
        ends = false
        profile.complete(doc)
        me.completeExceptionally(refused)
        read().await()
        assertFalse("profile" in used)
    }

    @Test
    fun aSessionThatEndsBetweenTheTwoRepliesUsesNothingMore() = on {
        val read = read()
        me.complete(account)
        rest()
        current = false
        profile.complete(doc)
        assertFalse(read.await())
        assertEquals(listOf("me"), used)
    }

    @Test
    fun aSessionThatEndsBeforeEitherReplyUsesNothing() = on {
        val read = read()
        rest()
        current = false
        me.complete(account)
        profile.complete(doc)
        assertFalse(read.await())
        assertEquals(emptyList<String>(), used)
    }

    @Test
    fun aRefusedProfileSignsOutWhicheverComesFirst() {
        for (profileFirst in listOf(true, false)) on {
            val read = read()
            rest()
            if (profileFirst) profile.completeExceptionally(refused)
            rest()
            me.complete(account)
            rest()
            profile.completeExceptionally(refused)
            assertFalse(read.await())
            assertEquals(listOf("me", "401"), used)
        }
    }

    @Test
    fun anAccountThatCannotBeReadLeavesTheProfile() = on {
        me.completeExceptionally(IOException("offline"))
        profile.complete(doc)
        assertTrue(read().await())
        assertEquals(listOf("profile"), used)
    }

    @Test
    fun aProfileThatCannotBeReadIsSaidAndTheAccountStands() = on {
        me.complete(account)
        profile.completeExceptionally(IOException("offline"))
        assertTrue(read().await())
        assertEquals(listOf("me", "no profile"), used)
    }
}
