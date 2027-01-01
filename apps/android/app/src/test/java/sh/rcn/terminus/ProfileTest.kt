package sh.rcn.terminus

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ProfileTest {
    init {
        TestStrings.install()
    }

    @Test
    fun `a link shared from NUSMods is found in the sentence around it`() {
        val shared = "My timetable: https://nusmods.com/timetable/sem-1/share?CS2030=LEC:1,TUT:03&MA1521=LEC:1."
        assertEquals("https://nusmods.com/timetable/sem-1/share?CS2030=LEC:1,TUT:03&MA1521=LEC:1", nusmodsLink(shared))
        assertNull(nusmodsLink("https://example.com/timetable"))
        assertNull(nusmodsLink(null))
    }

    @Test
    fun `place keys follow the account page and never collide`() {
        assertEquals("gym", placeKey("Gym", emptyList()))
        assertEquals("science-library", placeKey("Science Library!", emptyList()))
        assertEquals("gym-2", placeKey("gym", listOf("gym")))
        assertEquals("gym-3", placeKey("gym", listOf("gym", "gym-2")))
        assertEquals("place", placeKey("!!!", emptyList()))
    }

    @Test
    fun `edits keep fields this version does not know about`() {
        val p = ProfileDoc(JSONObject("""{"home":{"stops":["PGP"]},"futureField":42,"places":[]}"""))
        p.setHomeStops(listOf("UTOWN", "UTOWN", "COM3", "KR-MRT", "PGP"))
        p.addPlace("Gym", "UTOWN")
        p.markSeen("onboarding")
        p.markSeen("onboarding")
        assertEquals(listOf("UTOWN", "COM3", "KR-MRT"), p.homeStops)
        assertEquals(42, p.json.getInt("futureField"))
        assertEquals(listOf("onboarding"), p.seen)
        assertEquals("gym", p.places.single().key)
    }

    @Test
    fun deferredVenuesSurviveReloadAndAreOnlyResolvedOnce() {
        val row = """{"module":"CS2030","day":3,"arriveByMin":540,"endMin":660,"venue":"DUKENUS","offCampus":true}"""
        val saved = ProfileDoc(JSONObject("""{"unresolved":[$row]}"""))
        val reopened = saved.copy()
        val u = reopened.unplaced.single()
        assertTrue(u.offCampus)
        reopened.resolve(u, null)
        assertTrue(reopened.copy().unplaced.isEmpty())
        reopened.resolve(u, "UTOWN")
        assertTrue(reopened.missed)
        assertTrue(reopened.trips.isEmpty())
        saved.resolve(u, "COM3")
        saved.resolve(u, "UTOWN")
        assertEquals("COM3", saved.copy().trips.single().to)
        assertTrue(saved.unplaced.isEmpty())
    }

    @Test
    fun aPlacedVenueIsAnImportedClassThatKeepsItsWeeks() {
        val gym = """{"day":1,"arriveByMin":600,"to":"UTOWN","label":"Gym","venue":""}"""
        val lab = """{"day":2,"arriveByMin":600,"to":"COM3","label":"CS2030 @ COM1","venue":"COM1-0204","weeks":[1,3]}"""
        for (weeks in listOf("[2,4,6]", """{"start":"2027-01-11","end":"2027-03-01","weekInterval":2}""", null)) {
            val more = weeks?.let { ""","weeks":$it""" }.orEmpty()
            val row = """{"module":"FE5214","venue":"E-Hybrid_B","day":3,"arriveByMin":540,"endMin":600$more}"""
            val p = ProfileDoc(JSONObject("""{"trips":[$lab],"manual":[$gym],"unresolved":[$row]}"""))
            p.resolve(p.unplaced.single(), "COM3")
            val placed = """{"day":3,"arriveByMin":540,"endMin":600,"to":"COM3","label":"FE5214 @ E-Hybrid_B","venue":"E-Hybrid_B"$more}"""
            val expected = JSONObject("""{"trips":[$lab,$placed],"manual":[$gym],"unresolved":[]}""")
            assertTrue(p.json.toString(), sameJson(expected, p.json))
            assertFalse(p.missed)
        }
    }

    @Test
    fun aSkippedClassCanBeRestoredOnceAsItWas() {
        val row = """{"module":"FE5214","venue":"E-Hybrid_B","day":3,"arriveByMin":540,"weeks":[2,4]}"""
        val other = """{"module":"CS2030","venue":"X1","day":1,"arriveByMin":600,"skipped":true}"""
        val p = ProfileDoc(JSONObject("""{"unresolved":[$row,$other]}"""))
        val before = p.copy()
        val u = p.unplaced.single()
        p.resolve(u, null)
        assertEquals(listOf("FE5214", "CS2030"), p.copy().skipped.map { it.module })
        assertTrue(p.unplaced.isEmpty())
        p.restoreSkipped(u)
        assertTrue(p.json.toString(), sameJson(before.json, p.json))
        assertEquals(listOf(u), p.unplaced)
        assertFalse(p.missed)
        p.restoreSkipped(u)
        assertTrue(p.missed)
        assertTrue(sameJson(before.json, p.json))
    }

    @Test
    fun aLongTimetableNameMatchesTheSavedLabel() {
        val p = ProfileDoc(JSONObject())
        val name = "National University Hospital"
        p.addPlace(name, "NUH")
        assertEquals(p.placeLabel(name), p.places.single().label)
        assertFalse(p.placeLabel(name) == name)
    }

    @Test
    fun undoOnlyAppliesWhileThePlaceIsMissingAndThereIsRoom() {
        val p = ProfileDoc(JSONObject("""{"limits":{"places":1}}"""))
        p.addPlace("Gym", "UHALL")
        val before = p.copy()
        val removed = p.removePlaceAt("UHALL")!!
        assertTrue(removed.canRestore(p))
        assertFalse(removed.canRestore(before))
        assertFalse(removed.canRestore(null))
        p.addPlace("UTown", "UTOWN")
        assertFalse(removed.canRestore(p))
    }

    @Test
    fun `undoing a removed favourite puts it back where it was, with its usual times`() {
        val p =
            ProfileDoc(
                JSONObject(
                    """{"places":[{"key":"a","label":"A","to":"COM3"},{"key":"b","label":"B","to":"KR-MRT","icon":"x"},{"key":"c","label":"C","to":"PGP"}],"usual":[{"place":"b","day":1,"atMin":600},{"place":"c","day":2,"atMin":540}]}"""
                )
            )
        val removed = p.removePlace("b")!!
        assertEquals(listOf("a", "c"), p.places.map { it.key })
        assertEquals(listOf("c"), p.usual.map { it.place })
        p.restorePlace(removed)
        assertEquals(listOf("a", "b", "c"), p.places.map { it.key })
        assertEquals("x", p.json.getJSONArray("places").getJSONObject(1).getString("icon"))
        assertEquals(setOf("b", "c"), p.usual.map { it.place }.toSet())
        p.restorePlace(removed)
        assertEquals(3, p.places.size)
        assertNull(p.removePlace("nope"))
    }

    @Test
    fun `removing a usual time keeps the others as the server sent them`() {
        val p = ProfileDoc(JSONObject("""{"usual":[{"place":"b","day":1,"atMin":600,"note":"gym"},{"place":"c","day":2,"atMin":540}]}"""))
        p.removeUsual(UsualTime("c", 2, 540))
        assertEquals(listOf("b"), p.usual.map { it.place })
        assertEquals("gym", p.json.getJSONArray("usual").getJSONObject(0).getString("note"))
    }

    @Test
    fun `no stops means no home, and a class added by hand can be removed`() {
        val p = ProfileDoc(JSONObject())
        p.setHomeStops(emptyList())
        assertTrue(p.json.isNull("home"))
        p.addManual(TimetableClass(1, 9 * 60, 10 * 60, "COM3", "Gym", ""))
        assertEquals(600, p.manual.single().endMin)
        p.removeClass(imported = false, 0, p.classAt(imported = false, 0)!!)
        assertTrue(p.manual.isEmpty())
    }

    @Test
    fun `a class has to end after it starts`() {
        assertTrue(TimetableClass.endsTooSoon(600, 540))
        assertTrue(TimetableClass.endsTooSoon(600, 600))
        assertFalse(TimetableClass.endsTooSoon(600, 601))
        assertFalse("no end given", TimetableClass.endsTooSoon(600, null))
        assertFalse(TimetableClass.endsTooSoon(null, 540))
        val form = java.io.File("src/main/java/sh/rcn/terminus/ui/Settings.kt").readText().substringAfter("private fun AddClass(")
        assertTrue("Add waits for it", "enabled = start != null && !tooSoon &&" in form.substringBefore("@Composable"))
    }

    @Test
    fun `the end picker opens an hour after the start, or at the last minute of the day`() {
        val cases = listOf(0 to 60, 720 to 780, 1350 to 1410, 1380 to 1439, 1410 to 1439, 1435 to 1439, 1438 to 1439, 1439 to null)
        for ((start, end) in cases) {
            assertEquals("from $start", end, TimetableClass.suggestedEnd(start))
            assertFalse("from $start", TimetableClass.endsTooSoon(start, end))
        }
        val form = java.io.File("src/main/java/sh/rcn/terminus/ui/Settings.kt").readText().substringAfter("private fun AddClass(")
        assertTrue(
            "an end already chosen comes first",
            "val firstEnd = end ?: TimetableClass.suggestedEnd(start ?: USUAL_START_MIN)" in form,
        )
        assertTrue("Ends opens there", "initial = { firstEnd ?: USUAL_START_MIN }" in form.substringBefore("@Composable"))
    }

    @Test
    fun `settings stay inside what the server accepts`() {
        val p = ProfileDoc(JSONObject())
        p.homeWalkMin = 45
        p.gapHours = 0.0
        assertEquals(30, p.homeWalkMin)
        assertEquals(0.5, p.gapHours, 0.0)
    }

    @Test
    fun `times read in either style`() {
        assertEquals("09:05", hhmm(545))
        assertEquals("9:05 AM", hhmm12(545))
        assertEquals("12 PM", hhmm12(720))
        assertEquals("12:30 AM", hhmm12(30))
    }

    @Test
    fun `later today starts half an hour from now on campus`() {
        assertEquals(14 * 60 + 45, soonOnCampus(java.time.Instant.parse("2026-10-01T06:12:00Z").toEpochMilli()))
        assertEquals(23 * 60 + 55, soonOnCampus(java.time.Instant.parse("2026-10-01T15:40:00Z").toEpochMilli()))
    }

    @Test
    fun `a time to arrive by is today on campus and still to come`() {
        val now = java.time.Instant.parse("2026-10-01T16:30:00Z").toEpochMilli()
        assertEquals(java.time.Instant.parse("2026-10-02T06:05:00Z").toEpochMilli(), todayOnCampus(14 * 60 + 5, now))
        assertNull(todayOnCampus(30, now))
        assertNull(todayOnCampus(0, now))
    }

    @Test
    fun `later today is never a time already past`() {
        fun at(clock: String) = soonOnCampus(java.time.Instant.parse("2026-10-01T${clock}:30Z").toEpochMilli())
        assertEquals(23 * 60 + 55, at("15:54"))
        assertEquals(23 * 60 + 56, at("15:55"))
        assertEquals(23 * 60 + 58, at("15:57"))
        assertEquals(23 * 60 + 59, at("15:58"))
        assertNull("no minute of today is left", at("15:59"))
        assertEquals(30, at("16:00"))
    }

    private fun favourites(n: Int) =
        ProfileDoc(
            JSONObject("""{"limits":{"places":12}}""")
                .put("places", org.json.JSONArray((1..n).map { JSONObject().put("key", "p$it").put("label", "P$it").put("to", "S$it") }))
        )

    @Test
    fun `a favourite over the limit is refused, new or put back`() {
        val room = favourites(11)
        room.addPlace("Gym", "UTOWN")
        assertEquals(12, room.places.size)
        assertFalse(room.placesFull)
        room.addPlace("Gym", "UTOWN")
        assertFalse("already there", room.placesFull)
        room.addPlace("Lab", "COM3")
        assertEquals(12, room.places.size)
        assertTrue(room.placesFull)
        val removed = favourites(12).removePlaceAt("S1")!!
        val full = favourites(12).also { it.json.getJSONArray("places").getJSONObject(0).put("to", "KR-MRT") }
        full.restorePlace(removed)
        assertEquals(12, full.places.size)
        assertTrue(full.placesFull)
    }
}
