package sh.rcn.terminus.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import java.io.OutputStream
import kotlin.coroutines.EmptyCoroutineContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import sh.rcn.terminus.AccountMaker
import sh.rcn.terminus.AccountPhone
import sh.rcn.terminus.Api
import sh.rcn.terminus.ApiError
import sh.rcn.terminus.Begun
import sh.rcn.terminus.BuildConfig
import sh.rcn.terminus.Campus
import sh.rcn.terminus.Clock
import sh.rcn.terminus.Device
import sh.rcn.terminus.ImportResult
import sh.rcn.terminus.L
import sh.rcn.terminus.Lang
import sh.rcn.terminus.Leaving
import sh.rcn.terminus.MapFiles
import sh.rcn.terminus.Me
import sh.rcn.terminus.NewAccount
import sh.rcn.terminus.ParseError
import sh.rcn.terminus.ProfileChange
import sh.rcn.terminus.ProfileDoc
import sh.rcn.terminus.ProfileSaver
import sh.rcn.terminus.ProfileServer
import sh.rcn.terminus.R
import sh.rcn.terminus.SaveNote
import sh.rcn.terminus.SaveNotes
import sh.rcn.terminus.SavedProfile
import sh.rcn.terminus.Seen
import sh.rcn.terminus.Session
import sh.rcn.terminus.SetupLeave
import sh.rcn.terminus.SetupList
import sh.rcn.terminus.SignInPoll
import sh.rcn.terminus.SignInRequest
import sh.rcn.terminus.Store
import sh.rcn.terminus.Tagged
import sh.rcn.terminus.TokenNotKept
import sh.rcn.terminus.UpdateRequired
import sh.rcn.terminus.Wait
import sh.rcn.terminus.Waits
import sh.rcn.terminus.deviceName
import sh.rcn.terminus.readAccount

sealed interface SignIn {
    data object Email : SignIn

    data class Waiting(val email: String, val match: Int) : SignIn

    data class Choose(val email: String) : SignIn
}

data class AccountState(
    val email: String? = null,
    val profile: ProfileDoc? = null,
    val campus: Campus? = null,
    val devices: List<Device>? = null,
    val pairCode: String? = null,
    val signIn: SignIn? = null,
    val busy: Boolean = false,
    val message: String? = null,
    val importing: Boolean = false,
    val importError: String? = null,
    val importErrorSeen: Boolean = false,
    val imported: ImportResult? = null,
    val sharedLink: String? = null,
    val choices: List<sh.rcn.terminus.TripChoice> = emptyList(),
    val history: Int = 0,
    val langChanged: Boolean = false,
    val langSaved: Int = 0,
    val needsReimport: Boolean = false,
    val term: String? = null,
    val unplaced: List<sh.rcn.terminus.Unplaced> = emptyList(),
    val setupPaused: Boolean = false,
    val storedAnswers: Boolean = false,
    val setupStep: Int = 0,
    val setupDue: Boolean = false,
    val newAccount: NewAccount? = null,
    val accountLate: Boolean = false,
    val leaving: Leaving? = null,
    val setupDone: Boolean = false,
    val saveNote: SaveNote? = null,
) {
    val setupAnswers: Boolean
        get() =
            importing ||
                profile?.let { p ->
                    p.homeStops.isNotEmpty() || listOf("trips", "manual", "places").any { (p.json.optJSONArray(it)?.length() ?: 0) > 0 }
                } ?: storedAnswers

    val importedWhole: Boolean
        get() = imported != null && imported.missing.isEmpty() && unplaced.isEmpty()

    val resumesSetup: Boolean
        get() = setupPaused && (setupAnswers || setupStep > 0)

    fun paired() = AccountState(campus = campus, sharedLink = sharedLink, setupDone = true)
}

class AccountViewModel(app: Application) : AndroidViewModel(app) {
    private val store = Store(app)
    private val _state =
        MutableStateFlow(
            AccountState(
                email = store.email,
                setupPaused = store.setupPaused,
                storedAnswers = store.setupAnswers,
                setupStep = store.setupStep,
            )
        )
    val state: StateFlow<AccountState> = _state

    private val account = SupervisorJob(viewModelScope.coroutineContext[Job])

    init {
        viewModelScope.launch { Session.signedOut.collect { reset() } }
        viewModelScope.launch { Session.paired.collect { paired() } }
        viewModelScope.launch {
            state
                .map { it.setupPaused to it.setupAnswers }
                .distinctUntilChanged()
                .collect { (paused, answers) ->
                    if (store.setupPaused != paused || store.setupAnswers != answers) store.rememberSetup(paused, answers)
                }
        }
        viewModelScope.launch {
            MapFiles.onCampusChange({ _state.value.campus != null }, Campus::parse, ::showCampus)
        }
    }

    private fun showCampus(campus: Campus) {
        campusLang = MapFiles.campusLang()
        _state.update { it.copy(campus = campus) }
    }

    private fun api() = Api(store.token)

    private fun fail(e: Throwable): String =
        when (e) {
            is ApiError -> e.message ?: L.s(R.string.something_wrong)
            is ParseError -> L.s(R.string.unexpected_answer)
            is TokenNotKept -> e.said()
            else -> L.s(R.string.cant_reach)
        }

    private suspend fun failure(e: Throwable, sent: String?): String? {
        if (e is CancellationException) throw e
        if (e is ApiError && e.status == 401 && Session.rejected(getApplication(), sent)) return null
        return fail(e)
    }

    private fun attempt(failed: (AccountState) -> AccountState = { it }, session: Boolean = true, block: suspend () -> Unit): Job {
        val sent = store.token.takeIf { session }
        return viewModelScope.launch(if (session) account else EmptyCoroutineContext) {
            try {
                block()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val message = failure(e, sent)
                _state.update { failed(it).copy(message = message ?: it.message) }
            }
        }
    }

    fun clearMessage() = _state.update { it.copy(message = null) }

    fun importErrorSeen() = _state.update { it.copy(importErrorSeen = it.importError != null) }

    fun clearImportError() = _state.update { it.copy(importError = null) }

    private var setupList: Pair<String, Deferred<SetupList>>? = null

    fun welcomeShown() {
        setupListNow()
        viewModelScope.launch { Api(null).warmUp() }
    }

    private fun setupListNow(): Deferred<SetupList> {
        val lang = MapFiles.campusLang()
        setupList
            ?.takeIf { it.first == lang }
            ?.let {
                return it.second
            }
        return viewModelScope.async(Dispatchers.IO) { MapFiles.setupList(getApplication(), lang) }.also { setupList = lang to it }
    }

    private var onAccount: (() -> Unit)? = null

    private val maker =
        AccountMaker(
            viewModelScope,
            make = { makeAccount() },
            why = { e ->
                Waits.drop(Seen(Wait.AccountReady))
                if (e is UpdateRequired) NewAccount.Failed(fail(e), outdated = true)
                else NewAccount.Failed(L.s(R.string.account_not_made, fail(e)))
            },
            show = { made -> _state.update { it.copy(newAccount = made) } },
            late = { late -> _state.update { it.copy(accountLate = late) } },
        )

    fun pauseSetup() {
        val current = state.value
        if (current.leaving != null || (current.newAccount == null && !store.anonymousSetup)) return
        saver.flush()
        _state.update { it.copy(setupPaused = true, message = null) }
        store.rememberSetup(true, state.value.setupAnswers)
    }

    fun stepShown(step: Int) {
        _state.update { it.copy(setupStep = step) }
        store.rememberStep(step)
    }

    fun openedAfresh() {
        if (state.value.sharedLink == null) pauseSetup()
    }

    fun start(onStarted: () -> Unit, onMade: () -> Unit, load: suspend () -> SetupList = { setupListNow().await() }) {
        val current = state.value
        if (current.busy) return
        if (current.setupPaused) {
            _state.update { it.copy(setupPaused = false, message = null) }
            store.rememberSetup(false, current.setupAnswers)
            onStarted()
            return
        }
        if (current.newAccount != null || store.paired) return
        Waits.begin(Wait.StartTapFrame)
        Waits.begin(Wait.StartTap)
        Waits.begin(Wait.AccountReady)
        _state.update { it.copy(busy = true, message = null) }
        viewModelScope.launch {
            val lang = MapFiles.campusLang()
            val list = load()
            if (store.paired || !state.value.busy || state.value.signIn != null) return@launch
            onAccount = onMade
            campusLang = lang
            _state.update { it.copy(busy = false, campus = list.campus, profile = ProfileDoc(list.profile)) }
            maker.start()
            onStarted()
        }
    }

    fun tryAgain() {
        Waits.begin(Wait.AccountReady)
        maker.start()
    }

    private suspend fun makeAccount(): Boolean {
        val made = store.tokenRoom.before { Api(null).anon(deviceName()) }
        saver.accountMade(made.token)
        if (!withContext(Dispatchers.IO) { store.startWith(made.token) { state.value.let { it.setupPaused to it.setupAnswers } } })
            return false
        if (store.token != made.token) return false
        store.rememberStep(state.value.setupStep)
        Waits.drawn(listOfNotNull(Waits.begun(Wait.AccountReady)))
        onAccount?.invoke()
        onAccount = null
        val got =
            made.profile ?: runCatching { Api(made.token).profile() }.onFailure { if (it is CancellationException) throw it }.getOrNull()
        if (store.token != made.token) return false
        if (got != null) {
            val doc = ProfileDoc(got.json)
            val shown = saver.adopt(doc, got.version, made.token)
            _state.update { it.copy(email = null, profile = shown, term = made.me?.term) }
            syncLang(doc)
        }
        saver.flush()
        loadCampus(again = true)
        return true
    }

    private suspend fun haveAccount(): Boolean = store.token != null || maker.made()

    private val leave =
        SetupLeave(viewModelScope, account = { haveAccount() }, show = { from -> _state.update { it.copy(leaving = from) } })

    fun refresh() {
        val token = store.token ?: return
        _state.update { it.copy(message = null) }
        viewModelScope.launch(account) { if (readAccount(Reading(token))) loadCampus() }
    }

    private inner class Reading(private val token: String) : AccountPhone {
        private val askedAt = saver.revision
        private val ask = order.asked()

        override val current
            get() = store.token == token

        override suspend fun me() = Api(token).me()

        override suspend fun profile() = Api(token).profile()

        override fun show(me: Me) {
            store.email = me.email
            store.anonymous = me.anonymous
            settle(me)
            _state.update { it.copy(email = me.email) }
            showTerm(me, ask)
        }

        override fun show(profile: Tagged) {
            if (!saver.takes(token, askedAt)) return
            val p = ProfileDoc(profile.json)
            saver.adopt(p, profile.version, token)
            _state.update { it.copy(profile = p) }
            syncLang(p)
            Clock.keep(getApplication(), p.clock)
        }

        override suspend fun signedOut(by: Exception) = failure(by, token) == null

        override fun noProfile(why: Exception) {
            if (_state.value.profile != null) return
            noAccount()
            _state.update { it.copy(message = fail(why)) }
        }
    }

    private fun noAccount() =
        Waits.drop(
            Seen(Wait.StartTap),
            Seen(Wait.TabSwitch, Tab.Settings.name),
            Seen(Wait.TabSwitch, Tab.Buses.name),
        )

    private fun settle(me: Me) {
        if (!store.setupUnknown) return
        store.setupUnknown = false
        if (me.needsSetup) {
            store.needsSetup = true
            _state.update { it.copy(setupDue = true) }
        }
    }

    private var settleJob: Job? = null

    fun settleSetup() {
        val token = store.token ?: return
        if (!store.setupUnknown || settleJob?.isActive == true) return
        settleJob =
            viewModelScope.launch(account) {
                try {
                    settle(Api(token).me())
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {}
            }
    }

    private var campusLang: String? = null

    fun loadCampus(again: Boolean = false) {
        val lang = MapFiles.campusLang()
        if (_state.value.campus != null && campusLang == lang && !again) return
        viewModelScope.launch {
            try {
                val json = MapFiles.campus(getApplication(), Api(store.token)) ?: return@launch Waits.drop(Seen(Wait.StartTap))
                val c = withContext(Dispatchers.Default) { Campus.parse(json) }
                if (lang == MapFiles.campusLang()) showCampus(c) else loadCampus(again = true)
            } catch (e: CancellationException) {
                throw e
            } catch (e: ParseError) {
                Waits.drop(Seen(Wait.StartTap))
                _state.update { it.copy(message = fail(e)) }
            } catch (e: Exception) {
                Waits.drop(Seen(Wait.StartTap))
            }
        }
    }

    private val saves = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var saveWait: Begun? = null
    private val notes =
        SaveNotes(viewModelScope, show = { note -> _state.update { it.copy(saveNote = note) } }, showing = { _state.value.saveNote })

    private inner class Server(val token: String) : ProfileServer {
        private val api = Api(token)

        override suspend fun load() = api.profile()

        override suspend fun save(json: JSONObject, version: String?) = api.saveProfile(json, version)
    }

    private val saver: ProfileSaver =
        ProfileSaver(
            viewModelScope,
            saves,
            token = { store.token },
            server = ::Server,
            events =
                object : ProfileSaver.Events {
                    override fun sent() {
                        saveWait = Waits.begun(Wait.ProfileSave)
                    }

                    override fun shown(doc: ProfileDoc) = _state.update { it.copy(profile = doc) }

                    override fun saved(save: SavedProfile, before: ProfileDoc?, more: Boolean) {
                        Waits.drawn(listOfNotNull(saveWait))
                        langKept(save.doc.lang)
                        notes.saved(more)
                        _state.update {
                            it.copy(
                                saveNote = if (it.saveNote is SaveNote.NotSaved && store.needsSetup) null else it.saveNote,
                                langSaved = if (save.doc.lang != before?.lang) it.langSaved + 1 else it.langSaved,
                                message = if (save.missed) L.s(R.string.class_changed_elsewhere) else it.message,
                            )
                        }
                        if (save.placesFull) notes.refused(L.s(R.string.not_saved, L.s(R.string.map_places_full)))
                    }

                    override suspend fun refused(e: Exception, by: ProfileServer) {
                        Waits.drop(Seen(Wait.ProfileSave))
                        if (!saver.saving) langSent = null
                        val why = failure(e, (by as Server).token) ?: return
                        notes.refused(L.s(R.string.not_saved, why))
                    }
                },
        )

    fun saveNoteShown(note: SaveNote) = _state.update { if (it.saveNote == note) it.copy(saveNote = null) else it }

    fun edit(inARun: Boolean = false, tell: Boolean = true, change: ProfileChange) {
        val current = _state.value.profile ?: return
        if (store.token != null && !_state.value.importing) Waits.begin(Wait.ProfileSave)
        if (tell && !store.needsSetup && store.token != null) notes.changed()
        saver.edit(current, inARun, change)
    }

    fun saveNow() = saver.flush()

    override fun onCleared() = saver.flush()

    private var importJob: Job? = null

    fun import(share: String) {
        val link = share.trim()
        if (link.isEmpty() || _state.value.importing) return
        val settled = store.token.takeIf { _state.value.newAccount == null }
        saver.flush()
        saver.held = true
        _state.update { it.copy(importing = true, imported = null, message = null, importError = null) }
        importJob = saves.launch {
            val token = if (haveAccount()) store.token?.takeIf { it == settled || saver.owns(it) } else null
            if (token == null) {
                importDone()
                return@launch _state.update { it.copy(importing = false) }
            }
            try {
                saver.settled()
                val sent = order.asked()
                val r = Api(token).import(link)
                order.pressTakes(Kept.Term, sent)
                val shown = saver.adopt(ProfileDoc(r.result.profile), r.version, token)
                _state.update {
                    it.copy(
                        importing = false,
                        imported = r.result,
                        profile = shown,
                        sharedLink = null,
                        needsReimport = r.result.needsReimport ?: it.needsReimport,
                        term = r.result.term,
                        unplaced = r.result.unplaced,
                    )
                }
                importDone()
                if (r.result.needsReimport == null) readReimport(token)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(importing = false) }
                val message = failure(e, token) ?: return@launch
                importDone()
                _state.update { it.copy(importError = message, importErrorSeen = false) }
            }
        }
    }

    private fun readReimport(token: String) {
        val ask = order.asked()
        viewModelScope.launch(account) {
            try {
                val me = Api(token).me()
                if (store.token == token) showTerm(me, ask)
            } catch (e: Exception) {
                failure(e, token)
            }
        }
    }

    private fun showTerm(me: Me, ask: Int) {
        if (order.askTakes(Kept.Term, ask)) _state.update { it.copy(needsReimport = me.needsReimport, term = me.term) }
    }

    private fun importDone() {
        if (state.value.setupPaused) store.rememberSetup(true, state.value.setupAnswers)
        saver.held = false
        saver.flush()
    }

    fun place(u: sh.rcn.terminus.Unplaced, to: String) {
        edit {
            it.addManual(
                sh.rcn.terminus.TimetableClass(u.day, u.arriveByMin, u.endMin, to, "${u.module} @ ${u.venue.substringBefore('-')}", u.venue)
            )
        }
        skip(u)
    }

    fun skip(u: sh.rcn.terminus.Unplaced) = _state.update { it.copy(unplaced = it.unplaced - u) }

    fun shared(link: String) = _state.update { it.copy(sharedLink = link, setupPaused = it.setupPaused && it.signIn != null) }

    fun dismissShared() = _state.update { it.copy(sharedLink = null) }

    private fun syncLang(p: ProfileDoc) {
        val app = getApplication<Application>()
        val local = Lang.pref(app)
        val applied = Lang.applied(app)
        if (p.lang == Lang.AUTO && local != Lang.AUTO && applied == null && !Lang.followed(app)) {
            sendLang(local, tell = false)
        } else if (p.lang == applied) {
            saveSystemLang(p)
        } else if (Lang.followAccount(app, p.lang)) {
            _state.update { it.copy(langChanged = true, message = null, importError = null) }
        }
    }

    private fun saveSystemLang(p: ProfileDoc) {
        val app = getApplication<Application>()
        val local = Lang.pref(app)
        if ((p.lang != Lang.applied(app) && p.lang != langSent) || local == p.lang) return
        sendLang(local, tell = false)
    }

    private var langSent: String? = null

    private fun sendLang(lang: String, tell: Boolean) {
        langSent = lang
        edit(tell = tell) { it.lang = lang }
    }

    private fun langKept(lang: String) {
        val sent = langSent ?: return
        Lang.noteAccount(getApplication(), lang)
        if (lang == sent) langSent = null
    }

    fun languageChanged() {
        clearMessage()
        if (_state.value.campus != null) loadCampus()
        if (store.token != null) _state.value.profile?.let(::saveSystemLang)
    }

    fun setLang(pref: String) {
        val app = getApplication<Application>()
        Lang.set(app, pref)
        sendLang(pref, tell = true)
        _state.update { it.copy(langChanged = true, message = null, importError = null) }
    }

    fun langShown() {
        _state.update { it.copy(langChanged = false) }
        if (_state.value.campus != null) loadCampus()
    }

    fun setClock(pref: String) {
        val app = getApplication<Application>()
        Clock.keep(app, pref)
        edit { it.clock = pref }
        sh.rcn.terminus.widget.Refresher.refreshSoon(app)
    }

    fun finishSetup(from: Leaving, onDone: (saves: (suspend () -> Unit)?) -> Unit) =
        leave.start(
            from,
            left = {
                store.needsSetup = false
                val choicesFirst = saver.saving
                val p = _state.value.profile
                if (p != null && "onboarding" !in p.seen) saver.edit(p) { it.markSeen("onboarding") }
                saver.flush()
                onDone(if (choicesFirst) saver::settled else null)
                _state.update { it.copy(setupDone = true, setupStep = 0) }
            },
            stayed = { Waits.drop(Seen(Wait.OnboardingCard)) },
        )

    fun setupLeft() {
        leave.over()
        _state.update { it.copy(setupDone = false, importError = it.importError.takeUnless { _ -> it.importErrorSeen }) }
    }

    private var startJob: Job? = null
    private var request: SignInRequest? = null
    private var anonToken: String? = null
    private var approvedToken: String? = null
    private var merging = false
    private var pollOut: Job? = null
    internal var pollEveryMs = 3_000L

    fun beginSignIn() = _state.update { it.copy(signIn = SignIn.Email, message = null) }

    fun enterCode(code: String, onSignedIn: () -> Unit) {
        val r = request ?: return
        if (_state.value.busy) return
        val held = anonToken
        _state.update { it.copy(busy = true, message = null) }
        attempt({ it.copy(busy = false) }, session = false) {
            val p =
                try {
                    store.tokenRoom.before { Api(null).signInCode(r, code) }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    if (request != r) return@attempt
                    val status = (e as? ApiError)?.state
                    if (collectedByPoll(r, status)) return@attempt
                    if (!codeEnded(status, e.message)) throw e
                    return@attempt
                }
            if (request != r) return@attempt cameLate(p, held, onSignedIn)
            if (p.status == "approved" && p.token != null && p.email != null) approved(p.token, p.email, p.outcome, onSignedIn)
            else if (!collectedByPoll(r, p.status) && !codeEnded(p.status, null)) _state.update { it.copy(busy = false) }
        }
    }

    private suspend fun collectedByPoll(r: SignInRequest, status: String?): Boolean {
        if (status == "expired") pollOut?.join()
        return request != r
    }

    private fun codeEnded(status: String?, said: String?): Boolean {
        val why =
            when (status) {
                "denied" -> said ?: L.s(R.string.signin_cancelled)
                "expired" -> L.s(R.string.request_expired)
                else -> return false
            }
        request = null
        _state.update { it.copy(signIn = SignIn.Email, busy = false, message = why) }
        return true
    }

    private fun cameLate(p: SignInPoll, held: String?, onSignedIn: () -> Unit) {
        val token = p.token?.takeIf { p.status == "approved" } ?: return
        val endedOurs = held != null && held == store.token && p.outcome != "choose" && p.outcome != "created"
        if (!endedOurs || p.email == null) return Session.giveBack(getApplication(), token)
        leaveSignIn()
        signedIn(token, p.email, p.outcome, onSignedIn)
    }

    private fun leaveSignIn() {
        startJob?.cancel()
        request = null
        leaveQuestion()
    }

    private fun leaveQuestion() {
        val token = approvedToken?.takeUnless { merging } ?: return
        approvedToken = null
        Session.giveBack(getApplication(), token)
    }

    fun differentEmail() {
        leaveSignIn()
        _state.update { it.copy(signIn = SignIn.Email, busy = false, message = null) }
    }

    fun cancelSignIn() {
        leaveSignIn()
        _state.update { it.copy(signIn = null, busy = false, message = null) }
    }

    fun sendSignIn(email: String, onSignedIn: () -> Unit) {
        if (_state.value.busy) return
        _state.update { it.copy(busy = true, message = null) }
        startJob =
            attempt({ it.copy(busy = false) }) {
                if (state.value.setupPaused) {
                    maker.awaitCurrent()
                    importJob?.join()
                    if (store.anonymousSetup && saver.saving) {
                        saver.flush()
                        saver.settled()
                        val failed = state.value.saveNote as? SaveNote.NotSaved
                        if (failed != null || saver.saving || !store.anonymousSetup) {
                            _state.update { it.copy(busy = false, message = failed?.why ?: L.s(R.string.something_wrong)) }
                            return@attempt
                        }
                    }
                }
                anonToken = store.token
                val r = store.tokenRoom.before { api().signInStart(email.trim(), deviceName()) }
                request = r
                _state.update { it.copy(busy = false, signIn = SignIn.Waiting(email.trim(), r.match)) }
                poll(onSignedIn)
            }
    }

    private fun poll(onSignedIn: () -> Unit) {
        val r = request ?: return
        val held = anonToken
        viewModelScope.launch {
            val until = System.currentTimeMillis() + 15 * 60_000L
            var full: String? = null
            while (System.currentTimeMillis() < until) {
                delay(pollEveryMs)
                if (request != r) return@launch
                val out = Job()
                pollOut = out
                try {
                    val p =
                        try {
                            store.tokenRoom.before { Api(null).signInPoll(r) }
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: TokenNotKept) {
                            if (request != r) return@launch
                            full = fail(e)
                            _state.update { it.copy(message = full) }
                            continue
                        } catch (e: Exception) {
                            continue
                        }
                    if (request != r) return@launch cameLate(p, held, onSignedIn)
                    if (full != null) _state.update { if (it.message == full) it.copy(message = null) else it }
                    full = null
                    when (p.status) {
                        "pending" -> continue
                        "approved" -> {
                            val token = p.token
                            val email = p.email
                            if (token != null && email != null) return@launch approved(token, email, p.outcome, onSignedIn)
                            break
                        }
                        "denied" -> return@launch _state.update { it.copy(signIn = SignIn.Email, message = L.s(R.string.signin_cancelled)) }
                        else -> break
                    }
                } finally {
                    out.complete()
                }
            }
            if (request == r) _state.update { it.copy(signIn = SignIn.Email, message = L.s(R.string.request_expired)) }
        }
    }

    private fun approved(token: String, email: String, outcome: String?, onSignedIn: () -> Unit) {
        request = null
        if (outcome == "choose") {
            approvedToken = token
            _state.update { it.copy(signIn = SignIn.Choose(email), busy = false) }
            return
        }
        signedIn(token, email, outcome, onSignedIn)
    }

    fun choose(keepPhone: Boolean, onSignedIn: () -> Unit) {
        val token = approvedToken ?: return
        val anon = anonToken
        val email = (state.value.signIn as? SignIn.Choose)?.email ?: return
        _state.update { it.copy(busy = true) }
        merging = true
        attempt({ it.copy(busy = false) }, session = false) {
            try {
                if (anon != null) store.tokenRoom.before { Api(token).merge(anon, keepPhone) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                merging = false
                if (_state.value.signIn is SignIn.Choose) throw e
                return@attempt leaveQuestion()
            }
            merging = false
            signedIn(token, email, if (keepPhone) "moved-setup" else "signed-in", onSignedIn)
        }
    }

    private fun signedIn(token: String, email: String, outcome: String?, onSignedIn: () -> Unit) {
        val unfinished = store.anonymousSetup && (outcome == "added-email" || outcome == "moved-setup")
        approvedToken = null
        anonToken = null
        endAccount()
        _state.update { AccountState(campus = it.campus, signIn = it.signIn, busy = true) }
        viewModelScope.launch {
            withContext(Dispatchers.IO) {
                store.token = token
                store.email = email
                store.anonymous = false
            }
            Session.signedIn(getApplication())
            val me =
                runCatching { Api(token).me() }.getOrNull()
                    ?: run {
                        delay(1_000)
                        runCatching { Api(token).me() }.getOrNull()
                    }
            store.needsSetup = unfinished || me?.needsSetup == true
            store.setupUnknown = !unfinished && me == null
            _state.update { it.copy(signIn = null, busy = false, email = email, setupStep = 0) }
            refresh()
            onSignedIn()
        }
    }

    private enum class Kept {
        Choices,
        History,
        Term,
    }

    private val order = AnswerOrder<Kept>()

    fun loadChoices() {
        val sent = store.token
        val ask = order.asked()
        viewModelScope.launch(account) {
            try {
                val (c, history) = Api(sent).choices()
                if (order.askTakes(Kept.Choices, ask)) _state.update { it.copy(choices = c) }
                else if (order.askedDuringPress(Kept.Choices, ask)) loadChoices()
                if (order.askTakes(Kept.History, ask)) _state.update { it.copy(history = history) }
            } catch (e: Exception) {
                failure(e, sent)
            }
        }
    }

    fun undoChoice(c: sh.rcn.terminus.TripChoice) {
        val press = order.asked()
        attempt {
            val list = api().choice("undo", trip = c.trip, pref = c.pref)
            if (order.pressTakes(Kept.Choices, press)) _state.update { it.copy(choices = list) } else loadChoices()
        }
    }

    fun clearHistory() {
        val press = order.asked()
        attempt {
            api().clearHistory()
            order.pressTakes(Kept.History, press)
            _state.update { it.copy(history = 0, message = L.s(R.string.history_cleared)) }
        }
    }

    fun sendFeedback(note: String, onSent: () -> Unit) {
        attempt({ it.copy(busy = false) }) {
            _state.update { it.copy(busy = true) }
            api().feedback(note.trim(), BuildConfig.VERSION_NAME)
            _state.update { it.copy(busy = false, message = L.s(R.string.feedback_thanks)) }
            onSent()
        }
    }

    fun exportTo(uri: android.net.Uri) = export { getApplication<Application>().contentResolver.openOutputStream(uri) }

    internal fun export(open: () -> OutputStream?) {
        attempt {
            val json = api().export().toString(2)
            val written =
                withContext(Dispatchers.IO) {
                    try {
                        open()?.use { it.write(json.toByteArray()) } != null
                    } catch (e: Exception) {
                        false
                    }
                }
            _state.update { it.copy(message = L.s(if (written) R.string.export_saved else R.string.export_not_saved)) }
        }
    }

    fun loadDevices() {
        attempt {
            val d = api().devices()
            _state.update { it.copy(devices = d) }
        }
    }

    fun newPairCode() {
        attempt {
            val code = api().pairCode()
            _state.update { it.copy(pairCode = code) }
        }
    }

    fun closePairCode() {
        _state.update { it.copy(pairCode = null) }
        loadDevices()
    }

    fun removeDevice(d: Device, onSelf: () -> Unit) {
        attempt {
            api().removeDevice(d.id)
            if (d.current) {
                reset()
                onSelf()
            } else loadDevices()
        }
    }

    fun deleteAccount(onDone: () -> Unit) {
        attempt {
            api().deleteAccount()
            reset()
            onDone()
        }
    }

    fun setupShown() = _state.update { it.copy(setupDue = false) }

    fun reset() {
        leaveSignIn()
        endAccount()
        _state.value = AccountState()
    }

    private fun paired() {
        Waits.drop(Seen(Wait.AccountReady), Seen(Wait.OnboardingCard))
        endAccount()
        _state.update { it.paired() }
    }

    private fun endAccount() {
        account.cancelChildren()
        importJob?.cancel()
        importJob = null
        maker.forget()
        leave.over()
        onAccount = null
        saver.clear()
        langSent = null
        notes.forget()
    }
}
