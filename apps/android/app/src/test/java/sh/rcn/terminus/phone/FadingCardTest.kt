package sh.rcn.terminus.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import sh.rcn.terminus.*
import sh.rcn.terminus.Target
import sh.rcn.terminus.ui.UiState

class FadingCardTest {
    private val utown = Target.SavedPlace("utown")
    private val home = Target.SavedPlace("home")
    private val card = NextAnswer.parse(Server().card())
    private val open = UiState(paired = true, answers = mapOf(Target.Plan to card))

    @Test
    fun tappingEvenTheSameDestinationIsANewSelectionButRefreshingIsNot() {
        val p = RealPhone()
        val vm = p.vm
        assertEquals(false, vm.state.value.revealTarget)
        vm.select(utown)
        assertEquals(true, vm.state.value.revealTarget)
        vm.revealed(utown)
        Net.settle()
        p.answerCard(p.cards().single(), Fate.Taken)
        assertEquals(false, vm.state.value.revealTarget)
        vm.select(utown)
        assertEquals(true, vm.state.value.revealTarget)
        vm.select(home)
        vm.revealed(utown)
        assertEquals(true, vm.state.value.revealTarget)
        vm.revealed(home)
        assertEquals(false, vm.state.value.revealTarget)
        close(vm)
    }

    @Test
    fun theOldCardFadesOnlyUntilThereIsANewOne() {
        val chosen = open.choosing(utown)
        assertEquals(listOf(null, card), listOf(chosen.answer, chosen.fadingCard))
        assertEquals("a second place", card, chosen.choosing(home).fadingCard)
        assertNull(chosen.copy(answers = chosen.answers + (utown to card)).fadingCard)
        assertNull("a place already loaded", chosen.choosing(Target.Plan).fadingCard)
        assertNull("the next account", chosen.withoutAccount().fadingCard)
    }

    @Test
    fun choosingAPlaceHoldsTheOldCardForAMoment() {
        val p = RealPhone()
        val now = { p.vm.state.value }
        p.vm.select(utown)
        assertNotNull(now().fadingCard)
        assertNull(now().answer)
        Net.settle()
        p.answerCard(p.cards().single(), Fate.Taken)
        assertNotNull(now().answer)
        assertNull(now().fadingCard)
        p.vm.select(home)
        assertNotNull(now().fadingCard)
        Thread.sleep(200)
        Net.settle()
        assertEquals("with no reply", listOf(null, null), listOf(now().answer, now().fadingCard))
        p.vm.select(Target.Plan)
        assertNull("already loaded", now().fadingCard)
        p.vm.select(home)
        assertNotNull(now().fadingCard)
        p.vm.signedOut()
        assertNull("signed out", now().fadingCard)
        close(p.vm)
    }
}
