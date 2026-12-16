package com.sangeet.player.playback

import android.app.PendingIntent
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.media3.common.MediaMetadata
import androidx.media3.session.LibraryResult
import androidx.media3.session.MediaLibraryService
import com.google.common.collect.ImmutableList
import com.sangeet.player.data.model.Track
import kotlinx.coroutines.guava.future
import kotlinx.coroutines.flow.first
import androidx.media3.session.MediaLibraryService.LibraryParams
import androidx.media3.session.MediaLibraryService.MediaLibrarySession
import android.content.Intent
import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultLoadControl
import android.content.Context
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.MediaSession
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.sangeet.player.MainActivity
import com.sangeet.player.SangeetApplication
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Background mein gaana bajane wali service (notification + lock screen + Bluetooth + Android Auto).
 * MediaLibraryService hai taaki car ki screen pe Liked / Recent / Daily Mix / Charts browse ho sakein.
 */
@OptIn(UnstableApi::class)
class PlaybackService : MediaLibraryService() {

    private var session: MediaLibrarySession? = null
    private var pausedByNoisyAt = 0L
    private var deviceCallback: AudioDeviceCallback? = null
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var errorStreak = 0
    /** When the internet went away during the current song (0: it didn't). */
    private var netLostAt = 0L
    private var lastNetPrepareAt = 0L
    private var quickFails = 0
    /** The saved queue was looked at (restored or not): saving may begin. */
    private var queueReady = false
    private var saveJob: Job? = null
    /** Queue files are written one at a time, off the main thread. */
    private val saveIo = Dispatchers.IO.limitedParallelism(1)

    override fun onCreate() {
        super.onCreate()
        val container = (application as SangeetApplication).container

        // "Normalize volume" runs inside the player's own audio chain (LoudnessLeveler), so it works on every phone.
        // A new one for this player: an audio processor must not move from one player to the next.
        val leveler = container.equalizer.newLeveler()
        val renderers = object : DefaultRenderersFactory(this) {
            override fun buildAudioSink(context: Context, enableFloatOutput: Boolean, enableAudioTrackPlaybackParams: Boolean): AudioSink =
                DefaultAudioSink.Builder(context)
                    .setEnableFloatOutput(enableFloatOutput)
                    .setEnableAudioTrackPlaybackParams(enableAudioTrackPlaybackParams)
                    .setAudioProcessors(arrayOf<AudioProcessor>(leveler))
                    .build()
        }
        val player = ExoPlayer.Builder(this, renderers)
            // A short internet drop is tried again for a while before it counts as an error (report #41).
            .setMediaSourceFactory(
                DefaultMediaSourceFactory(container.dataSourceFactory)
                    .setLoadErrorHandlingPolicy(NetworkRetryPolicy())
            )
            // 1 second buffer hote hi bajna shuru (default 2.5s) -> gaana jaldi chalta hai. Then it keeps loading,
            // by time and not size, up to 15 minutes ahead: the whole song (and the start of the next one) is
            // loaded, so a lost connection doesn't stop it (reports #41, #48: "100% buffering honi chahiye").
            // A 5-minute song at 320 kbps is ~12 MB.
            .setLoadControl(
                DefaultLoadControl.Builder()
                    .setBufferDurationsMs(600_000, 900_000, 1_000, 2_000)
                    .setPrioritizeTimeOverSizeThresholds(true)
                    .build()
            )
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(C.USAGE_MEDIA)
                    .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                    .build(),
                true,
            )
            .setHandleAudioBecomingNoisy(true)
            .setWakeMode(C.WAKE_MODE_NETWORK)
            .build()

        container.equalizer.attach(player.audioSessionId)

        player.addListener(object : Player.Listener {
            override fun onAudioSessionIdChanged(audioSessionId: Int) {
                container.equalizer.attach(audioSessionId)
            }

            override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
                netLostAt = 0L
                leveler.songKey = mediaItem?.mediaId
                saveQueueSoon(player)
                val id = mediaItem?.mediaId ?: return
                container.recommendations.markSeen(listOf(id))
                scope.launch { container.library.find(id)?.let { container.library.recordPlay(it) } }
            }

            override fun onIsPlayingChanged(isPlaying: Boolean) {
                if (isPlaying) {
                    errorStreak = 0
                    netLostAt = 0L
                }
            }

            override fun onTimelineChanged(timeline: androidx.media3.common.Timeline, reason: Int) {
                if (reason == Player.TIMELINE_CHANGE_REASON_PLAYLIST_CHANGED) saveQueueSoon(player)
            }

            override fun onShuffleModeEnabledChanged(shuffleModeEnabled: Boolean) = saveQueueSoon(player)

            override fun onRepeatModeChanged(repeatMode: Int) = saveQueueSoon(player)

            override fun onEvents(p: Player, events: Player.Events) {
                if (events.containsAny(
                        Player.EVENT_PLAY_WHEN_READY_CHANGED, Player.EVENT_PLAYBACK_STATE_CHANGED,
                        Player.EVENT_POSITION_DISCONTINUITY, Player.EVENT_MEDIA_ITEM_TRANSITION,
                    )
                ) savePlace(player)
            }

            override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
                pausedByNoisyAt = when {
                    playWhenReady -> 0L
                    reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY -> System.currentTimeMillis()
                    else -> 0L
                }
            }

            override fun onPlayerError(error: PlaybackException) {
                // The internet dropped or got too slow: wait for it on this song, don't jump to the next one.
                if (isNetworkProblem(error)) {
                    waitForInternet(player)
                    return
                }
                // The server refused the song's link (403 / 404): try it once more with another link (report #43).
                if (isRefusedLink(error)) {
                    val track = player.currentMediaItem?.mediaId?.let { container.library.peek(it) }
                    if (track != null && container.online.refuse(track)) {
                        android.util.Log.i("Sangeet", "link refused (${error.errorCodeName}) for ${track.title}: trying another link")
                        player.prepare()
                        return
                    }
                }
                // Ek gaana na chale to agla try karo (max 3 baar lagataar).
                errorStreak++
                if (errorStreak <= 3 && player.hasNextMediaItem()) {
                    player.seekToNextMediaItem()
                    player.prepare()
                    player.play()
                }
            }
        })

        scope.launch {
            container.settings.settings.collect { s ->
                player.skipSilenceEnabled = s.skipSilence
                if (player.playbackParameters.speed != s.playbackSpeed) player.setPlaybackSpeed(s.playbackSpeed)
            }
        }

        watchStall(player)
        restoreQueue(player)
        keepPlace(player)
        // Android refused to keep the music going in the background (Android 12+): say so in the log / reports.
        setListener(object : androidx.media3.session.MediaSessionService.Listener {
            override fun onForegroundServiceStartNotAllowedException() {
                android.util.Log.w("Sangeet", "playback: Android didn't let the music go on in the background (foreground service refused)")
            }
        })

        // The session (app, notification, lock screen, headset buttons) gets the player that fades pause and play.
        val fading = FadingPlayer(player)

        // Headphone / Bluetooth nikalne se ruka gaana, wapas lagate hi (30 min ke andar) chalu.
        val audio = getSystemService(AudioManager::class.java)
        deviceCallback = object : AudioDeviceCallback() {
            override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) {
                if (pausedByNoisyAt == 0L || !container.settings.current.headphoneResume) return
                if (System.currentTimeMillis() - pausedByNoisyAt > 30 * 60_000L) return
                if (addedDevices.any { it.isSink && it.type in HEADSET_TYPES }) {
                    pausedByNoisyAt = 0L
                    fading.play()
                }
            }
        }.also { audio.registerAudioDeviceCallback(it, Handler(Looper.getMainLooper())) }

        val openApp = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

        session = MediaLibrarySession.Builder(this, fading, object : MediaLibrarySession.Callback {
                override fun onGetLibraryRoot(
                    session: MediaLibrarySession,
                    browser: MediaSession.ControllerInfo,
                    params: LibraryParams?,
                ): ListenableFuture<LibraryResult<MediaItem>> =
                    Futures.immediateFuture(LibraryResult.ofItem(folder(ROOT, "Sangeet"), params))

                override fun onGetChildren(
                    session: MediaLibrarySession,
                    browser: MediaSession.ControllerInfo,
                    parentId: String,
                    page: Int,
                    pageSize: Int,
                    params: LibraryParams?,
                ): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> = scope.future {
                    val items = runCatching { children(parentId) }.getOrDefault(emptyList())
                    LibraryResult.ofItemList(ImmutableList.copyOf(items), params)
                }

                override fun onGetItem(
                    session: MediaLibrarySession,
                    browser: MediaSession.ControllerInfo,
                    mediaId: String,
                ): ListenableFuture<LibraryResult<MediaItem>> {
                    val t = container.library.peek(mediaId)
                    return Futures.immediateFuture(
                        if (t != null) LibraryResult.ofItem(MediaItems.fromTrack(t), null)
                        else LibraryResult.ofError(LibraryResult.RESULT_ERROR_BAD_VALUE)
                    )
                }

                // The headset's play button or Android's media controls after the app was ended (report #69): the
                // saved queue goes on where it stopped. (Only used when the player is empty.)
                override fun onPlaybackResumption(
                    mediaSession: MediaSession,
                    controller: MediaSession.ControllerInfo,
                ): ListenableFuture<MediaSession.MediaItemsWithStartPosition> = scope.future {
                    val saved = withContext(saveIo) { QueueStore.load() }
                        ?: throw UnsupportedOperationException("no saved queue")
                    container.library.remember(saved.tracks)
                    player.shuffleModeEnabled = saved.shuffle
                    player.repeatMode = saved.repeat
                    queueReady = true
                    android.util.Log.i("Sangeet", "queue: resumed ${saved.tracks.size} songs at ${saved.positionMs / 1000} s (${controller.packageName})")
                    MediaSession.MediaItemsWithStartPosition(saved.tracks.map { playable(it) }, saved.index, saved.positionMs)
                }

                override fun onAddMediaItems(
                    mediaSession: MediaSession,
                    controller: MediaSession.ControllerInfo,
                    mediaItems: MutableList<MediaItem>,
                ): ListenableFuture<MutableList<MediaItem>> {
                    val playable = mediaItems.map { item ->
                        val hls = container.library.peek(item.mediaId)?.streamUrl?.takeIf { it.contains(".m3u8") }
                        if (hls != null) item.buildUpon().setUri(Uri.parse(hls)).build()
                        else MediaItems.withUri(item)
                    }
                    return Futures.immediateFuture(playable.toMutableList())
                }
            })
            .setSessionActivity(openApp)
            .build()
    }

    // ------------------------------------------------------------ a song that "plays" but doesn't move

    /**
     * Dec 13 (LAVA tester, Android 16: "buffering 100% ho jati hai lekin play nahi hota", downloads too): the player
     * says it plays and the song is loaded, but the position stays where it is — the audio output takes nothing.
     * After 8 s like that the song is started again at the same point (stop + prepare builds the audio chain anew),
     * once per song, and the state goes to the log, so "Report a problem" shows what happened.
     */
    private fun watchStall(player: ExoPlayer) {
        scope.launch {
            var lastPos = -1L
            var still = 0
            var healed: String? = null
            while (true) {
                delay(2_000)
                val pos = player.currentPosition
                val stuck = player.playWhenReady &&
                    player.playbackState == Player.STATE_READY &&
                    player.playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_NONE &&
                    player.bufferedPosition - pos > 5_000 &&
                    pos == lastPos
                still = if (stuck) still + 1 else 0
                lastPos = pos
                if (still < 4) continue
                still = 0
                val id = player.currentMediaItem?.mediaId
                android.util.Log.w(
                    "Sangeet",
                    "playback stalled: $id at ${pos / 1000} s, loaded ${player.bufferedPosition / 1000} s, " +
                        "isPlaying ${player.isPlaying}, volume ${player.volume}, audio ${player.audioFormat?.sampleMimeType} " +
                        "${player.audioFormat?.sampleRate} Hz ${player.audioFormat?.pcmEncoding}" +
                        if (id == healed) " (already restarted once)" else " - starting it again",
                )
                if (id == healed) continue
                healed = id
                player.stop()
                player.prepare()
                player.seekTo(pos)
                player.play()
            }
        }
    }

    // ------------------------------------------------------------ the internet goes away during a song

    /**
     * A load failed because the phone has no internet, or the connection broke or timed out. Not for offline mode
     * (then only phone songs play) or a link that doesn't work (a bad link skips to the next song as before).
     */
    private fun isNetworkProblem(e: PlaybackException): Boolean {
        val c = (application as SangeetApplication).container
        if (c.settings.current.offlineMode) return false
        // Loading failed (2xxx) with no internet. Not a decoder / audio error: that one isn't fixed by waiting.
        if (e.errorCode in 2000..2999 && !c.network.refresh().online) return true
        if (e.errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED ||
            e.errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT
        ) return true
        return NetworkRetryPolicy.connectionProblem(e.cause)
    }

    /** The server answered, but with an error code (403 Forbidden, 404 Not Found…): the link itself is bad. */
    private fun isRefusedLink(e: PlaybackException): Boolean {
        if (e.errorCode == PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS) return true
        var cause: Throwable? = e.cause
        while (cause != null) {
            if (cause is androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException) return true
            cause = cause.cause
        }
        return false
    }

    /**
     * Report #41 (Oct 12): "network slow ho jaaye ya down ho jaye to instant next song pe switch na ho, 30 sec network
     * ka wait karna hai". The song stays where it stopped and goes on when the internet is back. After 30 seconds, a
     * downloaded song or phone file further on plays; with none, the song keeps waiting, for up to 10 minutes.
     *
     * Report #69 ("15-20 minute chalne ke baad app apne aap band ho jata hai songs bhi ruk jate hain"): the song used
     * to wait in the player's failed state. Then Android took the music notification away (no foreground service),
     * the phone slept (no wake lock, so the waiting loop stopped too) and a phone like the LAVA ended the app; the
     * music came back only when the app was opened. Now the song is prepared again at once, in this same call, so the
     * player never shows as stopped: it shows as loading, keeps the notification and the wake / Wi-Fi locks, and its
     * loader tries again by itself ([NetworkRetryPolicy]) until the internet is back.
     */
    private fun waitForInternet(player: ExoPlayer) {
        val c = (application as SangeetApplication).container
        val now = System.currentTimeMillis()
        if (netLostAt == 0L) netLostAt = now
        val waited = now - netLostAt
        // Normally each failure comes after the loader's own tries (25 s). Failing again at once, over and over, would
        // spin: then wait a few seconds between tries (the notification may go for that moment).
        quickFails = if (now - lastNetPrepareAt < 1_500) quickFails + 1 else 0
        lastNetPrepareAt = now
        if (quickFails >= 3 && waited < NET_GIVE_UP_MS) {
            scope.launch {
                delay(3_000)
                if (player.playerError != null) player.prepare()
            }
            return
        }
        when {
            waited < NET_WAIT_MS -> {
                android.util.Log.i("Sangeet", "internet problem during a song: waiting for it (${waited / 1000}s so far)")
                player.prepare()
            }
            waited < NET_GIVE_UP_MS -> {
                val start = player.currentMediaItemIndex + 1
                val onPhone = (start until player.mediaItemCount).firstOrNull { i ->
                    val id = player.getMediaItemAt(i).mediaId
                    c.downloads.localPath(id) != null || c.library.peek(id)?.source == com.sangeet.player.data.model.SourceType.LOCAL
                }
                if (onPhone != null) {
                    android.util.Log.i("Sangeet", "no internet for 30 s: playing a song that's on the phone")
                    netLostAt = 0L
                    player.seekToDefaultPosition(onPhone)
                    player.prepare()
                    player.play()
                } else {
                    android.util.Log.i("Sangeet", "no internet for ${waited / 1000} s: the song waits for it")
                    player.prepare()
                }
            }
            else -> {
                // 10 minutes: stop here. The song keeps its place, and Play goes on.
                android.util.Log.i("Sangeet", "no internet for 10 min: stopped waiting")
                netLostAt = 0L
            }
        }
    }

    // ------------------------------------------------------------ the queue survives the app (report #69)

    /** A song as the player needs it (an HLS radio station gets its own address, see onAddMediaItems). */
    private fun playable(t: Track): MediaItem {
        val item = MediaItems.fromTrack(t)
        val hls = t.streamUrl?.takeIf { it.contains(".m3u8") }
        return if (hls != null) item.buildUpon().setUri(Uri.parse(hls)).build() else item
    }

    /** Opened after Android ended the app: the last queue comes back at the same song and place, paused. */
    private fun restoreQueue(player: ExoPlayer) {
        val c = (application as SangeetApplication).container
        scope.launch {
            val saved = runCatching { withContext(saveIo) { QueueStore.load() } }.getOrNull()
            if (saved != null && player.mediaItemCount == 0) {
                c.library.remember(saved.tracks)
                if (player.mediaItemCount == 0) {
                    player.shuffleModeEnabled = saved.shuffle
                    player.repeatMode = saved.repeat
                    // Not prepared: nothing loads or plays until Play.
                    player.setMediaItems(saved.tracks.map { playable(it) }, saved.index, saved.positionMs)
                    android.util.Log.i(
                        "Sangeet",
                        "queue: restored ${saved.tracks.size} songs, '${saved.tracks[saved.index].title}' at ${saved.positionMs / 1000} s (paused)",
                    )
                }
            }
            queueReady = true
        }
    }

    /** Is the music meant to be playing (also while it loads or waits for the internet)? */
    private fun meantToPlay(player: Player) =
        player.playWhenReady && player.mediaItemCount > 0 &&
            (player.playbackState == Player.STATE_READY || player.playbackState == Player.STATE_BUFFERING)

    private fun savePlace(player: Player, playing: Boolean = meantToPlay(player)) {
        if (!queueReady && player.mediaItemCount == 0) return
        QueueStore.savePlace(player.currentMediaItem?.mediaId, player.currentPosition, playing)
    }

    /** The place every 5 s while the music plays, so a phone that ends the app loses at most a few seconds. */
    private fun keepPlace(player: ExoPlayer) {
        scope.launch {
            while (true) {
                delay(5_000)
                if (player.isPlaying) savePlace(player)
            }
        }
    }

    /** The songs changed: write the list a moment later (many changes in a row are written once). */
    private fun saveQueueSoon(player: ExoPlayer) {
        if (!queueReady && player.mediaItemCount == 0) return
        saveJob?.cancel()
        saveJob = scope.launch {
            delay(1_500)
            // Everything from the player is read here, on the main thread (ExoPlayer allows no other); only the
            // file is written off it.
            val (tracks, index) = queueSnapshot(player)
            val shuffle = player.shuffleModeEnabled
            val repeat = player.repeatMode
            withContext(saveIo) { QueueStore.saveList(tracks, index, shuffle, repeat) }
            savePlace(player)
        }
    }

    /** The queue's songs (only ones the app knows, so nothing is saved half) and the playing one's place in them. */
    private fun queueSnapshot(player: Player): Pair<List<Track>, Int> {
        val lib = (application as SangeetApplication).container.library
        val tracks = ArrayList<Track>(player.mediaItemCount)
        var index = -1
        for (i in 0 until player.mediaItemCount) {
            val t = lib.peek(player.getMediaItemAt(i).mediaId) ?: continue
            if (i == player.currentMediaItemIndex) index = tracks.size
            tracks += t
        }
        if (index < 0) index = if (tracks.isEmpty()) -1 else 0
        return tracks to index
    }

    // ------------------------------------------------------------ Android Auto browse tree

    private fun folder(id: String, title: String, subtitle: String? = null, art: String? = null): MediaItem =
        MediaItem.Builder()
            .setMediaId(id)
            .setMediaMetadata(
                MediaMetadata.Builder()
                    .setTitle(title)
                    .setSubtitle(subtitle)
                    .setArtworkUri(art?.let(Uri::parse))
                    .setIsBrowsable(true)
                    .setIsPlayable(false)
                    .setMediaType(MediaMetadata.MEDIA_TYPE_FOLDER_MIXED)
                    .build()
            )
            .build()

    private suspend fun children(parentId: String): List<MediaItem> {
        val c = (application as SangeetApplication).container
        suspend fun tracks(list: List<Track>): List<MediaItem> {
            val some = list.take(100)
            c.library.remember(some)
            return some.map(MediaItems::fromTrack)
        }
        return when {
            parentId == ROOT -> listOf(
                folder(LIKED, "Liked Songs"),
                folder(DAILY, "Daily Mix"),
                folder(RECENT, "Recently played"),
                folder(DOWNLOADS, "Downloads"),
                folder(CHARTS, "Top Charts"),
            )
            parentId == LIKED -> tracks(c.library.favoritesOnce())
            parentId == RECENT -> tracks(c.library.playedHistory(100).map { it.track })
            parentId == DOWNLOADS -> tracks(c.downloads.downloadedTracks.first())
            parentId == DAILY -> tracks(c.recommendations.refreshMixes().firstOrNull()?.tracks.orEmpty())
            parentId == CHARTS -> c.online.saavn.charts(c.settings.current).map { folder("$CHART_PREFIX${it.id}", it.title, it.subtitle, it.artworkUrl) }
            parentId.startsWith(CHART_PREFIX) -> tracks(c.online.saavn.playlistTracks(parentId.removePrefix(CHART_PREFIX)))
            else -> emptyList()
        }
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaLibrarySession? = session

    override fun onTaskRemoved(rootIntent: Intent?) {
        val player = session?.player
        if (player == null || !player.playWhenReady || player.mediaItemCount == 0) {
            stopSelf()
        }
    }

    override fun onDestroy() {
        deviceCallback?.let { getSystemService(AudioManager::class.java).unregisterAudioDeviceCallback(it) }
        // Leaving properly: the list (if a write was waiting) and the place, as not playing.
        (session?.player as? FadingPlayer)?.wrappedPlayer?.let { player ->
            if (saveJob?.isActive == true) {
                val (tracks, index) = queueSnapshot(player)
                QueueStore.saveList(tracks, index, player.shuffleModeEnabled, player.repeatMode)
            }
            savePlace(player, playing = false)
        }
        scope.cancel()
        session?.run {
            player.release()
            release()
        }
        session = null
        super.onDestroy()
    }

    private companion object {
        const val ROOT = "root"
        const val LIKED = "liked"
        const val RECENT = "recent"
        const val DAILY = "daily"
        const val DOWNLOADS = "downloads"
        const val CHARTS = "charts"
        const val CHART_PREFIX = "chart:"
        const val NET_WAIT_MS = 30_000L
        const val NET_GIVE_UP_MS = 10 * 60_000L

        val HEADSET_TYPES = setOf(
            AudioDeviceInfo.TYPE_WIRED_HEADSET,
            AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
            AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
            AudioDeviceInfo.TYPE_USB_HEADSET,
            AudioDeviceInfo.TYPE_BLE_HEADSET,
        )
    }
}
