package sh.rcn.terminus.ui

import android.app.Application
import android.os.PowerManager
import android.os.SystemClock
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import sh.rcn.terminus.Api
import sh.rcn.terminus.ApiError
import sh.rcn.terminus.Asking
import sh.rcn.terminus.Board
import sh.rcn.terminus.CampusMap
import sh.rcn.terminus.LiveBus
import sh.rcn.terminus.Locator
import sh.rcn.terminus.MapAhead
import sh.rcn.terminus.MapFiles
import sh.rcn.terminus.MapGeoJson
import sh.rcn.terminus.MapPhone
import sh.rcn.terminus.ParseError
import sh.rcn.terminus.Seen
import sh.rcn.terminus.ServerClock
import sh.rcn.terminus.Session
import sh.rcn.terminus.Store
import sh.rcn.terminus.Wait
import sh.rcn.terminus.Waits

sealed interface BusStatus {
    data object Finding : BusStatus

    data class Running(val count: Int) : BusStatus

    data object NoneRunning : BusStatus

    data object Old : BusStatus

    data object Unavailable : BusStatus
}

sealed interface MapSheet {
    data class Stop(val code: String, val from: Bus? = null, val open: Boolean = false, val line: Boolean = false) : MapSheet

    data class Bus(val id: String, val stops: Boolean = false, val all: Boolean = false) : MapSheet
}

sealed interface MapAim {
    val turn: Int

    data class Campus(override val turn: Int = 0) : MapAim

    data class Line(val svc: String, override val turn: Int) : MapAim

    data class Stop(val code: String, val close: Boolean, override val turn: Int) : MapAim

    data class Bus(val lat: Double, val lon: Double, val close: Boolean, override val turn: Int) : MapAim
}

data class MapUi(
    val campus: CampusMap? = null,
    val core: Set<String> = emptySet(),
    val routesJson: String = MapGeoJson.EMPTY,
    val stopsJson: String = MapGeoJson.EMPTY,
    val style: String? = null,
    val failed: Boolean = false,
    val selected: String? = null,
    val buses: List<LiveBus> = emptyList(),
    val busesStale: Boolean = false,
    val busAnswers: Int = 0,
    val busStatus: BusStatus? = null,
    val sheet: MapSheet? = null,
    val aim: MapAim? = MapAim.Campus(),
    val board: Board? = null,
    val boardFailed: Boolean = false,
    val boardError: Boolean = false,
    val me: Pair<Double, Double>? = null,
    val downloading: Boolean = false,
    val downloadFailed: Boolean = false,
)

internal val MapUi.saysOnlyACount
    get() = busStatus is BusStatus.Running && !busesStale && !downloading && !downloadFailed

private fun MapUi.withoutSheet() = copy(sheet = null, board = null, aim = aim.takeIf { it is MapAim.Campus || it is MapAim.Line })

private const val BUSES_OLD_MS = 15_000L

class MapViewModel(app: Application) : AndroidViewModel(app) {
    private val store = Store(app)
    private val _state = MutableStateFlow(MapUi())
    val state: StateFlow<MapUi> = _state

    private var styleKey: Pair<Boolean, Boolean>? = null
    private var styleJob: Job? = null
    private val campusLoad = LanguageLoad(viewModelScope, shown = { _state.value.campus != null })
    private var tilesJob: Job? = null
    private var styleFailed = false
    private var campusFailed = false

    private var busesAt = 0L

    private var turns = 0

    private fun aimStop(code: String, close: Boolean = false) = MapAim.Stop(code, close, ++turns)

    private fun MapUi.aimBus(id: String, close: Boolean = false) =
        buses.firstOrNull { it.id == id }?.let { MapAim.Bus(it.lat, it.lon, close, ++turns) }

    var publicBuses = false

    init {
        viewModelScope.launch {
            MapFiles.onCampusChange({ _state.value.campus != null }, ::readCampus) { read, lang ->
                campusLoad.took(lang)
                showCampus(read)
            }
        }
    }

    private var aheadIn = false to false

    private val ahead =
        MapAhead(
            object : MapPhone {
                private val ctx = getApplication<Application>()

                override val ready
                    get() = store.paired && !store.needsSetup

                override val asking
                    get() = Asking.now

                override val metered
                    get() = MapFiles.metered(ctx)

                override val savingBattery
                    get() = ctx.getSystemService(PowerManager::class.java)?.isPowerSaveMode == true

                override suspend fun mapDue() = MapFiles.tilesDue(ctx)

                override fun fetch() {
                    val (dark, zh) = aheadIn
                    viewModelScope.launch {
                        MapFiles.style(ctx, dark, zh)
                        MapFiles.keepTiles(ctx, waitedFor = false)
                    }
                }
            }
        )

    suspend fun whileCardShows(dark: Boolean, zh: Boolean) {
        aheadIn = dark to zh
        ahead.whileCardShows()
    }

    private fun readCampus(json: JSONObject): Triple<CampusMap, Set<String>, Pair<String, String>> {
        val (campus, core) = CampusMap.parse(json)
        return Triple(campus, core, MapGeoJson.routes(campus) to MapGeoJson.stops(campus))
    }

    private fun showCampus(read: Triple<CampusMap, Set<String>, Pair<String, String>>) {
        val (campus, core, lines) = read
        _state.update { s ->
            s.copy(campus = campus, core = core, routesJson = lines.first, stopsJson = lines.second).let { it.copy(failed = failed(it)) }
        }
    }

    private fun noMap() = Waits.drop(Seen(Wait.MapFrame), Seen(Wait.MapStreets), Seen(Wait.MapBus))

    private fun noBuses() = Waits.drop(Seen(Wait.MapBus))

    private fun failed(s: MapUi) = (s.campus == null && campusFailed) || (s.style == null && styleFailed)

    fun open(dark: Boolean, zh: Boolean) {
        val ctx = getApplication<Application>()
        val key = dark to zh
        if (_state.value.failed) {
            styleFailed = false
            campusFailed = false
            _state.update { it.copy(failed = false) }
        }
        if (styleKey != key || (_state.value.style == null && styleJob?.isActive != true)) {
            styleKey = key
            styleJob?.cancel()
            styleJob = viewModelScope.launch {
                val style = MapFiles.style(ctx, dark, zh)
                styleFailed = style == null
                if (style == null) noMap()
                if (style == null && styleKey == key) styleKey = null
                _state.update { s -> s.copy(style = style ?: s.style).let { it.copy(failed = failed(it)) } }
            }
        }
        loadCampus()
        if ((_state.value.campus == null || _state.value.downloadFailed) && tilesJob?.isActive != true) {
            tilesJob = viewModelScope.launch {
                val before = MapFiles.tilesPath(ctx)
                if (before == null) _state.update { it.copy(downloading = true, downloadFailed = false) }
                val after = MapFiles.keepTiles(ctx)
                if (after == null) Waits.drop(Seen(Wait.MapStreets))
                _state.update { it.copy(downloading = false, downloadFailed = after == null) }
                val shown = styleKey
                if (after != null && after != before && shown != null) {
                    MapFiles.style(ctx, shown.first, shown.second)?.let { style ->
                        if (styleKey == shown) _state.update { it.copy(style = style) }
                    }
                }
            }
        }
    }

    private fun loadCampus() = campusLoad.load { lang, show ->
        val ctx = getApplication<Application>()
        val token = store.token
        try {
            val json = MapFiles.campus(ctx, token, lang)
            campusFailed = json == null
            if (json == null) {
                noMap()
                _state.update { it.copy(failed = failed(it)) }
            } else {
                val read = withContext(Dispatchers.Default) { readCampus(json) }
                show { showCampus(read) }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (e is ApiError && e.status == 401) Session.rejected(ctx, token)
            campusFailed = true
            noMap()
            _state.update { it.copy(failed = failed(it)) }
        }
    }

    fun show(svc: String) {
        if (_state.value.selected != svc) choose(svc)
    }

    fun choose(svc: String?) {
        val next = if (svc == _state.value.selected) null else svc
        if (next == null) noBuses() else Waits.begin(Wait.MapBus)
        _state.update {
            val open = it.sheet as? MapSheet.Stop
            it.copy(
                selected = next,
                buses = emptyList(),
                busesStale = false,
                busStatus = if (next == null) null else BusStatus.Finding,
                sheet = open?.let { stop -> if (next == null) stop.copy(line = false) else stop.copy(open = false, line = true) },
                aim = if (next != null) MapAim.Line(next, ++turns) else open?.let { stop -> aimStop(stop.code) },
            )
        }
    }

    suspend fun refreshBuses() {
        val svc = _state.value.selected ?: return
        val token = store.token ?: return
        if (_state.value.busStatus is BusStatus.Running) noBuses()
        try {
            val list = Api(token).buses(svc)
            if (svc != _state.value.selected) return
            val status =
                when {
                    !list.available -> BusStatus.Unavailable
                    list.buses.isEmpty() -> if (list.stale) BusStatus.Old else BusStatus.NoneRunning
                    else -> BusStatus.Running(list.buses.size)
                }
            if (status !is BusStatus.Running) noBuses()
            busesAt = SystemClock.elapsedRealtime()
            _state.update { s ->
                val gone = (s.sheet as? MapSheet.Bus)?.let { open -> list.buses.none { it.id == open.id } } == true
                (if (gone) s.withoutSheet() else s).copy(
                    buses = list.buses,
                    busesStale = list.stale && list.buses.isNotEmpty(),
                    busAnswers = s.busAnswers + 1,
                    busStatus = status,
                )
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (svc == _state.value.selected) noBuses()
            if (e is ApiError && e.status == 401) {
                Session.rejected(getApplication(), token)
                return
            }
            val old = SystemClock.elapsedRealtime() - busesAt > BUSES_OLD_MS
            if (svc == _state.value.selected)
                _state.update { it.copy(busStatus = BusStatus.Unavailable, busesStale = it.busesStale || (old && it.buses.isNotEmpty())) }
        }
    }

    fun openStop(code: String) = _state.update {
        val open = (it.sheet as? MapSheet.Stop)?.takeIf { stop -> stop.code == code }
        if (open != null) it.copy(sheet = open.copy(line = false), aim = aimStop(code))
        else it.copy(sheet = MapSheet.Stop(code), board = null, boardFailed = false, boardError = false, aim = aimStop(code))
    }

    fun unfold(open: Boolean) = _state.update { s -> (s.sheet as? MapSheet.Stop)?.let { s.copy(sheet = it.copy(open = open)) } ?: s }

    fun movedByHand() = _state.update { it.copy(aim = null) }

    fun recentre() = _state.update { it.copy(aim = MapAim.Campus(++turns)) }

    fun showStop(code: String, from: MapSheet.Bus? = null) = _state.update {
        if (it.campus != null && it.campus.stop(code) == null) it
        else
            it.copy(
                sheet = MapSheet.Stop(code, from),
                board = null,
                boardFailed = false,
                boardError = false,
                aim = aimStop(code, close = true),
            )
    }

    fun openBus(id: String) = _state.update { it.copy(sheet = MapSheet.Bus(id), aim = it.aimBus(id)) }

    fun closeSheet() = _state.update { it.withoutSheet() }

    fun back() = _state.update { s ->
        val from = (s.sheet as? MapSheet.Stop)?.from?.takeIf { b -> s.buses.any { it.id == b.id } }
        if (from == null) s.withoutSheet() else s.copy(sheet = from, board = null, aim = s.aimBus(from.id, close = true))
    }

    fun home() {
        noBuses()
        _state.update {
            it.copy(
                selected = null,
                buses = emptyList(),
                busesStale = false,
                busStatus = null,
                sheet = null,
                board = null,
                aim = MapAim.Campus(++turns),
            )
        }
    }

    suspend fun refreshBoard() {
        val code = (_state.value.sheet as? MapSheet.Stop)?.code ?: return
        val token = store.token ?: return
        fun open() = (_state.value.sheet as? MapSheet.Stop)?.code == code
        try {
            val board = Api(token).board(code, publicBuses).copy(gotMs = ServerClock.now())
            if (open()) _state.update { it.copy(board = board, boardFailed = false, boardError = false) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiError) {
            when (e.status) {
                401 -> Session.rejected(getApplication(), token)
                404 ->
                    if (open())
                        _state.update {
                            it.copy(board = Board(code, "", null, false, emptyList(), null), boardFailed = false, boardError = false)
                        }
                else -> if (open()) _state.update { it.copy(board = null, boardError = true, boardFailed = false) }
            }
        } catch (e: ParseError) {
            if (open()) _state.update { it.copy(board = null, boardError = true, boardFailed = false) }
        } catch (e: Exception) {
            if (open()) _state.update { it.copy(board = null, boardFailed = true, boardError = false) }
        }
    }

    suspend fun locate() {
        val ctx = getApplication<Application>()
        val at = Locator.current(ctx) ?: return
        _state.update { it.copy(me = at.latitude to at.longitude) }
    }
}
