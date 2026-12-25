package sh.rcn.terminus

import java.net.SocketException
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HalfCharacterTest {
    private val cut = "x".repeat(39)
    private val half = "$cut\uD83D"
    private val tram = "\uD83D\uDE8B"

    private fun profile(venue: String, label: String = "CS2030") =
        """{"homeWalkMin":5,"manual":[{"day":1,"arriveByMin":600,"to":"COM3","label":"$label","venue":"$venue"}]}"""

    private fun asSent(json: JSONObject) = JSONObject(json.toString().toByteArray().decodeToString())

    private inner class Server(var kept: JSONObject, var version: Int = 1, val replies: Boolean = true, val lands: Boolean = true) {
        val sent = mutableListOf<JSONObject>()

        fun reply() = Tagged(JSONObject(kept.toString()), "\"$version\"")

        fun save(json: JSONObject, from: String?): Tagged {
            sent += asSent(json)
            if (from != "\"$version\"") throw ApiError(412, "changed")
            if (lands) {
                kept = sent.last()
                version++
            }
            return if (replies) reply() else throw SocketException("reset")
        }
    }

    private fun save(held: String, server: Server, change: ProfileChange) = runBlocking {
        saveChanges(ProfileDoc(JSONObject(held)), "\"1\"", listOf(change), load = server::reply, save = server::save, today = "2026-10-07")
    }

    private val servers = mapOf("before the deploy" to half, "after it" to cut)

    @Test
    fun aProfileIsHeldWithoutItsHalfCharacters() {
        val doc = ProfileDoc(JSONObject(profile("$cut\\ud83d", "\\ude8bLab $tram")))
        assertEquals(cut to "Lab $tram", doc.manual.single().let { it.venue to it.label })
        assertEquals(5, doc.homeWalkMin)
        val places = """{"places":[{"key":"gym","label":"Gym\ud83d","to":"UTown"}],"pinnedStops":["COM3\ud83d","$tram"]}"""
        assertEquals("Gym", ProfileDoc(JSONObject(places)).places.single().label)
        assertEquals(listOf("COM3", tram), ProfileDoc(JSONObject(places)).pinnedStops)
    }

    @Test
    fun aProfileReadBeforeTheServerRepairedItIsSentWhole() {
        for ((_, stored) in servers) {
            val server = Server(JSONObject(profile(stored)))
            val saved = save(profile(half), server) { it.homeWalkMin = 6 }
            assertEquals(cut, ProfileDoc(server.sent.single()).manual.single().venue)
            assertEquals(cut to 6, saved.doc.manual.single().venue to saved.doc.homeWalkMin)
        }
    }

    @Test
    fun aSaveOfItIsSavedThoughItsReplyWasLost() {
        for ((_, stored) in servers) {
            val server = Server(JSONObject(profile(stored)), replies = false)
            val saved = save(profile(half), server) { it.homeWalkMin = 6 }
            assertEquals(6 to "\"2\"", saved.doc.homeWalkMin to saved.version)
        }
    }

    @Test
    fun aSaveOfItThatNeverLandedIsNotSaved() {
        for ((server, stored) in servers) {
            val lost = Server(JSONObject(profile(stored)), replies = false, lands = false)
            assertTrue(server, runCatching { save(profile(half), lost) { it.homeWalkMin = 6 } }.exceptionOrNull() is SocketException)
        }
    }

    @Test
    fun aClassInItIsStillFoundWhenAnotherPhoneSavedFirst() {
        for ((server, stored) in servers) {
            val seen = ProfileDoc(JSONObject(profile(half))).classAt(false, 0)!!
            val other = Server(JSONObject(profile(stored)).put("homeWalkMin", 9), version = 2)
            val saved = save(profile(half), other) { it.removeClass(false, 0, seen) }
            assertFalse(server, saved.missed)
            assertEquals(server, 0 to 9, saved.doc.manual.size to saved.doc.homeWalkMin)
        }
    }

    @Test
    fun whatTheAppShortensItselfIsSentWhole() {
        val x = "x".repeat(23)
        for ((label, kept) in listOf("$x$tram" to x, "x$x$tram" to "x$x", "$x\uD83D" to x, "${x.drop(2)}$tram" to "${x.drop(2)}$tram")) {
            val doc = ProfileDoc(JSONObject("{}")).apply { addPlace(label, "COM3") }
            assertEquals(kept, asSent(doc.json).getJSONArray("places").getJSONObject(0).getString("label"))
        }
        val model = "x".repeat(32)
        assertEquals("Google $model", deviceName("google", "$model$tram"))
        val long = "x".repeat(CrashReports.MAX_MESSAGE - 1)
        val report = asSent(CrashReports.body(IllegalStateException("$long$tram"), "3.13.0", "15", fatal = true))
        assertEquals(long, report.getString("message"))
        val line = "java.lang.IllegalStateException: ".padEnd(299, 'x')
        val headed = IllegalStateException(line.substringAfter(": ") + tram)
        assertEquals(line, asSent(CrashReports.body(headed, "3.13.0", "15", fatal = true)).getString("stack").lines().first())
    }

    @Test
    fun theNotesAndTheLinksLabelAreShortenedTheSameWay() {
        for ((file, cuts) in
            mapOf(
                "ui/Settings" to "note = it.cut(FEEDBACK_MAX)",
                "ui/MainScreen" to "note = it.cut(1000)",
                "ui/MainActivity" to """(data.getQueryParameter("label") ?: it).cut(MAX_LABEL)""",
            )) assertTrue(file, cuts in java.io.File("src/main/java/sh/rcn/terminus/$file.kt").readText())
    }

    @Test
    fun aDayAndACardAreReadWithTheHalfCharacterInThem() {
        val day = """{"items":[{"kind":"class","key":"a","label":"$cut\ud83d","startsAt":"2026-10-07T02:00:00Z"}]}"""
        assertEquals(half, DayPlan.parse(JSONObject(day)).items.single().label)
        val card = """{"label":"D2","mode":"trip","places":[],"card":{"kind":"trip","title":"$cut\ud83d"}}"""
        assertEquals(half, NextAnswer.parse(JSONObject(card)).card?.title)
    }
}
