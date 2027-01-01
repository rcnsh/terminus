package sh.rcn.terminus.ui

import android.app.Application
import android.location.Location
import android.os.SystemClock
import androidx.annotation.StringRes
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.job
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import sh.rcn.terminus.Api
import sh.rcn.terminus.ApiError
import sh.rcn.terminus.BusRow
import sh.rcn.terminus.Campus
import sh.rcn.terminus.CardAction
import sh.rcn.terminus.CrashReports
import sh.rcn.terminus.DayAsk
import sh.rcn.terminus.DayItem
import sh.rcn.terminus.DayPlan
import sh.rcn.terminus.Destination
import sh.rcn.terminus.Destinations
import sh.rcn.terminus.DoubtedSkip
import sh.rcn.terminus.FirstFix
import sh.rcn.terminus.Fix
import sh.rcn.terminus.Fixes
import sh.rcn.terminus.KeptCard
import sh.rcn.terminus.KeptDay
import sh.rcn.terminus.L
import sh.rcn.terminus.LaunchAsk
import sh.rcn.terminus.LeaveAlerts
import sh.rcn.terminus.LiveService
import sh.rcn.terminus.Locator
import sh.rcn.terminus.MapFiles
import sh.rcn.terminus.NearHome
import sh.rcn.terminus.NearbyStop
import sh.rcn.terminus.NextAnswer
import sh.rcn.terminus.OfflineDay
import sh.rcn.terminus.Outdated
import sh.rcn.terminus.ParseError
import sh.rcn.terminus.Place
import sh.rcn.terminus.PlacedAsk
import sh.rcn.terminus.Pull
import sh.rcn.terminus.PullOutcome
import sh.rcn.terminus.Push
import sh.rcn.terminus.R
import sh.rcn.terminus.RestoreTicket
import sh.rcn.terminus.Seen
import sh.rcn.terminus.ServerClock
import sh.rcn.terminus.Servers
import sh.rcn.terminus.Session
import sh.rcn.terminus.SessionState
import sh.rcn.terminus.SharedFix
import sh.rcn.terminus.Store
import sh.rcn.terminus.Target
import sh.rcn.terminus.TokenNotKept
import sh.rcn.terminus.UpdateRequired
import sh.rcn.terminus.Wait
import sh.rcn.terminus.WaitForFix
import sh.rcn.terminus.Waits
import sh.rcn.terminus.deviceName
import sh.rcn.terminus.hour12
import sh.rcn.terminus.isNewer
import sh.rcn.terminus.onceTaken
import sh.rcn.terminus.widget.Refresher
import sh.rcn.terminus.widget.WidgetModes
import sh.rcn.terminus.widget.forgetWidgets
import sh.rcn.terminus.widget.redrawWidgets

data class UiState(
    val paired: Boolean = false,
    val generation: Int = 0,
    val target: Target = Target.Plan,
    val revealTarget: Boolean = false,
    val answers: Map<Target, NextAnswer> = emptyMap(),
    val leavingCard: NextAnswer? = null,
    val rawAnswers: Map<Target, String> = emptyMap(),
    val nearby: List<NearbyStop>? = null,
    val nearHome: NearHome? = null,
    val nearbyLoading: Boolean = false,
    val nearbyFinding: Boolean = false,
    val nearbyError: String? = null,
    val nearbyFetchedAt: Long? = null,
    val nearbyAskedAt: Long? = null,
    val places: List<Place> = emptyList(),
    val added: List<Destinations.Dest> = emptyList(),
    val loading: Boolean = false,
    val finding: Boolean = false,
    val settledAt: Long? = null,
    val error: String? = null,
    val fetchedAt: Long? = null,
    val askedAt: Long? = null,
    val pairing: Boolean = false,
    val pairError: String? = null,
    val justPaired: Boolean = false,
    @StringRes val signedOut: Int? = null,
    val destinations: List<Destination> = emptyList(),
    val pendingPair: PendingPair? = null,
    val restore: Restore? = null,
    val update: String? = null,
    val leaveAlerts: Boolean = false,
    val liveUpdates: Boolean = false,
    val reportSending: Boolean = false,
    val reportResult: String? = null,
    val reportSent: Boolean = false,
    val day: DayPlan? = null,
    val dayAt: Long? = null,
    val dayExpected: Boolean = false,
    val dayFailed: Boolean = false,
    val presses: List<Press> = emptyList(),
    val updateRequired: Boolean = false,
) {
    val answer: NextAnswer?
        get() = answers[target]

    val fadingCard: NextAnswer?
        get() = leavingCard.takeIf { answer == null }

    val nextAnswer: NextAnswer?
        get() = answer.takeIf { target == Target.Plan }

    val automaticStart: String?
        get() = answer?.searchFrom?.takeIf { target.from == null } ?: answers[Target.Plan]?.searchFrom

    fun labelOf(end: Target.End): String =
        when (end) {
            is Target.Code -> end.label
            is Target.SavedPlace -> places.find { it.key == end.key }?.label ?: end.key
        }

    val hasDay: Boolean
        get() = day != null && (day.items.isNotEmpty() || removed.isNotEmpty())

    val today: Today
        get() {
            val cardToCome = loading && askedAt == null
            return when {
                hasDay -> Today.Rows
                !dayExpected || target != Target.Plan || (day != null && !cardToCome) -> Today.None
                dayFailed -> Today.Blank
                else -> Today.Waiting
            }
        }

    fun withoutEarlierDay(now: Long): UiState {
        val earlier = answers.values.any { KeptCard.toShow(it, now) == null } || (day != null && KeptCard.today(day, now) == null)
        return if (earlier) onlyTodays(now) else this
    }

    fun onlyTodays(now: Long): UiState {
        val current = answers.filterValues { KeptCard.toShow(it, now) != null }
        val gone = target !in current
        return copy(
            answers = current,
            rawAnswers = rawAnswers.filterKeys { it in current },
            fetchedAt = fetchedAt.takeIf { !gone },
            askedAt = askedAt.takeIf { !gone },
            day = KeptCard.today(day, now),
            dayAt = dayAt?.takeIf { !KeptCard.ahead(it, now) },
            dayExpected = if (day == null) dayExpected else KeptCard.dayExpected(day, now),
            error = error.takeIf { !gone },
        )
    }

    fun refreshFailed(at: Target) = answers[at]?.let { copy(answers = answers + (at to it.copy(refreshFailed = true))) } ?: this

    fun refreshFailed(kept: NextAnswer) = if (answers[Target.Plan]?.copy(refreshFailed = true) == kept) refreshFailed(Target.Plan) else this

    fun failed(at: Target, said: String?) = refreshFailed(at).let { if (at == target) it.copy(error = said) else it }

    fun answered(at: Target, answer: NextAnswer, raw: String, fetchedAt: Long): UiState {
        val shown = at == target
        return copy(
            answers = answers + (at to answer),
            rawAnswers = rawAnswers + (at to raw),
            fetchedAt = if (shown) fetchedAt else this.fetchedAt,
            error = error.takeIf { !shown },
        )
    }

    fun choosing(next: Target) =
        copy(
            target = next,
            revealTarget = true,
            error = null,
            leavingCard = if (answers[next] == null) answer ?: leavingCard else null,
        )

    fun withoutPairError() = copy(pairError = null, signedOut = null)

    fun withoutAccount() =
        copy(
            target = Target.Plan,
            revealTarget = false,
            answers = emptyMap(),
            leavingCard = null,
            rawAnswers = emptyMap(),
            nearby = null,
            nearHome = null,
            nearbyError = null,
            nearbyFetchedAt = null,
            nearbyAskedAt = null,
            places = emptyList(),
            day = null,
            dayAt = null,
            dayExpected = true,
            dayFailed = false,
            presses = emptyList(),
            fetchedAt = null,
            askedAt = null,
        )
}

enum class Today {
    None,
    Waiting,
    Blank,
    Rows,
}

data class PendingPair(val code: String, val from: String, val already: Boolean = false, val replaces: Boolean = false)

sealed interface Restore {
    data object Asking : Restore

    data class Failed(val why: String) : Restore
}

class MainViewModel(app: Application) : AndroidViewModel(app) {
    private val store = Store(app)

    private val account = SupervisorJob(viewModelScope.coroutineContext[Job])
    private val _state: MutableStateFlow<UiState>
    private var shown = store.session.value

    init {
        store.forgetEmail()
        val signedOut = Session.message(store.takeSignedOut())
        val paired = shown !is SessionState.SignedOut
        if (!paired && store.hasLeftovers()) Session.clearLeftovers(app)
        val last = if (paired) store.lastAnswer() else null
        val now = ServerClock.now()
        val (keptDay, keptDayAt) = store.lastDay() ?: (null to 0L)
        _state =
            MutableStateFlow(
                UiState(
                        paired = paired,
                        generation = shown.generation,
                        places = last?.first?.places.orEmpty(),
                        added = store.addedPlaces,
                        leaveAlerts = store.leaveAlerts && LeaveAlerts.canNotify(app, LeaveAlerts.CHANNEL),
                        liveUpdates = store.liveUpdates && LeaveAlerts.canNotify(app, LiveService.CHANNEL),
                        day = KeptCard.today(keptDay, now),
                        dayAt = KeptCard.listAt(keptDayAt),
                        dayExpected = KeptCard.dayExpected(keptDay, now),
                        signedOut = signedOut,
                        restore = if (store.ticketToTrade != null) Restore.Asking else null,
                        updateRequired = Outdated.required,
                    )
                    .let { s ->
                        KeptCard.toShow(last?.first, now)?.let { s.copy(answers = mapOf(Target.Plan to it), fetchedAt = last?.second) } ?: s
                    }
            )
        viewModelScope.launch(Dispatchers.Main) { store.session.collect { follow(it) } }
    }

    private fun follow(now: SessionState = store.session.value) {
        val before = shown
        if (now == before) return
        shown = now
        if (now.generation == before.generation) {
            if (now is SessionState.SettingUp) {
                endAccount()
                _state.update { it.withoutAccount() }
            } else if (now is SessionState.Paired) _state.update { it.copy(pendingPair = it.pendingPair?.copy(replaces = true)) }
            return
        }
        endAccount()
        val setupStarted = now is SessionState.SettingUp && before is SessionState.SignedOut
        val keepChecking = checking?.isActive == true && (setupStarted || (now is SessionState.Paired && restoring?.isActive == true))
        if (!keepChecking) checking?.cancel()
        when (now) {
            is SessionState.SignedOut -> {
                Waits.left()
                store.takeSignedOut()
                _state.value = UiState(paired = false, signedOut = Session.message(now.reason))
            }
            is SessionState.SettingUp ->
                _state.update {
                    it.copy(
                            paired = true,
                            generation = now.generation,
                            restore = null,
                            signedOut = null,
                            pairing = keepChecking,
                            justPaired = false,
                            pairError = null,
                            pendingPair = it.pendingPair?.takeIf { setupStarted }?.copy(replaces = true),
                        )
                        .withoutAccount()
                }
            is SessionState.Paired -> {
                _state.update {
                    it.copy(
                            paired = true,
                            generation = now.generation,
                            pendingPair = null,
                            pairing = keepChecking,
                            justPaired = false,
                            pairError = null,
                            restore = null,
                            signedOut = null,
                        )
                        .withoutAccount()
                }
            }
        }
    }

    init {
        viewModelScope.launch {
            MapFiles.onCampusChange({ _state.value.destinations.isNotEmpty() }, { Campus.parse(it).destinations }) { list, lang ->
                destinationsLoad.took(lang)
                _state.update { it.copy(destinations = list) }
            }
        }
    }

    init {
        viewModelScope.launch {
            Store.answerChanges.collect { store.failedAnswer()?.let { kept -> _state.update { it.refreshFailed(kept) } } }
        }
    }

    fun forgetEarlierDays() {
        val now = ServerClock.now()
        _state.update { it.onlyTodays(now) }
    }

    fun dayEnded() {
        val now = ServerClock.now()
        _state.update { it.withoutEarlierDay(now) }
    }

    val state: StateFlow<UiState> = _state

    private val _sending = MutableStateFlow(false)
    val sending: StateFlow<Boolean> = _sending

    private val _choice = MutableStateFlow<BusChoice?>(null)
    val choice: StateFlow<BusChoice?> = _choice
    private val _lostChoice = MutableStateFlow<LostChoice?>(null)
    val lostChoice: StateFlow<LostChoice?> = _lostChoice
    private val _skipped = MutableStateFlow<Skipped?>(null)
    val skipped: StateFlow<Skipped?> = _skipped
    private val _lostPress = MutableStateFlow<LostPress?>(null)
    val lostPress: StateFlow<LostPress?> = _lostPress
    private var newestSkip = 0

    private val wire = LinkWatch(app)
    val link: StateFlow<Link> = wire.link

    override fun onCleared() = wire.stop()

    private val fixes =
        object : Fixes {
            private var last: Location? = null
            private val shared =
                SharedFix(viewModelScope) { precise -> Locator.fresh(getApplication(), precise)?.also { last = it }?.let(Locator::fixOf) }

            override fun known(): Fix? {
                val ctx = getApplication<Application>()
                if (!Locator.hasForeground(ctx)) return null
                return listOfNotNull(last, Locator.lastKnown(ctx))
                    .maxByOrNull { it.time }
                    ?.let(Locator::fixOf)
                    ?.takeIf { it.ageMs < FirstFix.KNOWN_MS }
            }

            override fun recent(): Fix? {
                if (!Locator.hasForeground(getApplication())) return null
                val own = last?.let(Locator::fixOf)?.takeIf { it.ageMs < FirstFix.RECENT_MS }
                return own ?: Locator.lastKnown(getApplication(), maxAgeMs = FirstFix.RECENT_MS)?.let(Locator::fixOf)
            }

            override fun fresh() = fresh(highAccuracy = false)

            fun fresh(highAccuracy: Boolean): Deferred<Fix?>? {
                val ctx = getApplication<Application>()
                if (!Locator.hasForeground(ctx)) return null
                return shared.request(highAccuracy && Locator.hasPrecise(ctx))
            }
        }

    private val asks = CoroutineScope(viewModelScope.coroutineContext + account)

    private val cards =
        PlacedAsk(
            asks,
            fixes,
            finding = { on -> _state.update { it.copy(finding = on) } },
            settled = {
                day.cardSettled()
                _state.update { it.copy(settledAt = SystemClock.uptimeMillis()) }
            },
        )

    internal val launch = LaunchAsk(load = { load() }, asking = { cards.asking })

    private val day: DayAsk =
        DayAsk(fixComing = { cards.settling }, keptAt = { Store.dayAt }, now = SystemClock::elapsedRealtime, send = ::loadDay)

    private val nearbyFixes =
        object : Fixes by fixes {
            override fun fresh() = fixes.fresh(highAccuracy = nearbyOpen)
        }

    private val boards =
        PlacedAsk(
            asks,
            nearbyFixes,
            finding = { on -> _state.update { it.copy(nearbyFinding = on) } },
            settled = {},
            requireUsable = { nearbyOpen && Locator.hasPrecise(getApplication()) },
        )

    private val cardWaits = arrayOf(Seen(Wait.FirstCard), Seen(Wait.TabSwitch, Tab.Now.name))
    private val freshCardWaits =
        arrayOf(Seen(Wait.FreshCard), Seen(Wait.TabFresh, Tab.Now.name), Seen(Wait.OnboardingCard), Seen(Wait.PlaceCard))

    private fun noCard() {
        Waits.drop(*freshCardWaits, Seen(Wait.CardSettled))
        if (_state.value.answer == null) Waits.drop(*cardWaits)
    }

    private fun noStops() {
        Waits.drop(Seen(Wait.TabFresh, Tab.Buses.name))
        if (_state.value.nearby == null) Waits.drop(Seen(Wait.TabSwitch, Tab.Buses.name))
    }

    private fun dropSecondAsks() {
        cards.dropSecond()
        day.drop()
        boards.dropSecond()
        Waits.drop(Seen(Wait.CardSettled))
    }

    fun leftTab() = dropSecondAsks()

    private var nearbyOpen = false

    fun nearbyShown(on: Boolean) {
        nearbyOpen = on
        if (!on) {
            if (boards.holding) {
                boards.drop()
                _state.update { it.copy(nearbyLoading = false) }
            } else boards.dropSecond()
        }
    }

    private val answeredAt = mutableMapOf<Target, Long>()
    private val order = AnswerOrder<Target>()

    private var nearbyAnsweredAt: Long? = null
    private var nearbyAllowed: Boolean? = null

    internal fun nearbyFreshAt(allowed: Boolean): Long? = nearbyAnsweredAt.takeIf { nearbyAllowed == allowed && !boards.followUpDropped }

    private var leftPairing = false

    fun openPairing() {
        leftPairing = false
    }

    fun pairingShown() = _state.update { it.copy(justPaired = false) }

    fun leavePairing() {
        leftPairing = true
        forgetFailedPair()
    }

    private var checking: Job? = null

    fun checkPair(code: String, answers: Boolean) {
        follow()
        if (_state.value.pairing) return
        leftPairing = false
        _state.update { it.withoutPairError().copy(pairing = true) }
        viewModelScope.launch {
            checking = coroutineContext.job
            restoring?.join()
            follow()
            val asker = store.token
            val maker = pairingStep { Api(asker).pairCheck(code) } ?: return@launch
            if (leftPairing) return@launch _state.update { it.copy(pairing = false) }
            val current = store.token
            if (current != asker && (asker != null || !store.needsSetup)) return@launch _state.update { it.copy(pairing = false) }
            val replaces = answers || store.setupAnswers || (current != null && (current != asker || !store.needsSetup))
            _state.update { it.copy(pairing = false, pendingPair = PendingPair(code, maker.name, maker.paired, replaces)) }
        }
    }

    fun pair(confirmation: PendingPair) = pair(confirmation.code, confirmation)

    internal fun pair(code: String, confirmation: PendingPair? = null) {
        val (previous, generation) =
            synchronized(Store) {
                follow()
                if (_state.value.pairing || (confirmation != null && _state.value.pendingPair !== confirmation)) return
                if (confirmation != null && !confirmation.replaces && store.setupAnswers) {
                    _state.update { it.copy(pendingPair = confirmation.copy(replaces = true)) }
                    return
                }
                store.token to shown.generation
            }
        leftPairing = false
        _state.update { it.withoutPairError().copy(pairing = true, pendingPair = null) }
        viewModelScope.launch {
            val server = Servers.base
            val installed =
                pairingStep(generation) {
                    val token = store.tokenRoom.before { Api(null).pair(code, deviceName(), server, replacing = previous != null) }
                    val pending = previous?.let { withContext(Dispatchers.IO) { store.stageLogout(token, server) } }
                    try {
                        if (previous != null) Api(token).activatePairing(server)
                        withContext(Dispatchers.IO) {
                            synchronized(Store) {
                                token.takeIf {
                                    store.session.value.generation == generation &&
                                        Servers.base == server &&
                                        store.pairWith(token, replacing = previous, pending = pending)
                                }
                            }
                        }
                    } finally {
                        if (pending != null) Session.giveBack(getApplication(), pending)
                    }
                }
            if (installed != null) nowPaired(installed, pairedHere = true)
            else if (store.session.value.generation == generation) _state.update { it.copy(pairing = false) }
        }
    }

    private suspend fun <T : Any> pairingStep(generation: Int? = null, ask: suspend () -> T?): T? {
        val failure =
            try {
                return ask()
            } catch (e: CancellationException) {
                throw e
            } catch (e: TokenNotKept) {
                e.said()
            } catch (e: ParseError) {
                L.s(R.string.unexpected_answer).takeIf { !leftPairing }
            } catch (e: ApiError) {
                e.message.takeIf { !leftPairing }
            } catch (e: Exception) {
                L.s(R.string.cant_reach).takeIf { !leftPairing }
            }
        if (generation == null || store.session.value.generation == generation)
            _state.update { it.copy(pairing = false, pairError = failure) }
        return null
    }

    private suspend fun nowPaired(token: String, pairedHere: Boolean = false) {
        follow()
        if (store.token != token) return
        if (pairedHere) _state.update { it.copy(justPaired = true) }
        load(ahead = true)
        runCatching { forgetWidgets(getApplication(), shown.generation) }
        if (store.token != token) return
        Refresher.schedule(getApplication())
        runCatching { Push.sync(getApplication()) }
        keepRestoreTicket()
    }

    private var restoring: Job? = null

    init {
        if (_state.value.restore != null) restore()
    }

    fun restore() {
        if (restoring?.isActive == true || _state.value.pairing) return
        _state.update { it.copy(restore = Restore.Asking) }
        restoring = viewModelScope.launch {
            val ticket = withContext(Dispatchers.IO) { store.ticketToTrade } ?: return@launch leaveRestore()
            val failure =
                try {
                    val restored = store.tokenRoom.before { Api(null).restore(ticket, deviceName()) }
                    if (withContext(Dispatchers.IO) { store.restoreWith(restored) }) nowPaired(restored.token)
                    else withContext(Dispatchers.IO) { Session.giveBack(getApplication(), store.stageLogout(restored.token, Servers.base)) }
                    return@launch leaveRestore()
                } catch (e: CancellationException) {
                    throw e
                } catch (e: TokenNotKept) {
                    e.said()
                } catch (e: ApiError) {
                    if (e.status == 400) {
                        withContext(Dispatchers.IO) { store.forgetRefusedTicket(ticket) }
                        return@launch leaveRestore()
                    }
                    e.message
                } catch (e: Exception) {
                    L.s(R.string.cant_reach)
                }
            if (!store.paired) _state.update { it.copy(restore = Restore.Failed(failure.orEmpty())) }
        }
    }

    fun leaveRestore() = _state.update { it.copy(restore = null) }

    private fun keepRestoreTicket() {
        viewModelScope.launch { RestoreTicket.keep(getApplication()) }
    }

    fun setLeaveAlerts(on: Boolean) {
        val ctx = getApplication<Application>()
        store.leaveAlerts = on
        _state.update { it.copy(leaveAlerts = on) }
        if (on) {
            Refresher.schedule(ctx)
            store.lastAnswer()?.let { (a, at) -> Refresher.scheduleNext(ctx, a, at) }
            load(restart = true, waiting = false)
        } else {
            LeaveAlerts.cancel(ctx)
            if (!Refresher.active(ctx)) Refresher.cancel(ctx)
        }
        Push.sync(ctx)
    }

    fun setLiveUpdates(on: Boolean) {
        val ctx = getApplication<Application>()
        store.liveUpdates = on
        _state.update { it.copy(liveUpdates = on) }
        if (on) {
            store.forgetEnded()
            Refresher.schedule(ctx)
            LiveService.start(ctx)
        } else {
            LiveService.stop(ctx)
            if (!Refresher.active(ctx)) Refresher.cancel(ctx)
        }
        Push.sync(ctx)
        redrawLater(ctx)
    }

    fun forgetPairError() = _state.update { it.withoutPairError() }

    fun forgetFailedPair() = _state.update { it.copy(pairError = null) }

    fun dismissPairLink() = _state.update { it.copy(pendingPair = null) }

    fun accountMade() {
        follow()
        val generation = shown.generation
        viewModelScope.launch { runCatching { forgetWidgets(getApplication(), generation) } }
        runCatching { Push.sync(getApplication()) }
        keepRestoreTicket()
    }

    fun afterSetup() {
        follow()
        Refresher.schedule(getApplication())
        load(ahead = true)
    }

    fun recheckNotifications() {
        val ctx = getApplication<Application>()
        val leave = store.leaveAlerts && LeaveAlerts.canNotify(ctx, LeaveAlerts.CHANNEL)
        val live = store.liveUpdates && LeaveAlerts.canNotify(ctx, LiveService.CHANNEL)
        val was = _state.value
        if (was.leaveAlerts != leave || was.liveUpdates != live) {
            _state.update { it.copy(leaveAlerts = leave, liveUpdates = live) }
            if (Refresher.active(ctx)) {
                Refresher.schedule(ctx)
                store.lastAnswer()?.let { (a, at) -> Refresher.scheduleNext(ctx, a, at) }
            }
            if (live) LiveService.start(ctx) else LiveService.stop(ctx)
        }
        if (!store.paired) return
        Push.sync(ctx)
        keepRestoreTicket()
    }

    fun signedOut() {
        Session.clearLocal(getApplication())
        follow()
    }

    private fun endAccount() {
        nearbyAnsweredAt = null
        account.cancelChildren()
        launch.left()
        firstScreen = true
        doubted.clear()
        dropSecondAsks()
        _state.update { it.copy(loading = false, nearbyLoading = false, reportSending = false) }
        _sending.value = false
        _choice.value = null
        _lostChoice.value = null
        _skipped.value = null
        _lostPress.value = null
    }

    private suspend fun rejected(e: ApiError, token: String): Boolean = e.status == 401 && Session.rejected(getApplication(), token)

    fun report(reason: String?, note: String, contact: String, answer: String?, appVersion: String) {
        val token = store.token ?: return
        _state.update { it.copy(reportSending = true, reportResult = null) }
        viewModelScope.launch(account) {
            val failure =
                try {
                    Api(token).report(reason, note, contact, answer?.let { org.json.JSONObject(it) }, appVersion)
                    null
                } catch (e: CancellationException) {
                    throw e
                } catch (e: ApiError) {
                    e.message
                } catch (e: Exception) {
                    L.s(R.string.report_failed)
                }
            _state.update { it.copy(reportSending = false, reportResult = failure, reportSent = failure == null) }
        }
    }

    fun reportOpened() = _state.update { it.copy(reportResult = null, reportSent = false) }

    fun signal(action: CardAction) {
        val token = store.token ?: return
        if (action.id == "skipped")
            _state.value.day
                ?.items
                ?.firstOrNull { it.key == action.trip }
                ?.let {
                    removeFromToday(it)
                    return
                }
        if (_sending.value) return
        val place = place(action, token)
        val name = _state.value.answer?.destLabel.orEmpty().substringBefore(" @ ")
        if (action.id == "reset") forgetSkip(action.trip)
        if (action.id == "skipped") newestSkip = place ?: 0
        send(
            token,
            taken = { took(action, place, token) },
            fails = { stillMatters(place, token) },
            lost = mapOf("skipped" to R.string.cant_remove, "reset" to R.string.cant_put_back)[action.id],
            shown = { if (action.id == "skipped" && place != null) say(action.trip, name, place, it, token) },
        ) {
            it.signal(action.id, action.trip)
        }
    }

    private fun place(action: CardAction, token: String): Int? {
        val today = OfflineDay.sgtDate(ServerClock.now())
        return when (action.id) {
            "away" -> store.press(today, Store.EVERY_TRIP, off = true, token)
            "back" -> store.press(today, Store.EVERY_TRIP, off = false, token)
            "skipped" -> store.press(today, action.trip, off = true, token)
            "reset" -> store.press(today, action.trip, off = false, token)
            else -> null
        }
    }

    private fun took(action: CardAction, place: Int?, token: String) {
        if (place != null) store.taken(place, token)
        showKept(token)
    }

    private fun stillMatters(place: Int?, token: String): Boolean {
        if (place == null) return true
        return store.isNewest(place, token).also { store.failed(place, token) }
    }

    fun choose(trip: String, row: BusRow?) {
        val token = store.token ?: return
        val target = _state.value.target
        val answer = _state.value.answer
        if (_sending.value || SavedTimes.of(link.value, answer, choice.value, target) != null) return
        dropSecondAsks()
        val press = order.asked()
        val lang = L.header()
        val place = fixes.known()
        val one = BusChoice.tapped(target, trip, row, answer?.card?.compare, press)
        _choice.value = one
        _lostChoice.value = null
        _sending.value = true
        viewModelScope.launch(account) {
            val api = Api(token, hour12 = hour12(getApplication()))
            try {
                val json = api.step(trip, row?.to, place)
                val said = NextAnswer.parse(json)
                if (pressed(json, target, token, press, lang, one)) ends(one.judged(said))
                else if (!checked(one, token, place)) return@launch
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (e is ApiError && rejected(e, token)) return@launch
                if (e is ApiError && e.status < 500) ends(one.judged(_state.value.answers[target], e.message))
                else if (!checked(one, token, place)) return@launch
            }
            _sending.value = false
        }
    }

    private suspend fun checked(one: BusChoice, token: String, place: Fix?): Boolean {
        if (one.isShown(_state.value.answers[one.target])) {
            _choice.value = null
            return true
        }
        val since = order.asked()
        _choice.value = one.copy(state = BusChoice.State.Checking(since))
        val ended = readBack(one, since, token, place)
        if (!one.isStillSent(_choice.value)) return false
        _choice.value = ended
        return true
    }

    private suspend fun readBack(one: BusChoice, since: Int, token: String, place: Fix?): BusChoice? {
        val ctx = getApplication<Application>()
        val ask = order.asked()
        val askedAtMs = System.currentTimeMillis()
        val unsure = one.copy(state = BusChoice.State.Unsure(since))
        try {
            val json = Api(token, fast = true, hour12 = hour12(ctx)).nextJson(one.target, place?.lat, place?.lon, place?.accM)
            if (!order.askTakes(one.target, ask)) {
                if (order.asksAgain(one.target, ask)) askAgain(one.target, token)
                return unsure
            }
            val shown = if (one.target == Target.Plan) applyPlan(ctx, json, token, askedAtMs) else showOther(json, one.target)
            if (shown == null) return unsure
            heard(one.target, ask, shown)
            return null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (e is ApiError && rejected(e, token)) return null
            keepFailure(one.target, token, ask, askedAtMs)
            val said = if (e is ApiError) e.message else L.s(R.string.offline)
            _state.update { if (order.isOld(one.target, ask)) it else it.failed(one.target, said) }
            return unsure
        }
    }

    fun forgetChoice() = _choice.update { it?.takeIf(BusChoice::sending) }

    fun lostChoiceSaid(one: LostChoice) = _lostChoice.update { it?.takeIf { it !== one } }

    private fun ends(ending: BusChoice.Ending) {
        _choice.value = ending.choice
        ending.notice?.let { _lostChoice.value = LostChoice(it) }
    }

    private fun heard(target: Target, ask: Int, answer: NextAnswer) {
        wire.fresh()
        settles(target, ask, answer)
    }

    private fun settles(target: Target, asked: Int, answer: NextAnswer) {
        if (target == Target.Plan) endSkip(asked) { answer.hasNoUndoFor(it.key, it.untilMs) }
        val before = _choice.value ?: return
        ends(before.heard(target, asked, answer))
        val after = _choice.value
        if (!before.sending || after?.sending == true) return
        _sending.value = false
        if (after == null) shownAsTaken(target, store.token ?: return)
    }

    private fun shownAsTaken(target: Target, token: String) {
        choiceTaken(org.json.JSONObject(_state.value.rawAnswers[target] ?: return), target, token)
    }

    private fun showOther(json: org.json.JSONObject, target: Target): NextAnswer {
        val now = System.currentTimeMillis()
        val answer = NextAnswer.parse(json)
        answeredAt[target] = now
        _state.update { it.answered(target, answer, json.toString(), now) }
        return answer
    }

    private fun choiceTaken(json: org.json.JSONObject, target: Target, token: String) {
        if (target == Target.Plan) newList()
        redrawLater(getApplication()) { if (target != Target.Plan) WidgetModes.applyChoice(getApplication(), target, token, json) }
    }

    private fun pressed(
        json: org.json.JSONObject,
        target: Target,
        token: String,
        press: Int,
        lang: String,
        one: BusChoice? = null,
    ): Boolean {
        val ctx = getApplication<Application>()
        val now = System.currentTimeMillis()
        val plan = target == Target.Plan
        val crossed = order.crossedPress(target, press)
        if (!order.pressTakes(target, press)) {
            if (one?.isShown(_state.value.answers[target]) != false) askAgain(target, token)
            newList()
            return false
        }
        if (plan) {
            val answer = store.saveAnswer(json, now, sentWith = token) ?: return true
            Refresher.scheduleNext(ctx, answer, now)
            answeredAt[target] = now
            _state.update { it.answered(target, answer, json.toString(), now) }
        } else showOther(json, target)
        settles(target, press, NextAnswer.parse(json))
        if (crossed || lang != L.header()) askAgain(target, token)
        if (plan || lang == L.header()) choiceTaken(json, target, token) else redrawLater(ctx)
        return true
    }

    private fun send(
        token: String,
        taken: () -> Unit,
        fails: () -> Boolean,
        @StringRes lost: Int? = null,
        shown: (NextAnswer) -> Unit = {},
        call: suspend (Api) -> org.json.JSONObject,
    ) {
        dropSecondAsks()
        val press = order.asked()
        val lang = L.header()
        _sending.value = true
        _state.update { it.copy(error = null) }
        viewModelScope.launch(account) {
            try {
                val json = onceTaken(taken) { call(Api(token, hour12 = hour12(getApplication()))) }
                pressed(json, Target.Plan, token, press, lang)
                shown(NextAnswer.parse(json))
                _sending.value = false
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                if (rejected(e, token)) return@launch
                val matters = fails()
                if (lost != null) _lostPress.value = LostPress(e.message ?: L.s(lost)).takeIf { matters }
                else _state.update { it.copy(error = e.message.takeIf { matters }) }
                _sending.value = false
            } catch (e: ParseError) {
                _state.update { it.copy(error = L.s(R.string.unexpected_answer)) }
                _sending.value = false
            } catch (e: Exception) {
                val matters = fails()
                if (lost != null) _lostPress.value = LostPress(L.s(lost)).takeIf { matters }
                else _state.update { it.copy(error = if (matters) L.s(R.string.offline) else null) }
                _sending.value = false
            }
        }
    }

    fun removeFromToday(item: DayItem) {
        val token = store.token ?: return
        val gone = _state.value.toRemove(item) { store.press(it, item.key, off = true, token) } ?: return
        dropSecondAsks()
        val press = order.asked()
        val lang = L.header()
        doubted.clear()
        newestSkip = gone.place
        _lostPress.value = null
        _state.update { it.removing(gone) }
        viewModelScope.launch(account) {
            val ctx = getApplication<Application>()
            try {
                val json =
                    try {
                        Api(token, hour12 = hour12(ctx)).signal("skipped", item.key)
                    } catch (_: ParseError) {
                        null
                    }
                val answer =
                    try {
                        json?.let(NextAnswer::parse)
                    } catch (_: ParseError) {
                        null
                    }
                _state.update { it.taken(gone, answer?.undoEndsAt(item.key)) }
                store.taken(gone.place, token)
                say(item.key, item.shortName(), gone.place, answer, token)
                val crossed = order.crossedPress(Target.Plan, press)
                val takes = json != null && order.pressTakes(Target.Plan, press)
                if (takes) applyPlan(ctx, json, token)?.let { settles(Target.Plan, press, it) }
                if (json != null && (crossed || lang != L.header())) askPlan(token)
            } catch (e: CancellationException) {
                throw e
            } catch (_: ParseError) {} catch (e: Exception) {
                if (e is ApiError && rejected(e, token)) return@launch
                val newest = store.isNewest(gone.place, token)
                if (newest) doubted.failed(item.key)
                store.failed(gone.place, token)
                _state.update { it.failed(gone) }
                showKept(token)
                val undoWasLost = _lostPress.value?.key == item.key
                if (newest && shows(item.key)) _lostPress.value = if (undoWasLost) null else LostPress(L.s(R.string.cant_remove))
            }
            newList()
        }
    }

    private fun say(key: String, name: String, place: Int, answer: NextAnswer?, token: String) {
        if (place == newestSkip && store.isNewest(place, token))
            _skipped.value = Skipped(key, name, answer?.undoEndsAt(key), saidAt = order.asked())
    }

    private fun shows(key: String) = _state.value.day?.items.orEmpty().any { it.key == key }

    private fun forgetSkip(key: String) {
        _skipped.update { it?.takeIf { it.key != key } }
        _lostPress.value = null
    }

    private fun endSkip(asked: Int, isOver: (Skipped) -> Boolean) = _skipped.update { it?.takeIf { asked < it.saidAt || !isOver(it) } }

    private fun hasNoUndoFor(key: String) = shows(key) || _state.value.removed.none { it.item.key == key }

    fun skippedSaid(one: Skipped) = _skipped.update { it?.takeIf { it !== one } }

    fun lostPressSaid(one: LostPress) = _lostPress.update { it?.takeIf { it !== one } }

    fun undoSkip(key: String) {
        forgetSkip(key)
        if (shows(key)) return
        val note = _state.value.removed.firstOrNull { it.item.key == key } ?: return signal(CardAction("reset", "", key))
        val token = store.token ?: return
        val undo = _state.value.toUndo(note) { store.press(it, key, off = false, token, countsAtOnce = true) } ?: return
        dropSecondAsks()
        val press = order.asked()
        val lang = L.header()
        _state.update { it.undoing(undo) }
        showKept(token)
        redrawLater(getApplication())
        viewModelScope.launch(account) {
            val ctx = getApplication<Application>()
            try {
                val json =
                    try {
                        Api(token, hour12 = hour12(ctx)).signal("reset", key)
                    } catch (_: ParseError) {
                        null
                    }
                _state.update { it.taken(undo) }
                store.taken(undo.place, token)
                showKept(token)
                val crossed = order.crossedPress(Target.Plan, press)
                val takes = json != null && order.pressTakes(Target.Plan, press)
                val shown = if (takes) applyPlan(ctx, json, token) else null
                if (shown != null) settles(Target.Plan, press, shown) else redrawLater(ctx)
                if (json != null && (crossed || lang != L.header())) askPlan(token)
            } catch (e: CancellationException) {
                throw e
            } catch (_: ParseError) {} catch (e: Exception) {
                if (e is ApiError && rejected(e, token)) return@launch
                val newest = store.isNewest(undo.place, token)
                store.failed(undo.place, token)
                _state.update { it.failed(undo) }
                val why = e.message.takeIf { e is ApiError && e.status == TOO_LATE }
                showKept(token)
                if (newest && !shows(key)) _lostPress.value = LostPress(why ?: L.s(R.string.cant_put_back), key)
                redrawLater(ctx)
            }
            newList()
        }
    }

    private fun applyPlan(ctx: Application, json: org.json.JSONObject, token: String, askedAtMs: Long? = null): NextAnswer? {
        val now = System.currentTimeMillis()
        val answer = store.saveAnswer(json, now, sentWith = token, askedAtMs = askedAtMs ?: now) ?: return null
        val (raw, at) = store.answerKept() ?: (json.toString() to now)
        Refresher.scheduleNext(ctx, answer, at)
        redrawLater(ctx)
        answeredAt[Target.Plan] = now
        _state.update { it.answered(Target.Plan, answer, raw, at) }
        return answer
    }

    private var dayJob: Job? = null
    private var dayJobLang: String? = null
    private var dayJobPlace: Fix? = null
    private val doubted = DoubtedSkip()

    fun languageChanged() {
        forgetFailedPair()
        if (dayJobLang != L.header()) dayJob?.cancel()
        load(restart = true, waiting = false)
        nearbyAnsweredAt = null
        if (nearbyOpen) loadNearby(restart = true, waiting = false)
        else {
            boards.drop()
            _state.update { it.copy(nearbyLoading = false) }
        }
        if (_state.value.target != Target.Plan) loadDay()
        if (_state.value.destinations.isNotEmpty() || destinationsLoad.loading) loadDestinations()
    }

    fun timetableChanged() {
        if (store.token == null || store.needsSetup) return
        newList()
        load(restart = true)
    }

    private fun dayDue() =
        _state.value.day == null || System.currentTimeMillis() - store.dayFetchedAt > DAY_MAX_AGE_MS || store.dayLang != L.header()

    private fun show(kept: KeptDay) = _state.update {
        it.listed(kept).copy(dayAt = KeptCard.listAt(kept.fetchedAtMs), dayFailed = false).withoutEarlierDay(ServerClock.now())
    }

    private fun showKept(token: String) {
        store.keptList(token)?.let(::show)
    }

    private fun newList() {
        dayJob?.cancel()
        loadDay()
    }

    private fun loadDay() = loadDay(fixes.known())

    private fun loadDay(place: Fix?) {
        val token = store.token ?: return
        if (store.needsSetup) return
        val lang = L.header()
        if (dayJob?.isActive == true) {
            if (dayJobLang == lang && DayAsk.samePlace(dayJobPlace, place)) return
            dayJob?.cancel()
        }
        dayJobLang = lang
        dayJobPlace = place
        val number = store.numberNextDay()
        val ask = order.asked()
        dayJob =
            viewModelScope.launch(account) {
                try {
                    val (json, written) = Api(token, hour12 = hour12(getApplication())).dayJson(place?.lat, place?.lon, place?.accM)
                    val now = System.currentTimeMillis()
                    val kept = store.saveDay(json, number, now, sentWith = token, lang = written, place = place) ?: return@launch
                    day.landed(ok = true)
                    show(kept)
                    endSkip(ask) { hasNoUndoFor(it.key) }
                    if (doubted.taken(kept.plan)) skipWasTaken(token)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    day.landed(ok = false)
                    noDay()
                }
            }
    }

    private fun skipWasTaken(token: String) {
        _lostPress.value = null
        askPlan(token)
    }

    private fun askAgain(target: Target, token: String) {
        if (target == Target.Plan) askPlan(token) else if (target == _state.value.target) load(restart = true, waiting = false)
    }

    private fun askPlan(token: String) {
        viewModelScope.launch(account) {
            val ctx = getApplication<Application>()
            val at = fixes.known()
            val ask = order.asked()
            val askedAtMs = System.currentTimeMillis()
            try {
                val json = Api(token, hour12 = hour12(ctx)).nextJson(Target.Plan, at?.lat, at?.lon, at?.accM)
                if (order.askTakes(Target.Plan, ask)) {
                    applyPlan(ctx, json, token, askedAtMs)?.let { heard(Target.Plan, ask, it) }
                } else if (order.asksAgain(Target.Plan, ask)) askPlan(token)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val signedOut = e is ApiError && (rejected(e, token) || e.status == 401)
                if (!signedOut) keepFailure(Target.Plan, token, ask, askedAtMs)
            }
        }
    }

    private fun noDay() = _state.update { it.copy(dayFailed = it.day == null) }

    fun checkForUpdate(current: String) {
        if (installedFromPlay(getApplication())) return
        val now = System.currentTimeMillis()
        store.latestVersion?.let { v -> if (isNewer(v, current)) _state.update { it.copy(update = v) } }
        if (now - store.lastUpdateCheck < 24 * 3_600_000L) return
        viewModelScope.launch {
            runCatching { Api(null).latestVersion() }
                .onSuccess { v ->
                    store.lastUpdateCheck = now
                    store.latestVersion = v
                    _state.update { it.copy(update = v.takeIf { isNewer(it, current) }) }
                }
        }
    }

    private var letCardGo: Job? = null

    fun select(picked: Target) {
        val to = picked.end?.let(::savedAs)
        val target = to?.planned(picked.from, picked.arriveByMs) ?: picked
        val places = _state.value.places
        when (to) {
            is Target.SavedPlace ->
                places.find { it.key == to.key }?.let { store.noteDestination(Destinations.Dest(Destinations.placeId(it.key), it.label)) }
            is Target.Code ->
                setAdded(
                    Destinations.add(store.addedPlaces, Destinations.Dest(Destinations.stopId(to.code), to.label), places, otherCodes(to))
                )
            null -> {}
        }
        goTo(target)
    }

    private fun savedAs(end: Target.End): Target.End {
        if (end !is Target.Code) return end
        return Destinations.favourite(_state.value.places, end.label)?.let { Target.SavedPlace(it.key) } ?: end
    }

    private fun otherCodes(end: Target.Code): List<String> =
        _state.value.destinations.firstOrNull { it.code == end.code && it.codes.isNotEmpty() }?.codes.orEmpty()

    fun search(to: Target.End, from: Target.End?) = select(to.planned(from, _state.value.target.arriveByMs))

    fun startFrom(from: Target.End?) = goTo(_state.value.target.planned(from = from))

    fun arriveBy(atMs: Long?) = goTo(_state.value.target.planned(arriveByMs = atMs))

    private fun goTo(target: Target) {
        Waits.left()
        if (target != Target.Plan) Waits.begin(Wait.PlaceCard)
        choose(target)
        load(restart = true)
    }

    private fun choose(target: Target) {
        _state.update { it.choosing(target) }
        letCardGo?.cancel()
        letCardGo = viewModelScope.launch {
            delay(CARD_HOLD_MS)
            _state.update { it.copy(leavingCard = null) }
        }
    }

    private fun dropPastDeadline() {
        val target = _state.value.target
        val by = target.arriveByMs ?: return
        if (by <= ServerClock.now()) choose(target.planned(arriveByMs = null))
    }

    fun revealed(target: Target) {
        _state.update { if (it.target == target && it.revealTarget) it.copy(revealTarget = false) else it }
    }

    fun removeAdded(dest: Destinations.Dest) {
        setAdded(store.addedPlaces.filter { it.id != dest.id })
        val showing = (_state.value.target.end as? Target.Code)?.let { Destinations.stopId(it.code) == dest.id } == true
        if (showing) select(Target.Plan)
    }

    private fun setAdded(added: List<Destinations.Dest>) {
        if (added == store.addedPlaces) return
        store.addedPlaces = added
        _state.update { it.copy(added = added) }
        redrawLater(getApplication())
    }

    private fun redrawLater(ctx: Application, before: suspend () -> Unit = {}) {
        viewModelScope.launch {
            try {
                before()
                redrawWidgets(ctx)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                CrashReports.caught(ctx, e)
            }
        }
    }

    private var firstScreen = true

    fun load(restart: Boolean = false, waiting: Boolean = true, ahead: Boolean = false) {
        val token = store.token
        if (token == null) {
            Waits.left()
            return follow()
        }
        val paired = store.session.value as? SessionState.Paired ?: return
        val opening = firstScreen && !restart && waiting && _state.value.target == Target.Plan
        if (!ahead) firstScreen = false
        if (!cards.takes(restart, waiting)) return
        if (!restart && joining?.isActive == true) return
        joining?.cancel()
        dropPastDeadline()
        _state.update { it.copy(loading = true, liveUpdates = store.liveUpdates) }
        val first = paired.firstCard
        if (opening && first != null && (first.isActive || paired.firstDay?.isActive == true || hasFreshPlan())) {
            joining = asks.launch {
                first.join()
                val (kept, raw) =
                    synchronized(Store) {
                        if (store.session.value !== paired || store.token != token) return@launch
                        store.lastAnswer() to store.answerKept()?.first
                    }
                if (kept == null) {
                    load(restart = true)
                    return@launch
                }
                val (answer, at) = kept
                answeredAt[Target.Plan] = at
                _state.update {
                    it.copy(
                        answers = mapOf(Target.Plan to answer),
                        rawAnswers = if (raw == null) emptyMap() else mapOf(Target.Plan to raw),
                        places = answer.places,
                        fetchedAt = at,
                        askedAt = SystemClock.uptimeMillis(),
                        loading = false,
                        error = null,
                    )
                }
                paired.firstDay?.join()
                showKept(token)
                if (_state.value.day == null) noDay()
            }
            return
        }
        dropSecondAsks()
        val wait =
            when {
                _state.value.target.from != null -> WaitForFix.NotNeeded
                waiting -> WaitForFix.Never
                else -> WaitForFix.Always
            }
        cards.start(wait) { place, again ->
            paired.saving.joinAll()
            loadFrom(token, place, again, waiting)
        }
        if (opening && first == null) {
            paired.firstCard = asks.launch {
                cards.answered()
                paired.firstDay = asks.launch {
                    cards.settledAtPlace()
                    dayJob?.join()
                }
            }
        }
    }

    private fun hasFreshPlan() = store.answerKept()?.second?.let { System.currentTimeMillis() - it in 0 until POLL_MS } == true

    private var joining: Job? = null

    private suspend fun loadFrom(token: String, place: Fix?, again: Boolean, waiting: Boolean): Boolean {
        val ctx = getApplication<Application>()
        val api = Api(token, hour12 = hour12(ctx))
        val s = _state.value
        val ask = order.asked()
        val askedAtMs = System.currentTimeMillis()
        try {
            val askedAt = SystemClock.uptimeMillis()
            if (s.target == Target.Plan) day.cardAsked(place, again, due = dayDue(), waiting = waiting)
            val json = api.nextJson(s.target, place?.lat, place?.lon, place?.accM)
            val now = System.currentTimeMillis()
            if (!order.askTakes(s.target, ask))
                return if (order.asksAgain(s.target, ask)) loadFrom(token, place, again = false, waiting) else overtaken()
            val plan = s.target == Target.Plan
            val answer =
                (if (plan) store.saveAnswer(json, now, sentWith = token, askedAtMs = askedAtMs) else NextAnswer.parse(json))
                    ?: return overtaken()
            val (raw, fetchedAt) = (if (plan) store.answerKept() else null) ?: (json.toString() to now)
            Waits.answered(askedAt, *freshCardWaits)
            if (!cards.settling) Waits.drop(Seen(Wait.CardSettled))
            if (plan) {
                val before = _state.value.answers[Target.Plan]
                val changed = before != null && (before.destLabel != answer.destLabel || before.card?.phase != answer.card?.phase)
                Refresher.afterSave { day.cardAnswered(place, due = changed || dayDue()) }
                Refresher.scheduleNext(ctx, answer, fetchedAt)
            }
            answeredAt[s.target] = now
            _state.update {
                it.copy(
                    answers = it.answers + (s.target to answer),
                    rawAnswers = it.rawAnswers + (s.target to raw),
                    places = answer.places,
                    loading = false,
                    error = null,
                    fetchedAt = fetchedAt,
                    askedAt = askedAt,
                    updateRequired = false,
                )
            }
            heard(s.target, ask, answer)
            if (plan) redrawLater(ctx)
            return true
        } catch (e: CancellationException) {
            throw e
        } catch (e: UpdateRequired) {
            noCard()
            keepFailure(s.target, token, ask, askedAtMs)
            _state.update { it.refreshFailed(s.target).copy(loading = false, error = null, updateRequired = true) }
        } catch (e: ApiError) {
            if (
                e.status == 400 &&
                    e.missingPlaces.isNotEmpty() &&
                    store.token == token &&
                    !order.isOld(s.target, ask) &&
                    _state.value.target == s.target
            ) {
                fun missing(end: Target.End?) = end is Target.SavedPlace && end.key in e.missingPlaces
                val next =
                    when {
                        missing(s.target.end) -> Target.Plan
                        missing(s.target.from) -> s.target.planned(from = null)
                        else -> null
                    }
                if (next != null) {
                    _state.update {
                        it.copy(
                            places = it.places.filterNot { p -> p.key in e.missingPlaces },
                            answers = it.answers - s.target,
                            rawAnswers = it.rawAnswers - s.target,
                        )
                    }
                    answeredAt.remove(s.target)
                    goTo(next)
                    return false
                }
            }
            noCard()
            val signedOut = rejected(e, token) || e.status == 401
            if (!signedOut) keepFailure(s.target, token, ask, askedAtMs)
            _state.update {
                if (signedOut || order.isOld(s.target, ask)) it.copy(loading = false)
                else it.refreshFailed(s.target).copy(loading = false, error = e.message)
            }
        } catch (e: ParseError) {
            noCard()
            keepFailure(s.target, token, ask, askedAtMs)
            _state.update {
                if (order.isOld(s.target, ask)) return@update it.copy(loading = false)
                it.refreshFailed(s.target)
                    .copy(
                        loading = false,
                        error = if (it.update != null) L.s(R.string.update_to_continue) else L.s(R.string.unexpected_answer),
                    )
            }
        } catch (e: Exception) {
            noCard()
            keepFailure(s.target, token, ask, askedAtMs)
            _state.update {
                if (order.isOld(s.target, ask)) it.copy(loading = false)
                else it.refreshFailed(s.target).copy(loading = false, error = L.s(R.string.offline))
            }
        }
        if (dayJob?.isActive != true) noDay()
        return false
    }

    private fun keepFailure(target: Target, token: String, ask: Int, askedAtMs: Long) {
        if (target != Target.Plan || order.isOld(target, ask)) return
        if (store.refreshFailed(askedAtMs, token) != Store.Failure.First) return
        redrawLater(getApplication())
        LeaveAlerts.unconfirm(getApplication())
    }

    private fun overtaken(): Boolean {
        noCard()
        _state.update { it.copy(loading = false) }
        return false
    }

    fun loadNearby(restart: Boolean = false, waiting: Boolean = true) {
        val token = store.token ?: return load()
        val allowed = Locator.hasForeground(getApplication())
        if (nearbyAllowed != allowed) {
            nearbyAnsweredAt = null
            nearbyAllowed = allowed
        } else if (boards.asking && !boards.followUpDropped && !restart && !(waiting && boards.holding && _state.value.nearby != null))
            return
        dropSecondAsks()
        _state.update { it.copy(nearbyLoading = true) }
        boards.start(if (waiting) WaitForFix.WithNoPlace else WaitForFix.Always) { place, _ -> loadNearbyFrom(token, place) }
    }

    internal suspend fun loadNearbyFrom(token: String, place: Fix?): Boolean {
        val ctx = getApplication<Application>()
        val failed = { why: String? ->
            noStops()
            _state.update { it.copy(nearbyLoading = false, nearbyError = why) }
        }
        try {
            val askedAt = SystemClock.uptimeMillis()
            val from = place?.takeUnless { it.wornOut }
            val reply = Api(token, hour12 = hour12(ctx)).nearby(from?.lat, from?.lon, from?.accM)
            val now = System.currentTimeMillis()
            nearbyAnsweredAt = now
            Waits.answered(askedAt, Seen(Wait.TabFresh, Tab.Buses.name))
            _state.update {
                it.copy(
                    nearby = reply.stops,
                    nearHome = reply.home,
                    nearbyLoading = false,
                    nearbyError = null,
                    nearbyFetchedAt = now,
                    nearbyAskedAt = askedAt,
                    updateRequired = false,
                )
            }
            return true
        } catch (e: CancellationException) {
            throw e
        } catch (e: UpdateRequired) {
            noStops()
            _state.update { it.copy(nearbyLoading = false, nearbyError = L.s(R.string.update_to_continue), updateRequired = true) }
        } catch (e: ApiError) {
            failed(if (rejected(e, token) || e.status == 401) null else e.message)
        } catch (e: ParseError) {
            failed(if (_state.value.update != null) L.s(R.string.update_to_continue) else L.s(R.string.unexpected_answer))
        } catch (e: Exception) {
            failed(L.s(R.string.offline))
        }
        return false
    }

    suspend fun pull(): PullOutcome {
        val start = System.currentTimeMillis()
        val target = _state.value.target
        val expired = target.arriveByMs?.let { it <= ServerClock.now() } == true
        if (!expired && !cards.asking && !cards.settling && !Pull.shouldFetch(answeredAt[target], start)) return PullOutcome.UpToDate
        load(restart = expired)
        cards.answered()
        return Pull.outcome(ok = (answeredAt[_state.value.target] ?: 0) >= start)
    }

    suspend fun pullNearby(): PullOutcome {
        val start = System.currentTimeMillis()
        if (!boards.asking && !boards.settling && !Pull.shouldFetch(nearbyFreshAt(Locator.hasForeground(getApplication())), start))
            return PullOutcome.UpToDate
        loadNearby()
        boards.answered()
        return Pull.outcome(ok = (nearbyAnsweredAt ?: 0) >= start)
    }

    private val destinationsLoad = LanguageLoad(asks, shown = { _state.value.destinations.isNotEmpty() })

    fun loadDestinations() = destinationsLoad.load { lang, show ->
        runCatching { MapFiles.campus(getApplication(), store.token, lang)?.let { MapFiles.destinations(it) } }
            .onSuccess { d -> if (d != null) show { _state.update { it.copy(destinations = d) } } }
    }
}

internal fun installedFromPlay(ctx: android.content.Context): Boolean = runCatching {
    ctx.packageManager.getInstallSourceInfo(ctx.packageName).installingPackageName == "com.android.vending"
}
    .getOrDefault(false)

internal const val POLL_MS = 30_000L

private const val DAY_MAX_AGE_MS = 120_000L

private const val CARD_HOLD_MS = 150L

private const val TOO_LATE = 409
