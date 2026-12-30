package sh.rcn.terminus

import java.io.IOException
import java.net.SocketException
import java.net.UnknownHostException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class ProfileSaveTest {
    init {
        TestStrings.install()
    }

    private class Server(json: String, var version: Int = 1) {
        var profile = JSONObject(json)
        val saves = mutableListOf<String?>()
        var loads = 0
        var lose: (() -> Unit)? = null
        var refuse: Exception? = null

        fun load(): Tagged {
            loads++
            return Tagged(JSONObject(profile.toString()), "\"$version\"")
        }

        fun save(json: JSONObject, ifMatch: String?): Tagged {
            saves += ifMatch
            refuse?.also { refuse = null }?.let { throw it }
            if (ifMatch != null && ifMatch != "\"$version\"") throw ApiError(412, "the profile was changed elsewhere")
            profile = JSONObject(json.toString())
            version++
            lose?.also { lose = null }?.invoke()
            return Tagged(JSONObject(profile.toString()), "\"$version\"")
        }

        fun elsewhere(change: (JSONObject) -> Unit) {
            change(profile)
            version++
        }
    }

    private fun save(server: Server, base: ProfileDoc, version: String?, changes: List<ProfileChange>, tries: Int = 3) = runBlocking {
        saveChanges(base, version, changes, load = { server.load() }, save = { json, tag -> server.save(json, tag) }, tries = tries)
    }

    @Test
    fun `a save sends the version it was made from`() {
        val server = Server("""{"walkPace":"normal","pinnedStops":[]}""")
        val base = ProfileDoc(server.load().json)
        val r = save(server, base, "\"1\"", listOf { it.walkPace = "fast" })
        assertEquals(listOf<String?>("\"1\""), server.saves)
        assertEquals("fast", r.doc.walkPace)
        assertEquals("\"2\"", r.version)
        assertFalse(r.missed)
    }

    private val oneMoreMinute: ProfileChange = { it.homeWalkMin += 1 }

    @Test
    fun `a save whose reply is lost is read back, and is saved if it's there`() {
        val server = Server("""{"homeWalkMin":5,"walkPace":"normal"}""")
        server.lose = { throw SocketException("reset") }
        val r = save(server, ProfileDoc(server.load().json), "\"1\"", listOf(oneMoreMinute))
        assertEquals("never sent again", 1, server.saves.size)
        assertEquals(6 to "\"2\"", r.doc.homeWalkMin to r.version)
    }

    @Test
    fun `a lost save that isn't there, or can't be read back, fails as it did`() {
        val server = Server("""{"homeWalkMin":5}""")
        val base = ProfileDoc(server.load().json)
        val lost = SocketException("reset")
        assertSame(
            lost,
            assertThrows(IOException::class.java) {
                runBlocking { saveChanges(base, "\"1\"", listOf(oneMoreMinute), { server.load() }, { _, _ -> throw lost }) }
            },
        )
        assertSame(
            lost,
            assertThrows(IOException::class.java) {
                runBlocking { saveChanges(base, "\"1\"", listOf(oneMoreMinute), { throw IOException("offline") }, { _, _ -> throw lost }) }
            },
        )
        val before = server.loads
        val offline = UnknownHostException("no network")
        assertSame(
            offline,
            assertThrows(IOException::class.java) {
                runBlocking { saveChanges(base, "\"1\"", listOf(oneMoreMinute), { server.load() }, { _, _ -> throw offline }) }
            },
        )
        assertEquals("a save that never left is not looked for", before, server.loads)
    }

    @Test
    fun `saved elsewhere meanwhile, only this phone's changes go on top of it`() {
        val server = Server("""{"walkPace":"normal","pinnedStops":["COM3"],"places":[]}""")
        val base = ProfileDoc(server.load().json)
        server.elsewhere { it.put("pinnedStops", org.json.JSONArray(listOf("COM3", "PGP"))) }
        val r = save(server, base, "\"1\"", listOf({ it.walkPace = "fast" }, { it.addPlace("Gym", "UTOWN") }))
        assertEquals(listOf<String?>("\"1\"", "\"2\""), server.saves)
        assertEquals(listOf("COM3", "PGP"), r.doc.pinnedStops)
        assertEquals("fast", r.doc.walkPace)
        assertEquals(listOf("gym"), r.doc.places.map { it.key })
        assertEquals("\"3\"", r.version)
    }

    @Test
    fun `a favourite with no room left on the newer profile is left out and said`() {
        fun places(n: Int) = org.json.JSONArray((1..n).map { JSONObject().put("key", "p$it").put("label", "P$it").put("to", "S$it") })
        val server = Server("{}")
        server.elsewhere { it.put("places", places(11)) }
        val base = ProfileDoc(server.load().json)
        val add = listOf<ProfileChange>({ it.addPlace("Gym", "UTOWN") })
        server.elsewhere { it.put("places", places(12)) }
        val r = save(server, base, "\"2\"", add)
        assertEquals(12, r.doc.places.size)
        assertFalse(r.doc.places.any { it.to == "UTOWN" })
        assertTrue(r.placesFull)
        server.elsewhere { it.put("places", places(3)) }
        val room = save(server, r.doc, r.version, add)
        assertEquals(4, room.doc.places.size)
        assertFalse(room.placesFull)
    }

    @Test
    fun `a pin and a favourite made again on a newer profile aren't undone or doubled`() {
        val server = Server("""{"pinnedStops":["PGP"],"places":[]}""")
        val base = ProfileDoc(server.load().json)
        server.elsewhere {
            it.put("pinnedStops", org.json.JSONArray(listOf("PGP", "COM3")))
            it.put("places", org.json.JSONArray().put(JSONObject().put("key", "gym").put("label", "Gym").put("to", "UTOWN")))
        }
        val on = "COM3" !in base.pinnedStops
        val r =
            save(
                server,
                base,
                "\"1\"",
                listOf({ it.pinnedStops = Pins.set(it.pinnedStops, "COM3", on, it.limits.pinnedStops) }, { it.addPlace("Gym", "UTOWN") }),
            )
        assertEquals(listOf("PGP", "COM3"), r.doc.pinnedStops)
        assertEquals(listOf("gym"), r.doc.places.map { it.key })
    }

    @Test
    fun `a favourite removed is the one at its stop, whatever key it was given`() {
        val server = Server("""{"places":[]}""")
        val base = ProfileDoc(server.load().json)
        server.elsewhere {
            it.put("places", org.json.JSONArray().put(JSONObject().put("key", "com3").put("label", "COM3").put("to", "KR-MRT")))
        }
        val r = save(server, base, "\"1\"", listOf({ it.addPlace("COM3", "COM3") }, { it.removePlaceAt("COM3") }))
        assertEquals(listOf("KR-MRT"), r.doc.places.map { it.to })
    }

    @Test
    fun `with no version to go by, the server's profile is read first`() {
        val server = Server("""{"walkPace":"normal","pinnedStops":["KR-MRT"]}""")
        val r = save(server, ProfileDoc(JSONObject("""{"walkPace":"normal"}""")), null, listOf { it.walkPace = "slow" })
        assertEquals(1, server.loads)
        assertEquals(listOf<String?>("\"1\""), server.saves)
        assertEquals(listOf("KR-MRT"), r.doc.pinnedStops)
        assertEquals("slow", r.doc.walkPace)
    }

    @Test
    fun `a clash every time gives up after the tries, saying so`() {
        val server = Server("""{"walkPace":"normal"}""")
        val base = ProfileDoc(server.load().json)
        val racing: ProfileChange = {
            it.walkPace = "fast"
            server.elsewhere {}
        }
        val e = runCatching { save(server, base, "\"1\"", listOf(racing)) }.exceptionOrNull()
        assertEquals(412, (e as ApiError).status)
        assertEquals(3, server.saves.size)
    }

    @Test
    fun `a class changed again is found where it moved, not its neighbour`() {
        val trips =
            """[{"day":1,"arriveByMin":600,"to":"COM3","label":"CS2030","venue":"COM1-0204"},{"day":3,"arriveByMin":540,"to":"UTOWN","label":"GEA1000","venue":"UT-AUD1"}]"""
        val server = Server("""{"trips":$trips}""")
        val base = ProfileDoc(server.load().json)
        val gea = base.classAt(imported = true, 1)!!
        server.elsewhere { it.getJSONArray("trips").remove(0) }
        val r = save(server, base, "\"1\"", listOf { it.setClassStop(imported = true, 1, gea, "KR-MRT") })
        assertEquals(listOf("GEA1000"), r.doc.trips.map { it.label })
        assertEquals("KR-MRT", r.doc.trips.single().to)
        assertTrue(r.doc.classAt(imported = true, 0)!!.getBoolean("chosenStop"))
        assertFalse(r.missed)
    }

    @Test
    fun `a class removed here and elsewhere is gone, with nothing left to save or say`() {
        val trips =
            """[{"day":1,"arriveByMin":600,"to":"COM3","label":"CS2030","venue":"COM1-0204"},{"day":3,"arriveByMin":540,"to":"UTOWN","label":"GEA1000","venue":"UT-AUD1"}]"""
        val server = Server("""{"trips":$trips}""")
        val base = ProfileDoc(server.load().json)
        val cs = base.classAt(imported = true, 0)!!
        server.elsewhere { it.getJSONArray("trips").remove(0) }
        val r = save(server, base, "\"1\"", listOf { it.removeClass(imported = true, 0, cs) })
        assertEquals(listOf("GEA1000"), r.doc.trips.map { it.label })
        assertEquals(1, server.saves.size)
        assertFalse(r.missed)
    }

    @Test
    fun `an imported class is told from another row of it by its weeks`() {
        val trips =
            """[{"day":1,"arriveByMin":600,"to":"COM3","label":"CS2030","venue":"COM1-0204","weeks":[1,3,5]},{"day":1,"arriveByMin":600,"to":"COM3","label":"CS2030","venue":"COM1-0204","weeks":[2,4,6]}]"""
        val server = Server("""{"trips":$trips}""")
        val base = ProfileDoc(server.load().json)
        val odd = base.classAt(imported = true, 0)!!
        server.elsewhere { it.getJSONArray("trips").remove(0) }
        val r = save(server, base, "\"1\"", listOf { it.setClassStop(imported = true, 0, odd, "KR-MRT") })
        assertEquals("COM3", r.doc.trips.single().to)
        assertTrue(r.missed)
    }

    @Test
    fun `a venue placed elsewhere meanwhile is neither placed twice nor restored`() {
        val row = """{"module":"FE5214","venue":"E-Hybrid_B","day":3,"arriveByMin":540,"weeks":[2,4]}"""
        for (skipped in listOf(false, true)) {
            val server = Server("""{"trips":[],"unresolved":[$row]}""")
            if (skipped) server.elsewhere { it.getJSONArray("unresolved").getJSONObject(0).put("skipped", true) }
            val base = ProfileDoc(server.load().json)
            val u = (if (skipped) base.skipped else base.unplaced).single()
            val tag = "\"${server.version}\""
            server.elsewhere {
                val other = ProfileDoc(it)
                if (skipped) other.restoreSkipped(u)
                other.resolve(u, "COM3")
            }
            val r = save(server, base, tag, listOf { if (skipped) it.restoreSkipped(u) else it.resolve(u, "UTOWN") })
            assertEquals(listOf("COM3"), r.doc.trips.map { it.to })
            assertTrue(r.doc.unplaced.isEmpty())
            assertTrue(r.missed)
        }
    }

    @Test
    fun `undo puts a favourite back under a free key when its own was taken meanwhile`() {
        val p =
            ProfileDoc(
                JSONObject("""{"places":[{"key":"com3","label":"COM3","to":"COM3"}],"usual":[{"place":"com3","day":1,"atMin":600}]}""")
            )
        val removed = p.removePlaceAt("COM3")!!
        p.addPlace("COM3", "KR-MRT")
        p.restorePlace(removed)
        assertEquals(listOf("COM3" to "com3-2", "KR-MRT" to "com3"), p.places.map { it.to to it.key }.sortedBy { it.first })
        assertEquals(listOf("com3-2"), p.usual.map { it.place })
    }

    @Test
    fun `an edit to a class the base no longer has is said too`() {
        val server = Server("""{"trips":[]}""")
        val gone = JSONObject("""{"day":1,"arriveByMin":600,"to":"COM3","label":"CS2030","venue":""}""")
        val r = save(server, ProfileDoc(server.load().json), "\"1\"", listOf { it.removeClass(imported = true, 0, gone) })
        assertTrue(r.missed)
    }

    @Test
    fun `a second tap on a class already removed takes nothing else`() {
        val p =
            ProfileDoc(
                JSONObject(
                    """{"manual":[{"day":1,"arriveByMin":600,"to":"COM3","label":"Gym","venue":""},{"day":2,"arriveByMin":600,"to":"COM3","label":"Choir","venue":""}]}"""
                )
            )
        val gym = p.classAt(imported = false, 0)!!
        p.removeClass(imported = false, 0, gym)
        p.removeClass(imported = false, 0, gym)
        assertEquals(listOf("Choir"), p.manual.map { it.label })
        assertTrue(p.missed)
    }

    private val wednesday = """[{"day":3,"arriveByMin":650,"to":"UTOWN","label":"GEA1000","venue":""}]"""
    private val gym: ProfileChange = { it.addManual(TimetableClass(1, 600, null, "COM3", " Gym  with\u3000Mei ", "MPSH  1 ")) }

    private fun kept(sent: JSONObject): JSONObject {
        fun row(o: JSONObject, vararg fields: Pair<String, String>) =
            JSONObject(o.toString()).also { fields.forEach { (k, v) -> if (it.optString(k) != "") it.put(k, v) } }
        fun rows(field: String) = sent.optJSONArray(field)?.let { a -> (0 until a.length()).map { a.getJSONObject(it) } }.orEmpty()
        return JSONObject(sent.toString())
            .put("clock", sent.optString("clock", "auto"))
            .put(
                "manual",
                org.json.JSONArray(
                    rows("manual")
                        .map { if (it.getInt("day") == 1) row(it, "label" to "Gym with Mei", "venue" to "MPSH 1") else it }
                        .sortedBy { it.getInt("day") }
                ),
            )
            .put("usual", org.json.JSONArray(rows("usual").sortedBy { it.getInt("day") }))
            .put("once", org.json.JSONArray(rows("once").filter { it.getString("date") >= "2026-10-07" }))
            .put("places", org.json.JSONArray(rows("places").map { row(it, "label" to it.getString("label").trim()) }))
    }

    private val everything =
        """{"manual":$wednesday,"places":[],"usual":[{"place":"com3","day":4,"atMin":600}],
            "once":[{"date":"2026-10-06","arriveByMin":600,"to":"COM3","label":"Quiz"},{"date":"2026-10-08","arriveByMin":600,"to":"COM3","label":"Quiz"}],
            "limits":{"places":12}}"""

    private val changes =
        listOf(
            gym,
            {
                it.addPlace("The very long name here and more", "PGP")
                it.restorePlace(
                    RemovedPlace(
                        0,
                        JSONObject("""{"key":"com3","label":"COM3","to":"COM3"}"""),
                        listOf(JSONObject("""{"place":"com3","day":1,"atMin":540}""")),
                    )
                )
            },
        )

    private fun saveKept(change: ProfileChange, reply: (Server) -> Tagged): Pair<Server, SavedProfile> {
        val server = Server(everything)
        val r = runBlocking {
            saveChanges(
                ProfileDoc(server.load().json),
                "\"1\"",
                listOf(change),
                { server.load() },
                { json, tag ->
                    server.save(json, tag)
                    server.profile = kept(server.profile)
                    reply(server)
                },
                today = "2026-10-07",
            )
        }
        return server to r
    }

    @Test
    fun `whatever the server tidies as it saves, a save whose reply is lost or sent twice is known as this phone's own`() {
        for (change in changes) for (failure in listOf(SocketException("cut"), ApiError(412, "the profile was changed elsewhere"))) {
            val (server, r) = saveKept(change) { throw failure }
            assertEquals("sent once", 1, server.saves.size)
            assertEquals(server.profile.toString(), r.doc.json.toString())
        }
    }

    @Test
    fun `a class someone else added is still not taken for this phone's own`() {
        val server = Server("""{"manual":$wednesday}""")
        val base = ProfileDoc(server.load().json)
        server.elsewhere {
            it.getJSONArray("manual").put(JSONObject("""{"day":1,"arriveByMin":600,"to":"COM3","label":"Choir","venue":""}"""))
        }
        val r = save(server, base, "\"1\"", listOf(gym))
        assertEquals(2, server.saves.size)
        assertEquals(3, r.doc.manual.size)
    }

    private class Settings(scope: CoroutineScope, private val server: Server) : ProfileServer {
        var token = "mine"
        var shown = ProfileDoc(server.load().json)
        val refusals = mutableListOf<Exception>()
        var saves = 0
        var beforeRead: suspend () -> Unit = {}
        private val events =
            object : ProfileSaver.Events {
                override fun sent() = Unit

                override fun shown(doc: ProfileDoc) {
                    shown = doc
                }

                override fun saved(save: SavedProfile, before: ProfileDoc?, more: Boolean) {
                    saves++
                }

                override suspend fun refused(e: Exception, by: ProfileServer) {
                    refusals += e
                }
            }
        val saver = ProfileSaver(scope, scope, { token }, { this }, events).also { it.adopt(shown, "\"${server.version}\"", token) }

        init {
            server.loads = 0
        }

        fun tap(change: ProfileChange) = saver.edit(shown, change = change)

        override suspend fun load(): Tagged {
            beforeRead()
            return server.load()
        }

        override suspend fun save(json: JSONObject, version: String?) = server.save(json, version)
    }

    private fun with(server: Server, test: suspend Settings.() -> Unit) = onScope({ Settings(it, server) }, test)

    private suspend fun rest() = repeat(10) { yield() }

    private val unsure = listOf(ApiError(500, "broken"), ApiError(502, "bad gateway"), ApiError(503, "busy"), ParseError("not JSON"))

    @Test
    fun `an error from a server that made the save is read back once and is saved`() {
        for (error in unsure) {
            val server = Server("""{"homeWalkMin":5}""")
            with(server) {
                server.lose = { throw error }
                tap(oneMoreMinute)
                rest()
                assertEquals("$error", listOf(1, 1), listOf(server.saves.size, server.loads))
                assertEquals("$error", 1 to emptyList<Exception>(), saves to refusals)
                assertEquals(6, shown.homeWalkMin)
                tap(oneMoreMinute)
                rest()
                assertEquals("the next goes from the version read", "\"2\"", server.saves.last())
            }
        }
    }

    @Test
    fun `an error from a server that did not make it is not saved, and what was read is kept`() {
        for (error in unsure) {
            val server = Server("""{"homeWalkMin":5,"walkPace":"normal"}""")
            with(server) {
                server.elsewhere { it.put("walkPace", "fast") }
                server.refuse = error
                tap(oneMoreMinute)
                rest()
                assertEquals("$error", listOf(1, 1), listOf(server.saves.size, server.loads))
                assertEquals(0 to listOf(error), saves to refusals)
                assertEquals("another device's change shows", 5 to "fast", shown.homeWalkMin to shown.walkPace)
                tap(oneMoreMinute)
                rest()
                assertEquals(listOf<String?>("\"1\"", "\"2\""), server.saves)
                assertEquals(1, server.loads)
                assertEquals(6, shown.homeWalkMin)
            }
        }
    }

    @Test
    fun `when the read fails too it says why the save did, and keeps what it had`() {
        for (error in unsure) for (read in
            listOf(UnknownHostException("offline"), ApiError(500, "read broke"), ApiError(401, "out"), ParseError("half"))) {
            val server = Server("""{"homeWalkMin":5}""")
            with(server) {
                server.refuse = error
                var reads = 0
                beforeRead = {
                    reads++
                    throw read
                }
                tap(oneMoreMinute)
                rest()
                assertEquals("$error, $read", listOf(1, 1), listOf(server.saves.size, reads))
                assertEquals(listOf(error), refusals)
                assertEquals(5, shown.homeWalkMin)
                beforeRead = {}
                tap(oneMoreMinute)
                rest()
                assertEquals("\"1\"", server.saves.last())
            }
        }
    }

    @Test
    fun `a refusal, or a save that never left, is not looked for`() {
        for (error in listOf(ApiError(400, "bad"), ApiError(413, "big"), ApiError(429, "slow down"), UnknownHostException("offline"))) {
            val server = Server("""{"homeWalkMin":5}""")
            with(server) {
                server.refuse = error
                tap(oneMoreMinute)
                rest()
                assertEquals("$error", listOf(1, 0), listOf(server.saves.size, server.loads))
                assertEquals(listOf(error), refusals)
                assertEquals(5, shown.homeWalkMin)
            }
        }
    }

    @Test
    fun `an error after a clash is read back once too`() {
        val server = Server("""{"homeWalkMin":5,"walkPace":"normal"}""")
        with(server) {
            server.elsewhere { it.put("walkPace", "fast") }
            server.lose = { throw ApiError(502, "bad gateway") }
            tap(oneMoreMinute)
            rest()
            assertEquals(listOf(2, 2), listOf(server.saves.size, server.loads))
            assertEquals(1 to emptyList<Exception>(), saves to refusals)
            assertEquals(6 to "fast", shown.homeWalkMin to shown.walkPace)
        }
    }

    @Test
    fun `a change made while the read is on its way is sent once, after it`() {
        val server = Server("""{"homeWalkMin":5,"walkPace":"normal"}""")
        with(server) {
            server.refuse = ApiError(500, "broken")
            val gate = CompletableDeferred<Unit>()
            beforeRead = { gate.await() }
            tap(oneMoreMinute)
            rest()
            tap { it.walkPace = "slow" }
            rest()
            assertEquals(1, server.saves.size)
            gate.complete(Unit)
            rest()
            assertEquals(listOf(2, 1), listOf(server.saves.size, server.loads))
            assertEquals(5 to "slow", shown.homeWalkMin to shown.walkPace)
            assertEquals("slow", server.profile.getString("walkPace"))
        }
    }

    @Test
    fun `an account changed during the read keeps, shows and says nothing of the first`() {
        for (adopted in listOf(true, false)) for (made in listOf(true, false)) {
            val server = Server("""{"homeWalkMin":5}""")
            with(server) {
                if (made) server.lose = { throw ApiError(500, "broken") } else server.refuse = ApiError(500, "broken")
                val gate = CompletableDeferred<Unit>()
                beforeRead = { gate.await() }
                tap(oneMoreMinute)
                rest()
                token = "another"
                val theirs = ProfileDoc(JSONObject("""{"homeWalkMin":2}"""))
                if (adopted) saver.adopt(theirs, "\"7\"", "another")
                shown = theirs
                gate.complete(Unit)
                rest()
                assertEquals(2, shown.homeWalkMin)
                assertEquals(0 to emptyList<Exception>(), saves to refusals)
                assertFalse(saver.saving)
                assertEquals(1, server.saves.size)
            }
        }
    }

    @Test
    fun `yesterday's one-off trip, gone from the server, does not make a save look lost`() {
        val yesterday = OfflineDay.sgtDate(System.currentTimeMillis() - 86_400_000)
        val once = """[{"date":"$yesterday","arriveByMin":600,"to":"COM3","label":"Quiz"}]"""
        val server = Server("""{"homeWalkMin":5,"once":$once}""")
        with(server) {
            server.lose = {
                server.profile.put("once", JSONArray())
                throw SocketException("reset")
            }
            tap(oneMoreMinute)
            rest()
            assertEquals(listOf(1, 1, 1), listOf(server.saves.size, server.loads, saves))
        }
    }
}
