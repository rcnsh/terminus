package sh.rcn.terminus.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import java.io.OutputStream
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelChildren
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
import sh.rcn.terminus.ImportPreview
import sh.rcn.terminus.ImportReview
import sh.rcn.terminus.Imported
import sh.rcn.terminus.L
import sh.rcn.terminus.Lang
import sh.rcn.terminus.Leaving
import sh.rcn.terminus.Lesson
import sh.rcn.terminus.MapFiles
import sh.rcn.terminus.Me
import sh.rcn.terminus.NewAccount
import sh.rcn.terminus.ParseError
import sh.rcn.terminus.ProfileChange
import sh.rcn.terminus.ProfileDoc
import sh.rcn.terminus.ProfileSaver
import sh.rcn.terminus.ProfileServer
import sh.rcn.terminus.R
import sh.rcn.terminus.Residence
import sh.rcn.terminus.RestoreTicket
import sh.rcn.terminus.SaveNote
import sh.rcn.terminus.SaveNotes
import sh.rcn.terminus.SavedProfile
import sh.rcn.terminus.Seen
import sh.rcn.terminus.Session
import sh.rcn.terminus.SessionState
import sh.rcn.terminus.SetupLeave
import sh.rcn.terminus.SetupList
import sh.rcn.terminus.Store
import sh.rcn.terminus.Tagged
import sh.rcn.terminus.TokenNotKept
import sh.rcn.terminus.Unplaced
import sh.rcn.terminus.UpdateRequired
import sh.rcn.terminus.Wait
import sh.rcn.terminus.Waits
import sh.rcn.terminus.deviceName
import sh.rcn.terminus.hour12
import sh.rcn.terminus.isLeftAsItIs
import sh.rcn.terminus.readAccount

data class Choosing(val row: Unplaced, val saving: Boolean = false, val error: String? = null)

data class AccountState(
    val generation: Int = 0,
    val deviceCount: Int? = null,
    val ending: Boolean = false,
    val profile: ProfileDoc? = null,
    val campus: Campus? = null,
    val devices: List<Device>? = null,
    val pairCode: String? = null,
    val busy: Boolean = false,
    val message: String? = null,
    val importing: Boolean = false,
    val reading: Boolean = false,
    val review: ImportReview? = null,
    val importAway: Boolean = false,
    val importLink: String? = null,
    val importError: String? = null,
    val importErrorSeen: Boolean = false,
    val imported: Imported? = null,
    val sharedLink: String? = null,
    val sharedNew: Boolean = false,
    val langChanged: Boolean = false,
    val langSaved: Int = 0,
    val needsReimport: Boolean = false,
    val term: String? = null,
    val setupPaused: Boolean = false,
    val setupElsewhere: Boolean = false,
    val storedAnswers: Boolean = false,
    val setupStep: Int = 0,
    val setupDue: Boolean = false,
    val newAccount: NewAccount? = null,
    val accountLate: Boolean = false,
    val leaving: Leaving? = null,
    val setupDone: Boolean = false,
    val saveNote: SaveNote? = null,
    val choosing: Choosing? = null,
    val unplacedSaved: Int = 0,
) {
    val setupAnswers: Boolean
        get() =
            importing ||
                setupElsewhere ||
                profile?.let { p ->
                    p.homeStops.isNotEmpty() ||
                        p.share != null ||
                        listOf("trips", "manual", "places").any { (p.json.optJSONArray(it)?.length() ?: 0) > 0 }
                } ?: storedAnswers

    val unplaced: List<sh.rcn.terminus.Unplaced>
        get() = profile?.unplaced.orEmpty()

    val hasImport: Boolean
        get() = profile?.let { it.share != null || it.trips.isNotEmpty() } == true

    val timetableSaved: Boolean
        get() = !importing && importError == null && (imported != null || hasImport)

    fun importOpen(changing: Boolean): Boolean =
        changing || importing || review != null || !hasImport || needsReimport || importError != null || sharedLink != null

    val savingImport: Boolean
        get() = importing && !reading

    val linkShown: String
        get() = sharedLink.takeIf { sharedNew } ?: importLink ?: sharedLink ?: profile?.share.orEmpty()

    val question: ImportReview?
        get() = review.takeUnless { importAway }

    val sharedWaits: Boolean
        get() = sharedNew && !importing && review == null

    val resumesSetup: Boolean
        get() = setupPaused && (setupAnswers || setupStep > 0)

    fun paired(generation: Int = this.generation) =
        AccountState(generation = generation, campus = campus, sharedLink = sharedLink, sharedNew = sharedNew, setupDone = true)
}

class AccountViewModel(app: Application) : AndroidViewModel(app) {
    private val store = Store(app)
    private var shown = store.session.value
    private val _state =
        MutableStateFlow(
            AccountState(
                generation = shown.generation,
                setupPaused = store.setupPaused,
                storedAnswers = store.setupAnswers,
                setupStep = store.setupStep,
            )
        )
    val state: StateFlow<AccountState> = _state

    private val account = SupervisorJob(viewModelScope.coroutineContext[Job])

    init {
        viewModelScope.launch(Dispatchers.Main) { store.session.collect { follow(it) } }
        viewModelScope.launch {
            state
                .map { it.setupPaused to it.setupAnswers }
                .distinctUntilChanged()
                .collect { (paused, answers) ->
                    if (!state.value.setupElsewhere && (store.setupPaused != paused || store.setupAnswers != answers))
                        store.rememberSetup(paused, answers)
                }
        }
        viewModelScope.launch {
            MapFiles.onCampusChange({ _state.value.campus != null }, Campus::parse) { campus, lang ->
                campusLoad.took(lang)
                _state.update { it.copy(campus = campus) }
            }
        }
    }

    private fun follow(now: SessionState = store.session.value) {
        val before = shown
        if (now == before) return
        shown = now
        val same = now.generation == before.generation
        when (now) {
            is SessionState.SignedOut -> if (before !is SessionState.SignedOut) reset()
            is SessionState.SettingUp ->
                if (same) _state.update { it.copy(setupDue = true) }
                else if (!ownsAccount()) {
                    endAccount()
                    _state.value =
                        AccountState(
                            generation = now.generation,
                            campus = _state.value.campus,
                            sharedLink = _state.value.sharedLink,
                            sharedNew = _state.value.sharedNew,
                            setupPaused = true,
                            setupElsewhere = true,
                            setupDue = true,
                        )
                }
            is SessionState.Paired ->
                if (same)
                    _state.update {
                        it.copy(setupPaused = false, setupElsewhere = false, setupDue = false, setupDone = true, setupStep = 0)
                    }
                else paired()
        }
    }

    private fun ownsAccount() = store.token?.let(saver::owns) == true

    private fun AccountState.resumed() =
        if (!setupElsewhere) copy(setupPaused = false)
        else copy(setupPaused = false, setupElsewhere = false, storedAnswers = store.setupAnswers, setupStep = store.setupStep)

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

    private fun attempt(
        failed: (AccountState) -> AccountState = { it },
        quiet: Boolean = false,
        sent: String? = store.token,
        block: suspend () -> Unit,
    ): Job {
        return viewModelScope.launch(account) {
            try {
                block()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val message = failure(e, sent).takeUnless { quiet }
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
        if (current.leaving != null || (current.newAccount == null && !store.unfinishedSetup)) return
        cancelImport()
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
            _state.update { it.resumed().copy(message = null) }
            store.rememberSetup(false, state.value.setupAnswers)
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
            if (store.paired || !state.value.busy) return@launch
            onAccount = onMade
            campusLoad.took(lang)
            _state.update { it.copy(busy = false, campus = list.campus, profile = ProfileDoc(list.profile)) }
            loadCampus()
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
        val doc = ProfileDoc(made.profile.json)
        val shown = saver.adopt(doc, made.profile.version, made.token)
        _state.update {
            it.copy(generation = store.session.value.generation, deviceCount = made.me.devices, profile = shown, term = made.me.term)
        }
        syncLang(doc)
        saver.flush()
        trackSetupEdits()
        loadCampus(again = true)
        return true
    }

    private suspend fun haveAccount(): Boolean =
        if (state.value.newAccount == NewAccount.Making) maker.made() else store.token != null || maker.made()

    private val leave =
        SetupLeave(
            viewModelScope,
            account = { importSettled() && haveAccount() },
            show = { from -> _state.update { it.copy(leaving = from) } },
        )

    fun refresh() {
        val token = store.token ?: return
        _state.update { it.copy(message = null) }
        viewModelScope.launch(account) { if (readAccount(Reading(token))) loadCampus() }
    }

    private inner class Reading(private val token: String) : AccountPhone {
        private val askedAt = saver.revision
        private val ask = order.asked()
        private val ticketAt = RestoreTicket.revision

        override val current
            get() = store.token == token

        override suspend fun me() = Api(token).me()

        override suspend fun profile() = Api(token).profile()

        override fun show(me: Me) {
            settle(me)
            if (me.devices != null && order.askTakes(Kept.Devices, ask)) _state.update { it.copy(deviceCount = me.devices) }
            if (me.hasRestoreTicket == false) viewModelScope.launch { RestoreTicket.keep(getApplication(), token, ticketAt) }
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
        if (me.needsSetup) store.needsSetup = true
    }

    private var settleJob: Job? = null

    fun settleSetup() {
        val token = store.token ?: return
        if (!store.setupUnknown || settleJob?.isActive == true) return
        settleJob =
            attempt(quiet = true) {
                val reading = Reading(token)
                val me = reading.me()
                if (reading.current) reading.show(me)
            }
    }

    private val campusLoad = LanguageLoad(viewModelScope, shown = { _state.value.campus != null })

    fun loadCampus(again: Boolean = false) =
        campusLoad.load(again) { lang, show ->
            try {
                val json = MapFiles.campus(getApplication(), store.token, lang) ?: return@load Waits.drop(Seen(Wait.StartTap))
                val c = withContext(Dispatchers.Default) { Campus.parse(json) }
                show { _state.update { it.copy(campus = c) } }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ParseError) {
                Waits.drop(Seen(Wait.StartTap))
                _state.update { it.copy(message = fail(e)) }
            } catch (e: Exception) {
                Waits.drop(Seen(Wait.StartTap))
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
                                unplacedSaved = if (save.doc.unplaced != before?.unplaced) it.unplacedSaved + 1 else it.unplacedSaved,
                            )
                        }
                        if (save.missed && placing.isNotEmpty()) notes.refused(L.s(R.string.class_changed_elsewhere))
                        if (save.placesFull) notes.refused(L.s(R.string.not_saved, L.s(R.string.map_places_full)))
                    }

                    override suspend fun refused(e: Exception, by: ProfileServer) {
                        Waits.drop(Seen(Wait.ProfileSave))
                        if (!saver.saving) langSent = null
                        val why = failure(e, (by as Server).token) ?: return
                        notes.refused(L.s(R.string.not_saved, why))
                    }
                },
            keepsFailed = { store.needsSetup },
        )

    fun saveNoteShown(note: SaveNote) = _state.update { if (it.saveNote == note) it.copy(saveNote = null) else it }

    fun edit(inARun: Boolean = false, tell: Boolean = true, change: ProfileChange) {
        val current = _state.value.profile ?: return
        if (current.isLeftAsItIs(change)) {
            saver.press()
            return trackSetupEdits()
        }
        if (store.token != null && !_state.value.importing) Waits.begin(Wait.ProfileSave)
        if (tell && !store.needsSetup && store.token != null) notes.changed()
        saver.edit(current, inARun, change)
        trackSetupEdits()
    }

    fun setResidence(r: Residence) {
        edit(change = saver.residence(_state.value.profile ?: return, r))
    }

    private var savingSetup: Job? = null

    private fun trackSetupEdits() {
        val setup = store.session.value as? SessionState.SettingUp ?: return
        importJob?.takeIf { it.isActive }?.let { setup.edits.add(it) }
        if (!saver.saving || savingSetup?.isActive == true) return
        val job = saves.launch { saver.settled() }
        savingSetup = job
        setup.edits.removeAll { it.isCompleted }
        setup.edits.add(job)
    }

    fun saveNow() = saver.press()

    override fun onCleared() = saver.flush()

    private class ImportRun(val link: String, var asks: Boolean) {
        var token: String? = null
        var preview: ImportPreview? = null
        var stale = false
        var landed: CompletableDeferred<Boolean>? = null
        var reading: Job? = null
    }

    private var importRun: ImportRun? = null
    private var importJob: Job? = null

    fun import(share: String) = import(share, asks = false)

    private fun import(share: String, asks: Boolean) {
        val link = share.trim()
        val current = _state.value
        if (link.isEmpty() || current.importing || current.review != null) return
        importRun
            ?.takeIf { !asks && it.preview != null && it.link == link && it.token == store.token }
            ?.let {
                return applyImport(it)
            }
        val run = ImportRun(link, asks)
        importRun = run
        val settled = store.token.takeIf { current.newAccount == null }
        saver.press()
        _state.update {
            it.copy(
                importing = true,
                reading = true,
                importAway = false,
                importLink = link,
                imported = null,
                message = null,
                importError = null,
            )
        }
        run.reading =
            viewModelScope.launch(account) {
                val token = if (haveAccount()) store.token?.takeIf { it == settled || saver.owns(it) } else null
                run.token = token ?: return@launch endImport()
                try {
                    saver.settled()
                    val preview = Api(token, hour12 = hour12(getApplication())).previewImport(link)
                    run.preview = preview
                    run.asks = run.asks || preview.needsConfirmation
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    endImport()
                    val message = failure(e, token) ?: return@launch
                    return@launch _state.update { it.copy(importError = message, importErrorSeen = false) }
                }
                if (run.asks) _state.update { it.copy(importing = false, reading = false, review = ImportReview(run.preview!!)) }
                else applyImport(run)
            }
    }

    private suspend fun importSettled(): Boolean = !_state.value.savingImport || importRun?.landed?.await() != false

    fun importShared() {
        if (!_state.value.sharedWaits) return
        val link = _state.value.sharedLink
        _state.update { it.copy(sharedNew = false) }
        if (link != null) import(link, asks = true)
    }

    fun confirmImport() {
        if (_state.value.review?.saving == false) importRun?.let(::applyImport)
    }

    fun cancelImport() {
        val run = importRun ?: return
        if (_state.value.savingImport) return
        run.reading?.cancel()
        endImport()
        if (run.stale) refresh()
    }

    fun leaveImport() {
        if (_state.value.savingImport) _state.update { it.copy(importAway = true) } else if (!_state.value.importAway) cancelImport()
    }

    fun importPageShown() = _state.update { it.copy(importAway = false) }

    private fun endImport() {
        importRun = null
        _state.update { it.copy(importing = false, reading = false, review = null, importAway = false, importLink = null) }
    }

    private fun applyImport(run: ImportRun) {
        val preview = run.preview ?: return
        val token = run.token?.takeIf { it == store.token } ?: return endImport()
        saver.press()
        saver.held = true
        _state.update {
            it.copy(
                importing = true,
                reading = false,
                review = if (run.asks) ImportReview(preview, saving = true) else null,
                imported = null,
                message = null,
                importError = null,
            )
        }
        val landed = CompletableDeferred<Boolean>()
        run.landed = landed
        val job = saves.launch {
            try {
                saver.settled()
                val sent = order.asked()
                val applied = Api(token, hour12 = hour12(getApplication())).applyImport(run.link, preview.review)
                order.pressTakes(Kept.Term, sent)
                val shown = saver.adopt(ProfileDoc(applied.profile), applied.version, token)
                endImport()
                _state.update {
                    it.copy(
                        imported = Imported.of(preview, applied),
                        profile = shown,
                        sharedLink = it.sharedLink?.takeIf { shared -> shared.trim() != run.link },
                        needsReimport = applied.needsReimport,
                        term = applied.term,
                    )
                }
                landed.complete(true)
                importDone()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val next = (e as? ApiError)?.preview
                if (next != null) {
                    run.preview = next
                    run.asks = true
                }
                run.stale = run.stale || e !is ApiError || e.status == 409 || e.status >= 500
                val why = failure(e, token) ?: return@launch endImport()
                _state.update {
                    if (run.asks) it.copy(importing = false, review = ImportReview(run.preview!!, error = why))
                    else it.copy(importing = false, importError = why, importErrorSeen = false)
                }
                if (_state.value.importAway) notes.refused(why)
                landed.complete(false)
                importDone()
            }
        }
        job.invokeOnCompletion { landed.complete(false) }
        importJob = job
        trackSetupEdits()
    }

    private fun showTerm(me: Me, ask: Int) {
        if (order.askTakes(Kept.Term, ask)) _state.update { it.copy(needsReimport = me.needsReimport, term = me.term) }
    }

    private suspend fun importDone() {
        if (state.value.setupPaused) store.rememberSetup(true, state.value.setupAnswers)
        saver.held = false
        saver.flush()
        saver.settled()
    }

    fun place(u: sh.rcn.terminus.Unplaced, to: String) = edit { it.resolve(u, to) }

    private var unplacedTaken = 0
    private val placing = mutableSetOf<Unplaced>()

    fun takeUnplacedSaved(): Boolean {
        val now = _state.value.unplacedSaved
        return (now > unplacedTaken).also { unplacedTaken = now }
    }

    private fun pending(lesson: Lesson) = _state.value.unplaced.firstOrNull { it.lesson == lesson }

    fun chooseStop(lesson: Lesson) {
        val token = store.token ?: return
        placing
            .firstOrNull { it.lesson == lesson }
            ?.let { row ->
                return _state.update { it.copy(choosing = Choosing(row, saving = true)) }
            }
        viewModelScope.launch(account) {
            if (pending(lesson) == null) readAccount(Reading(token))
            if (store.token != token) return@launch
            val row = pending(lesson)
            if (row != null) {
                _state.update { it.copy(choosing = Choosing(row)) }
                return@launch loadCampus()
            }
            if (_state.value.profile == null) return@launch notes.refused(L.s(R.string.cant_reach))
            notes.refused(L.s(R.string.class_changed_elsewhere))
            _state.update { it.copy(unplacedSaved = it.unplacedSaved + 1) }
        }
    }

    fun placeChosen(to: String) {
        val row = _state.value.choosing?.takeUnless { it.saving }?.row ?: return
        _state.update { it.copy(choosing = Choosing(row, saving = true)) }
        placing += row
        val change: ProfileChange = { it.resolve(row, to) }
        edit(change = change)
        viewModelScope.launch(account) {
            try {
                saver.settled(change)
            } finally {
                placing -= row
            }
            _state.update {
                val why = (it.saveNote as? SaveNote.NotSaved)?.why?.takeIf { _ -> row in it.unplaced }
                when {
                    it.choosing?.row != row -> it
                    why != null -> it.copy(choosing = Choosing(row, error = why), saveNote = null)
                    else -> it.copy(choosing = null)
                }
            }
        }
    }

    fun closeChoice() = _state.update { it.copy(choosing = null) }

    fun skip(u: sh.rcn.terminus.Unplaced) = edit { it.resolve(u, null) }

    fun restoreSkipped(u: sh.rcn.terminus.Unplaced) = edit { it.restoreSkipped(u) }

    fun shared(link: String) {
        cancelImport()
        _state.update { it.resumed().copy(sharedLink = link, sharedNew = true) }
    }

    fun dismissShared() = _state.update { it.copy(sharedLink = null, sharedNew = false) }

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
        if ((_state.value.profile ?: return).lang != lang) langSent = lang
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

    fun finishSetup(from: Leaving, onDone: () -> Unit) {
        cancelImport()
        leave.start(
            from,
            left = {
                val account = shown.generation
                synchronized(Store) {
                    follow()
                    if (shown.generation != account && !ownsAccount()) {
                        leave.over()
                        return@start
                    }
                    val choicesFirst = saver.saving
                    val p = _state.value.profile
                    if (saver.keepsWhatFailed) _state.update { it.copy(saveNote = null) }
                    if (p != null && "onboarding" !in p.seen) saver.edit(p) { it.markSeen("onboarding") } else saver.press()
                    store.finishSetup(if (choicesFirst) saves.launch { saver.settled() } else null)
                    shown = store.session.value
                }
                onDone()
                _state.update { it.copy(setupDone = true, setupStep = 0) }
            },
            stayed = { Waits.drop(Seen(Wait.OnboardingCard)) },
        )
    }

    fun setupLeft() {
        leave.over()
        _state.update { it.copy(setupDone = false, importError = it.importError.takeUnless { _ -> it.importErrorSeen }) }
    }

    private enum class Kept {
        Term,
        Devices,
    }

    private val order = AnswerOrder<Kept>()

    fun sendFeedback(note: String, contact: String, onSent: () -> Unit) {
        attempt({ it.copy(busy = false) }) {
            _state.update { it.copy(busy = true) }
            api().feedback(note, contact, BuildConfig.VERSION_NAME)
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

    fun countDevices() = askDevices(quiet = true)

    fun loadDevices() = askDevices(quiet = false)

    private fun askDevices(quiet: Boolean) {
        val ask = order.asked()
        attempt(quiet = quiet) {
            val d = api().devices()
            val count = order.askTakes(Kept.Devices, ask)
            _state.update {
                it.copy(devices = d, deviceCount = if (count) d.count { one -> !one.watch && !one.installing } else it.deviceCount)
            }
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

    fun removeDevice(d: Device) {
        attempt {
            try {
                api().removeDevice(d.id)
            } catch (e: ApiError) {
                if (e.status != 404) throw e
            }
            loadDevices()
        }
    }

    internal fun leaveAccount(way: Leave, generation: Int, onDone: () -> Unit) {
        val token =
            synchronized(Store) {
                if (store.session.value.generation != generation) return
                store.token ?: return
            }
        if (state.value.ending) return
        _state.update { it.copy(ending = true, message = null) }
        attempt({ it.copy(ending = false) }, sent = token) {
            try {
                when (way) {
                    Leave.Unpair -> Api(token).logout()
                    Leave.Delete -> Api(token).deleteAccount()
                }
            } catch (e: ApiError) {
                if (way != Leave.Unpair || e.status != 409) throw e
                if (store.token != token) return@attempt
                order.askTakes(Kept.Devices, order.asked())
                _state.update { it.copy(ending = false, deviceCount = 1, message = L.s(R.string.unpair_last_device)) }
                countDevices()
                return@attempt
            }
            synchronized(Store) {
                if (store.token != token) return@attempt
                reset()
                onDone()
            }
        }
    }

    fun setupShown() = _state.update { it.copy(setupDue = false) }

    fun reset() {
        endAccount()
        _state.value = AccountState()
    }

    private fun paired() {
        Waits.drop(Seen(Wait.AccountReady), Seen(Wait.OnboardingCard))
        endAccount()
        _state.update { it.paired(shown.generation) }
    }

    private fun endAccount() {
        account.cancelChildren()
        importJob?.cancel()
        importJob = null
        importRun = null
        maker.forget()
        leave.over()
        onAccount = null
        saver.clear()
        savingSetup = null
        langSent = null
        notes.forget()
    }
}
