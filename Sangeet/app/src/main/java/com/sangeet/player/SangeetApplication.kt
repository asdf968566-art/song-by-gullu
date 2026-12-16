package com.sangeet.player

import android.app.Application
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.ResolvingDataSource
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.datasource.okhttp.OkHttpDataSource
import com.sangeet.player.data.LibraryRepository
import com.sangeet.player.data.LocalMusicRepository
import com.sangeet.player.data.NetworkMonitor
import com.sangeet.player.data.OnlineRepository
import com.sangeet.player.data.db.SangeetDatabase
import com.sangeet.player.data.download.DownloadRepository
import com.sangeet.player.data.download.SmartDownloadWorker
import com.sangeet.player.data.db.ListenEntity
import com.sangeet.player.data.lyrics.LyricsRepository
import com.sangeet.player.data.playlist.PlaylistImporter
import com.sangeet.player.data.recommend.RecommendationRepository
import com.sangeet.player.data.remote.Http
import com.sangeet.player.data.settings.SettingsRepository
import com.sangeet.player.data.update.AppUpdater
import com.sangeet.player.playback.EqualizerManager
import com.sangeet.player.playback.PlayerConnection
import com.sangeet.player.playback.StreamResolver
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import com.sangeet.player.data.model.SourceType

class SangeetApplication : Application() {
    @Volatile private var built: AppContainer? = null
    private val ready = java.util.concurrent.CountDownLatch(1)

    /**
     * Saari repositories, built in [onCreate].
     *
     * Report #105 (Dec 12, LAVA, Android 16): "lateinit property container has not been initialized", 5 crashes in a
     * row on DefaultDispatcher. WorkManager starts before Application.onCreate (androidx.startup) and runs a job that
     * is still queued, the download queue (one long job since Dec 12), on a background thread at once, so the job
     * asked for the container while onCreate was still building it. A background caller now waits for it (≤ 30 s)
     * instead of crashing the app. The main thread never waits (it builds it).
     */
    val container: AppContainer
        get() {
            built?.let { return it }
            if (android.os.Looper.myLooper() != android.os.Looper.getMainLooper()) {
                ready.await(30, java.util.concurrent.TimeUnit.SECONDS)
            }
            return built ?: throw UninitializedPropertyAccessException("container is not built yet")
        }

    override fun onCreate() {
        super.onCreate()
        com.sangeet.player.data.CrashReporter.install(this)
        // How the last run ended (was music playing?) and where the saved queue is: before anything plays.
        com.sangeet.player.playback.QueueStore.init(this)
        try {
            built = AppContainer(this)
        } finally {
            ready.countDown()
        }
    }
}

/** Saari repositories ek jagah (simple manual dependency injection). */
@OptIn(UnstableApi::class)
class AppContainer(private val app: Application) {
    val appContext: android.content.Context get() = app
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    /** A screen to open when the app is launched from a notification. */
    val openRoute = kotlinx.coroutines.flow.MutableStateFlow<String?>(null)

    val database = SangeetDatabase.create(app)
    val settings = SettingsRepository(app, scope)
    val network = NetworkMonitor(app)
    val online = OnlineRepository(settings, network)
    val local = LocalMusicRepository(app)
    val library = LibraryRepository(database, scope)
    val downloads = DownloadRepository(app, database.downloadDao(), library, settings, scope)
    val lyrics = LyricsRepository(database.lyricsDao(), online)
    val importer = PlaylistImporter(app, local, online)
    val equalizer = EqualizerManager(app)
    val updater = AppUpdater(app, settings)
    val aiDj = com.sangeet.player.data.ai.AiDj(online, settings)
    /** The nightly catalog's popular songs per language (also Pahadi). */
    val catalog = com.sangeet.player.data.recommend.CatalogPool(app, scope)
    val recommendations = RecommendationRepository(app, library, local, online, settings, catalog, database.listenDao())
    /** The listener's singers: picked in Settings, then the most played (Home's "Your singers"). */
    val singers = com.sangeet.player.data.Singers(app, settings, online, database)

    /** The catalog's songs that fit a category (Pahadi, Garhwali, Haryanvi Badmashi...), for its list and Home row. */
    fun catalogFor(cat: com.sangeet.player.data.Category): List<com.sangeet.player.data.model.Track> =
        catalog.songs(cat.language)
            .filter { t -> cat.match?.containsMatchIn(if (cat.youtube.isNotEmpty()) "${t.title} ${t.artist} ${t.album}" else t.title) ?: true }
            .shuffled()
            .take(80)
    val player = PlayerConnection(app, library, scope).apply {
        radio = { seed, exclude, avoid -> recommendations.radio(seed, exclude, avoid = avoid) }
        autoplayEnabled = { settings.current.autoplay }
        crossfadeMs = { settings.current.crossfadeSec * 1000L }
        onListened = { t, start, ms ->
            database.listenDao().insert(ListenEntity(trackId = t.id, title = t.title, artist = t.artist, startedAt = start, playedMs = ms))
        }
    }
    /** Listen together: phones in one room play the same song at the same moment. */
    val together = com.sangeet.player.data.Together(player, scope)

    init {
        // The AI DJ uses the app's radio, For You and the listener's taste.
        aiDj.radio = { seed -> recommendations.radio(seed, setOf(seed.id), 40) }
        aiDj.forYou = { recommendations.suggestions(limit = 40).map { it.track } }
        aiDj.taste = {
            val top = database.listenDao().topArtists(0L, 8).map { it.artist.substringBefore(",").trim() }.filter { it.isNotBlank() }.distinct()
            if (top.isEmpty()) "" else "The listener plays these singers most: ${top.joinToString(", ")}."
        }
        // Home screen widget ko player ke saath update rakho
        scope.launch {
            player.state.map { Triple(it.current?.id, it.isPlaying, it.current?.artworkUrl) }.distinctUntilChanged().collect {
                runCatching { com.sangeet.player.ui.widget.SangeetWidget.update(app, player.state.value) }
            }
        }
        // Listening data for everyone's suggestions: now and then when online (Settings can turn it off).
        scope.launch {
            settings.settings.map { it.shareListening }.distinctUntilChanged().collect {
                runCatching { com.sangeet.player.data.community.Community.schedule(app, it) }
            }
        }
        // Sync with another phone (when a sync code is set): on start, and a little after likes / playlists change.
        scope.launch {
            kotlinx.coroutines.delay(5_000)
            kotlinx.coroutines.flow.combine(library.favoriteIds, library.playlists) { a, b -> a.size to b.map { it.name to it.trackCount } }
                .distinctUntilChanged()
                .collectLatest {
                    kotlinx.coroutines.delay(20_000) // wait until the changes stop
                    if (com.sangeet.player.data.CloudSync.code(app) != null && online.canGoOnline) {
                        kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable) {
                            runCatching { com.sangeet.player.data.CloudSync.sync(app, library) }
                                .onFailure { e -> android.util.Log.w("Sangeet", "sync: ${e.message}") }
                        }
                    }
                }
        }
        // How many phones use the app (a number only; the owner dashboard shows it).
        scope.launch { runCatching { com.sangeet.player.data.Usage.countMe(app, com.sangeet.player.data.Usage.emulator()) } }
        // One song picked for you every morning (Settings → Song of the day).
        scope.launch {
            settings.settings.map { it.songOfTheDay }.distinctUntilChanged().collect {
                runCatching { com.sangeet.player.data.notify.SongOfTheDay.schedule(app, it) }
            }
        }
        // "New from your singers" notifications (Settings → New song alerts).
        scope.launch {
            settings.settings.map { it.newSongAlerts }.distinctUntilChanged().collect {
                runCatching { com.sangeet.player.data.notify.NewSongs.schedule(app, it) }
            }
        }
        // Updates on its own whenever there's internet (Settings → App update → Update automatically).
        scope.launch {
            settings.settings.map { it.autoUpdate }.distinctUntilChanged().collect {
                runCatching { com.sangeet.player.data.update.AutoUpdate.schedule(app, it) }
            }
        }
        // Smart downloads on/off ke hisaab se roz ka kaam lagao / hatao
        scope.launch {
            settings.settings.map { it.smartDownloads }.distinctUntilChanged().collect {
                runCatching { SmartDownloadWorker.schedule(app, it) }
            }
        }
        // Agle 2 gaanon ka YouTube link pehle se nikaal lo, taaki next dabate hi bajne lage.
        scope.launch {
            player.state.map { it.queueIndex to it.queue.map { t -> t.id } }.distinctUntilChanged().collect { (idx, _) ->
                val q = player.state.value.queue
                val upcoming = (1..2).mapNotNull { q.getOrNull(idx + it) }.filter { it.source == SourceType.YOUTUBE }
                if (upcoming.isEmpty() || !online.canGoOnline) return@collect
                launch(Dispatchers.IO) {
                    upcoming.forEach { t -> runCatching { online.streamUrl(t, online.streamingQuality()) } }
                }
            }
        }
        // Track record se auto playlists roz update hoti rehti hain.
        scope.launch {
            delay(8_000)
            if (settings.current.autoPlaylists) runCatching { recommendations.syncAutoPlaylists() }
        }
    }

    /** Stream kiye gaane 512 MB tak cache mein rehte hain, dobara bajane pe data nahi lagta. */
    private val mediaCache: SimpleCache by lazy {
        SimpleCache(
            File(app.cacheDir, "media"),
            LeastRecentlyUsedCacheEvictor(512L * 1024 * 1024),
            StandaloneDatabaseProvider(app),
        )
    }

    val dataSourceFactory: DataSource.Factory by lazy {
        val http = OkHttpDataSource.Factory(Http.client).setUserAgent(Http.USER_AGENT)
        val cached = CacheDataSource.Factory()
            .setCache(mediaCache)
            .setUpstreamDataSourceFactory(http)
            .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)
        // DefaultDataSource file:// aur content:// khud padhta hai, http ko cache se bhejta hai.
        val routed = DefaultDataSource.Factory(app, cached)
        ResolvingDataSource.Factory(routed, StreamResolver(library, online, downloads))
    }
}
