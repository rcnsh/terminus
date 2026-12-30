package sh.rcn.terminus

import android.content.Context
import android.content.ContextWrapper
import java.io.File
import java.net.SocketException
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class LeaveSkipTest {
    private val today = OfflineDay.sgtDate(ServerClock.now())
    private val yesterday = OfflineDay.sgtDate(ServerClock.now() - 24 * 60 * 60_000L)
    private val list = JSONObject(File("../../../fixtures/answers/day.json").readText()).put("date", today)
    private val all = DayPlan.parse(list).items.map { it.key }
    private val prefs = FakePrefs()
    private val phone =
        object : ContextWrapper(null) {
            override fun getApplicationContext(): Context = this

            override fun getSharedPreferences(name: String, mode: Int) = prefs
        }
    private val store = Store(phone)

    private val widget
        get() = store.lastDay()!!.first.items.map { it.key }

    private fun signedInAs(token: String?) {
        for ((name, value) in mapOf("cached" to token, "loaded" to true)) Store::class
            .java
            .getDeclaredField(name)
            .apply { isAccessible = true }
            .set(null, value)
    }

    private fun lands(json: JSONObject, number: Int, token: String = "A") =
        store.saveDay(JSONObject(json.toString()), number, 1_000L * number, sentWith = token, lang = "en", place = null)

    private fun press(date: String? = today, session: String? = Push.tag("A"), reply: () -> JSONObject = { JSONObject() }) = runBlocking {
        runCatching { LeaveAlerts.press(store, "A", LeaveAlerts.Skip(all[1], date, session)) { reply() } }
    }

    @Before
    fun aPhoneWithAList() {
        signedInAs("A")
        lands(list, store.numberNextDay())
        assertEquals(all, widget)
    }

    @After fun nobody() = signedInAs(null)

    @Test
    fun notGoingInTheNotificationTakesTheClassOffTheWidgetsList() {
        val early = store.numberNextDay()
        assertTrue(press().isSuccess)
        assertEquals(all - all[1], widget)
        lands(list, early)
        assertEquals("a list asked for before it", all - all[1], widget)
        lands(list, store.numberNextDay())
        assertEquals("a list that can know of it is shown as it is", all, widget)
    }

    @Test
    fun aReplyCutPartwayWasTaken() {
        assertTrue(press { throw ParseError("cut") }.isFailure)
        assertEquals(all - all[1], widget)
    }

    @Test
    fun aPressThatFailsRecordsNothing() {
        for (failure in listOf(SocketException("reset"), ApiError(400, "no such trip today"), ApiError(500, "no"), UpdateRequired("old"))) {
            assertEquals(failure, press { throw failure }.exceptionOrNull())
            assertEquals("$failure", all, widget)
        }
    }

    @Test
    fun aPressForAnotherDayRecordsNothing() {
        for (date in listOf(yesterday, null)) {
            press(date = date)
            assertEquals("$date", all, widget)
            assertEquals(null, prefs.values["day-out"])
        }
    }

    @Test
    fun aPressForAnotherAccountsSessionRecordsNothing() {
        press(session = Push.tag("B"))
        press(session = null)
        assertEquals("posted for another", all, widget)
        press {
            signedInAs("B")
            JSONObject()
        }
        assertEquals("another signed in before the answer", all, widget)
    }

    @Test
    fun theButtonSaysItsDayAndSessionAndAnotherAccountsIsNotSent() {
        val source = File("src/main/java/sh/rcn/terminus/LeaveAlerts.kt").readText()
        fun body(start: String) = source.substringAfter(start).substringBefore("\n    }\n")
        fun inOrder(where: String, vararg steps: String) {
            val at = steps.map(where::indexOf)
            assertTrue("${steps.toList()} at $at", at.all { it >= 0 } && at == at.sorted())
        }
        inOrder(
            body("private fun skipAction("),
            "Skip(skip.trip, OfflineDay.sgtDate(answer.classAtMs ?: now), Store(ctx).token?.let(Push::tag))",
            "press.into(Intent(",
        )
        inOrder(
            body("internal suspend fun skip("),
            "if (skip.session != null && skip.session != Push.tag(token)) return cancel(ctx)",
            "if (!isToday(skip)) return cancel(ctx)",
            "press(store, token, skip) { Api(",
            ".signal(\"skipped\", skip.trip)",
            "store.saveAnswer(",
            "redrawWidgets(ctx)",
        )
        inOrder(source.substringAfter("class LeaveReceiver"), "LeaveAlerts.Skip.of(intent)", "LeaveAlerts.skip(context, skip)")
    }
}
