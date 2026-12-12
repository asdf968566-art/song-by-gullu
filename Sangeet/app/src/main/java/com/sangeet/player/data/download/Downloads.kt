package com.sangeet.player.data.download

import com.sangeet.player.data.Rx
import com.sangeet.player.MainActivity
import android.content.Intent
import android.app.PendingIntent
import kotlinx.coroutines.flow.combine
import androidx.work.OutOfQuotaPolicy
import androidx.work.ForegroundInfo
import androidx.core.app.NotificationCompat
import android.os.Build
import android.content.pm.ServiceInfo
import android.app.NotificationManager
import android.app.NotificationChannel
import android.content.Context
import android.net.Uri
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import com.sangeet.player.SangeetApplication
import com.sangeet.player.data.LibraryRepository
import com.sangeet.player.data.db.DownloadDao
import com.sangeet.player.data.db.DownloadEntity
import com.sangeet.player.data.db.TrackEntity
import com.sangeet.player.data.model.AudioQuality
import com.sangeet.player.data.model.DownloadInfo
import com.sangeet.player.data.model.DownloadState
import com.sangeet.player.data.model.SourceType
import com.sangeet.player.data.model.Track
import com.sangeet.player.data.remote.Http
import com.sangeet.player.data.settings.SettingsRepository
import java.io.File
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.Request
import androidx.work.BackoffPolicy
import androidx.work.WorkRequest
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.delay
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive

/**
 * Online gaane app ke private storage mein save hote hain (Spotify offline jaisa),
 * phir bina internet ke app ke andar bajte hain.
 */
class DownloadRepository(
    private val context: Context,
    private val dao: DownloadDao,
    private val library: LibraryRepository,
    private val settings: SettingsRepository,
    scope: CoroutineScope,
) {
    val downloads: StateFlow<Map<String, DownloadInfo>> = dao.observeAll().map { list ->
        list.associate { e ->
            e.trackId to DownloadInfo(
                trackId = e.trackId,
                state = runCatching { DownloadState.valueOf(e.state) }.getOrDefault(DownloadState.FAILED),
                progress = e.progress,
                filePath = e.filePath,
                quality = runCatching { AudioQuality.valueOf(e.quality) }.getOrDefault(AudioQuality.HIGH),
            )
        }
    }.stateIn(scope, SharingStarted.Eagerly, emptyMap())

    val downloadedTracks: Flow<List<Track>> = dao.observeDownloadedTracks().map { it.map(TrackEntity::toTrack) }

    /** Every download with its song and status (downloading, waiting, failed, done), newest first. */
    val items: Flow<List<Pair<Track, DownloadInfo>>> = combine(dao.observeAllDownloadTracks(), downloads) { tracks, map ->
        tracks.mapNotNull { e -> map[e.id]?.let { e.toTrack() to it } }
    }

    init {
        // Builds before Dec 11 started every download at once, so a playlist left hundreds marked "downloading".
        // Only a few run at a time now; the rest show as waiting until their turn (their workers set it back).
        // Dec 12: one queue job downloads everything now. Older builds' per-song jobs are cancelled, and songs still
        // waiting start the queue.
        scope.launch(Dispatchers.IO) {
            WorkManager.getInstance(context).cancelAllWorkByTag(TAG)
            val waiting = dao.queued().size + dao.countRunning()
            if (waiting > 0) {
                android.util.Log.i("Sangeet", "downloads: $waiting waiting, starting the queue")
                kick(context, append = false)
            }
        }
        // Copies put in Music/Sangeet before Nov 5 have no name, singer or cover in the file: copyAllToPhone writes
        // them in, once, a little after the app starts (the settings and the download list have loaded by then).
        scope.launch(Dispatchers.IO) {
            delay(30_000)
            val prefs = context.getSharedPreferences("phone_music", Context.MODE_PRIVATE)
            if (!PhoneMusic.supported() || !settings.current.saveToPhone || prefs.getBoolean(TAGS_DONE, false)) return@launch
            copyAllToPhone()
            prefs.edit().putBoolean(TAGS_DONE, true).apply()
            android.util.Log.i("Sangeet", "phone copies: tags checked")
        }
    }

    /** How many songs are downloading or waiting right now. */
    val activeCount: Flow<Int> = downloads.map { m -> m.values.count { it.state == DownloadState.QUEUED || it.state == DownloadState.DOWNLOADING } }

    /** Download ho chuka ho to local file path. */
    fun localPath(trackId: String): String? {
        val info = downloads.value[trackId] ?: return null
        if (info.state != DownloadState.DONE) return null
        return info.filePath?.takeIf { File(it).exists() }
    }

    /** Starts a download. Returns false when this song (or the same song from another source) is already downloaded. */
    suspend fun download(track: Track, bulk: Boolean = false): Boolean {
        if (track.source == SourceType.LOCAL) return false
        if (track.source == SourceType.URL && track.sourceId.startsWith("radio-")) return false // live radio never ends
        if (downloads.value[track.id]?.state == DownloadState.DONE) return false
        if (sameSongDownloaded(track)) {
            android.util.Log.i("Sangeet", "download skipped, same song already downloaded: ${track.title} (${track.artist})")
            return false
        }
        library.remember(listOf(track))
        val quality = settings.current.downloadQuality
        if (!bulk) DownloadWorker.priority.add(track.id)
        dao.upsert(DownloadEntity(track.id, DownloadState.QUEUED.name, 0, null, quality.name))
        if (kickAfter) kick(context, append = true)
        return true
    }

    /** downloadAll adds every song first and starts the queue once. */
    private var kickAfter = true

    /** The same song already downloaded from another source (e.g. YouTube vs JioSaavn): same clean title and singer or length. */
    private suspend fun sameSongDownloaded(track: Track): Boolean {
        val want = cleanTitle(track.title)
        if (want.isBlank()) return false
        val singers = track.artist.lowercase().split(',', '&').map { it.trim() }.filter { it.length > 2 }
        return downloads.value.values.filter { it.state == DownloadState.DONE && it.trackId != track.id }.any { info ->
            val other = library.find(info.trackId) ?: return@any false
            if (cleanTitle(other.title) != want) return@any false
            android.util.Log.i("Sangeet", "same title as download ${other.id}: '${other.title}' by ${other.artist}")
            val sameSinger = singers.any { other.artist.lowercase().contains(it) }
            val sameLength = track.durationMs > 0 && other.durationMs > 0 && kotlin.math.abs(track.durationMs - other.durationMs) <= 5_000
            sameSinger || sameLength
        }
    }

    private fun cleanTitle(t: String) = t.lowercase()
        .replace(Rx.BRACKETS, " ")
        .substringBefore(" - ")
        .replace(Rx.NON_WORD, " ")
        .trim()

    /** A playlist, album, Retry all, Smart downloads: these wait their turn; a song downloaded by itself doesn't. */
    suspend fun downloadAll(tracks: List<Track>) {
        kickAfter = false
        try {
            tracks.forEach { download(it, bulk = true) }
        } finally {
            kickAfter = true
            kick(context, append = true)
        }
    }

    /** Copies every finished download to Music/Sangeet (when "Save downloads to phone storage" is turned on). */
    suspend fun copyAllToPhone(): Int = withContext(Dispatchers.IO) {
        var n = 0
        for (info in downloads.value.values) {
            if (info.state != DownloadState.DONE) continue
            val file = info.filePath?.let(::File)?.takeIf { it.exists() } ?: continue
            val track = library.find(info.trackId) ?: continue
            if (PhoneMusic.save(context, track, file) != null) n++
        }
        n
    }

    suspend fun remove(trackId: String) {
        WorkManager.getInstance(context).cancelUniqueWork(workName(trackId)) // a per-song job of an older build
        DownloadWorker.priority.remove(trackId)
        val path = dao.get(trackId)?.filePath
        dao.delete(trackId) // first: the queue sees it gone and doesn't take it
        DownloadWorker.jobs[trackId]?.cancel()
        withContext(Dispatchers.IO) {
            path?.let { File(it).delete() }
            File(dir(context), "${safe(trackId)}.jpg").delete()
            File(dir(context), "${safe(trackId)}.part").delete()
        }
    }

    companion object {
        const val TAG = "downloads"
        private const val TAGS_DONE = "tags_v1"
        fun workName(trackId: String) = "download_$trackId"
        private const val QUEUE = "download_queue"

        /**
         * Starts the download queue. append = true when songs were just added: a queue that is finishing right now
         * gets another run after it, so the new songs aren't missed. Otherwise a running queue is left alone.
         */
        fun kick(context: Context, append: Boolean) {
            val wifiOnly = (context.applicationContext as SangeetApplication).container.settings.current.downloadOnWifiOnly
            val request = OneTimeWorkRequestBuilder<DownloadWorker>()
                .setInputData(workDataOf(DownloadWorker.KEY_QUEUE to true))
                .setConstraints(
                    Constraints.Builder()
                        .setRequiredNetworkType(if (wifiOnly) NetworkType.UNMETERED else NetworkType.CONNECTED)
                        .build()
                )
                .addTag(QUEUE)
                // Runs right away even when the phone limits background work (Realme, Oppo, Xiaomi, LAVA...).
                .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                .setBackoffCriteria(BackoffPolicy.LINEAR, WorkRequest.MIN_BACKOFF_MILLIS, TimeUnit.MILLISECONDS)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(
                QUEUE, if (append) ExistingWorkPolicy.APPEND_OR_REPLACE else ExistingWorkPolicy.KEEP, request,
            )
        }
        fun dir(context: Context) = File(context.filesDir, "downloads").apply { mkdirs() }
        fun safe(id: String) = id.replace(Rx.NOT_ID, "_")
    }
}

class DownloadWorker(appContext: Context, params: WorkerParameters) : CoroutineWorker(appContext, params) {

    // Dec 11: every song was its own WorkManager job and all ran at once (369 songs stuck at a few percent).
    // Dec 12 (LAVA tester, owner: "saare download nhi hue, bs waiting aa rha hai"): then every song was still its own
    // job, waiting for a place inside it. Phones that hold back background work (and Android's limits on how many
    // jobs run and for how long) left most of those jobs never started, so songs stayed "Waiting".
    // Now one job runs the whole queue: it reads the waiting songs from the database, downloads BULK_AT_ONCE of a
    // list (plus SINGLE_AT_ONCE songs downloaded on their own, first) and goes on until none are left, as a
    // foreground job with its notification so it isn't stopped when the app is closed.
    override suspend fun doWork(): Result {
        if (!inputData.getBoolean(KEY_QUEUE, false)) {
            // A per-song job from an older build: the queue takes its song.
            DownloadRepository.kick(applicationContext, append = false)
            return Result.success()
        }
        return runQueue()
    }

    private suspend fun runQueue(): Result {
        val container = (applicationContext as SangeetApplication).container
        val dao = container.database.downloadDao()
        runCatching { setForeground(getForegroundInfo()) }
            .onFailure { android.util.Log.w("Sangeet", "download queue: no foreground (${it.message})") }
        dao.requeueRunning() // only this job downloads, so a "downloading" row here was left by a stopped run
        val running = HashMap<String, Job>()
        var idle = 0
        var offlineFor = 0
        coroutineScope {
            while (true) {
                running.entries.removeAll { !it.value.isActive }
                val queued = dao.queued().filter { it !in running }
                var single = running.keys.count { it in priority }
                var bulk = running.size - single
                if (online()) {
                    offlineFor = 0
                    for (id in queued.sortedBy { if (it in priority) 0 else 1 }) {
                        val first = id in priority
                        if (first && single >= SINGLE_AT_ONCE || !first && bulk >= BULK_AT_ONCE) continue
                        if (first) single++ else bulk++
                        val job = launch(start = kotlinx.coroutines.CoroutineStart.LAZY) { one(id) }
                        running[id] = job
                        jobs[id] = job
                        job.start()
                    }
                } else if (running.isEmpty() && ++offlineFor >= 30) {
                    // No internet for 30 s: WorkManager starts the queue again when there is.
                    android.util.Log.i("Sangeet", "download queue: no internet, ${queued.size} waiting")
                    return@coroutineScope
                }
                if (running.isEmpty() && queued.isEmpty()) {
                    if (++idle >= 3) break // nothing for 3 s: done (a song added later starts the queue again)
                } else {
                    idle = 0
                }
                delay(1_000)
            }
        }
        if (dao.queued().isNotEmpty() && !isStopped) return Result.retry()
        android.util.Log.i("Sangeet", "download queue: done")
        return Result.success()
    }

    private fun online(): Boolean {
        val cm = applicationContext.getSystemService(android.net.ConnectivityManager::class.java) ?: return true
        val caps = cm.getNetworkCapabilities(cm.activeNetwork) ?: return false
        return caps.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }

    /** One song: up to 3 tries, 10 s apart. Losing the internet doesn't use up a try: the song waits again. */
    private suspend fun one(trackId: String) {
        val n = active.incrementAndGet()
        try {
            android.util.Log.i("Sangeet", "download start: $trackId ($n at once)")
            var attempt = 0
            while (true) {
                val r = work(trackId, attempt)
                if (r !is Result.Retry || isStopped) break
                if (!online()) return // stays "Waiting"; the queue picks it up when the internet is back
                attempt++
                delay(10_000)
            }
            priority.remove(trackId)
        } finally {
            active.decrementAndGet()
            jobs.remove(trackId)
        }
    }

    private suspend fun work(trackId: String, attempt: Int): Result {
        val container = (applicationContext as SangeetApplication).container
        val dao = container.database.downloadDao()
        val entry = dao.get(trackId) ?: return Result.failure()
        if (entry.state != DownloadState.QUEUED.name) return Result.failure()
        val track = container.library.find(trackId) ?: return fail(dao, trackId)
        val quality = runCatching { AudioQuality.valueOf(entry.quality) }.getOrDefault(AudioQuality.HIGH)
        dao.updateState(trackId, DownloadState.DOWNLOADING.name, 0)
        val url = withContext(Dispatchers.IO) {
            runCatching { container.online.downloadUrl(track, quality) }
                .onFailure { android.util.Log.w("Sangeet", "download: no stream for ${track.title}", it) }
                .getOrNull()
        }
        if (url == null) {
            if (!online() && dao.get(trackId) != null) { dao.updateState(trackId, DownloadState.QUEUED.name, 0); return Result.retry() }
            return fail(dao, trackId)
        }

        return try {
            notifyProgress(trackId, track.title, 0)
            val file = fetch(url, trackId) { p ->
                dao.updateState(trackId, DownloadState.DOWNLOADING.name, p)
                notifyProgress(trackId, track.title, p)
            }
            if (dao.get(trackId) == null) { file.delete(); cancelNotification(trackId); return Result.failure() } // cancelled meanwhile
            notifyDone(trackId, track.title)
            dao.upsert(entry.copy(state = DownloadState.DONE.name, progress = 100, filePath = file.absolutePath))
            android.util.Log.i("Sangeet", "download done: ${track.title} (${file.length() / 1024} KB from ${Uri.parse(url).host})")
            // Offline ke liye cover art aur lyrics bhi save kar lo. The cover goes into the phone's copy too.
            val art = saveArtwork(track)?.let { track.copy(artworkUrl = it) }
            art?.let { container.library.remember(listOf(it)) }
            if (container.settings.current.saveToPhone) {
                PhoneMusic.save(applicationContext, art ?: track, file)?.let { android.util.Log.i("Sangeet", "saved to phone: $it") }
            }
            runCatching { container.lyrics.get(track) }
            Result.success()
        } catch (e: kotlinx.coroutines.CancellationException) {
            cancelNotification(trackId)
            // Cancelled by the listener (the row is gone) or the job was stopped: then it waits again.
            withContext(kotlinx.coroutines.NonCancellable) {
                if (dao.get(trackId) != null) dao.updateState(trackId, DownloadState.QUEUED.name, 0)
            }
            throw e
        } catch (e: Exception) {
            cancelNotification(trackId)
            if (dao.get(trackId) == null) return Result.failure() // cancelled
            if (isStopped || !online()) {
                // Android stopped the job, or the internet went: not a failure, it waits again.
                withContext(kotlinx.coroutines.NonCancellable) { dao.updateState(trackId, DownloadState.QUEUED.name, 0) }
                return Result.retry()
            }
            android.util.Log.w("Sangeet", "download failed (try ${attempt + 1}): ${track.title}: ${e.message}")
            if (attempt < 2) {
                dao.updateState(trackId, DownloadState.QUEUED.name, 0)
                Result.retry()
            } else {
                fail(dao, trackId)
            }
        }
    }

    /** Shown while downloading on older Android versions (where an expedited job needs a notification). */
    override suspend fun getForegroundInfo(): ForegroundInfo {
        val nm = applicationContext.getSystemService(NotificationManager::class.java)
        if (nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(NotificationChannel(CHANNEL, "Downloads", NotificationManager.IMPORTANCE_LOW))
        }
        val n = NotificationCompat.Builder(applicationContext, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle("Downloading songs")
            .setOngoing(true)
            .setSilent(true)
            .build()
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ForegroundInfo(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        else ForegroundInfo(NOTIFICATION_ID, n)
    }

    // ------------------------------------------------------------ progress in the notification shade

    private val nm get() = applicationContext.getSystemService(NotificationManager::class.java)
    private fun notifyId(trackId: String) = NOTIFICATION_ID + 1 + Math.floorMod(trackId.hashCode(), 1000)

    private fun channel() {
        if (nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(NotificationChannel(CHANNEL, "Downloads", NotificationManager.IMPORTANCE_LOW))
        }
    }

    private fun openDownloads() = PendingIntent.getActivity(
        applicationContext, 0,
        Intent(applicationContext, MainActivity::class.java).setAction(MainActivity.ACTION_DOWNLOADS)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun notifyProgress(trackId: String, title: String, pct: Int) = runCatching {
        channel()
        nm.notify(notifyId(trackId), NotificationCompat.Builder(applicationContext, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle(title)
            .setContentText("Downloading… $pct%")
            .setProgress(100, pct, pct == 0)
            .setOngoing(true)
            .setSilent(true)
            .setContentIntent(openDownloads())
            .build())
    }

    private fun notifyDone(trackId: String, title: String) = runCatching {
        channel()
        nm.notify(notifyId(trackId), NotificationCompat.Builder(applicationContext, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setContentTitle(title)
            .setContentText("Downloaded — plays without internet")
            .setAutoCancel(true)
            .setSilent(true)
            .setContentIntent(openDownloads())
            .build())
    }

    private fun cancelNotification(trackId: String) = runCatching { nm.cancel(notifyId(trackId)) }

    private suspend fun fail(dao: DownloadDao, trackId: String): Result {
        cancelNotification(trackId)
        dao.updateState(trackId, DownloadState.FAILED.name, 0)
        return Result.failure()
    }

    /**
     * Downloads in 1 MB pieces (HTTP Range). YouTube throttles one big request to a crawl; pieces stay fast.
     * Servers that ignore Range just send the whole file in the first answer, which works too.
     */
    private suspend fun fetch(url: String, trackId: String, onProgress: suspend (Int) -> Unit): File =
        withContext(Dispatchers.IO) {
            val dir = DownloadRepository.dir(applicationContext)
            var ext = "mp3"
            val tmp = File(dir, "${DownloadRepository.safe(trackId)}.part")
            var done = 0L
            var total = -1L
            var lastPct = -1
            tmp.outputStream().use { output ->
                val buf = ByteArray(64 * 1024)
                var resumable = true
                // One piece from where we are. A piece that breaks off is fetched again from the same byte
                // (a few quick tries), instead of failing the whole download and starting over later.
                suspend fun piece(): Pair<Boolean, Long> {
                    val req = Request.Builder().url(url).header("Range", "bytes=$done-${done + CHUNK - 1}").build()
                    return Http.client.newCall(req).execute().use { res ->
                        if (!res.isSuccessful) throw IOException("HTTP ${res.code}")
                        val body = res.body ?: throw IOException("Empty body")
                        body.contentType()?.subtype?.let { sub ->
                            ext = when {
                                "ogg" in sub -> "ogg"
                                "flac" in sub -> "flac"
                                "mp4" in sub || "m4a" in sub || "aac" in sub -> "m4a"
                                "webm" in sub -> "webm"
                                else -> ext
                            }
                        }
                        val partial = res.code == 206
                        resumable = partial || done == 0L
                        total = if (partial) res.header("Content-Range")?.substringAfter('/')?.toLongOrNull() ?: -1L
                        else body.contentLength()
                        var got = 0L
                        body.byteStream().use { input ->
                            while (true) {
                                if (isStopped) throw IOException("Cancelled")
                                kotlin.coroutines.coroutineContext.ensureActive()
                                val n = input.read(buf)
                                if (n < 0) break
                                output.write(buf, 0, n)
                                got += n
                                done += n
                                if (total > 0) {
                                    val pct = (done * 100 / total).toInt()
                                    if (pct >= lastPct + 2) { lastPct = pct; onProgress(pct) }
                                }
                            }
                        }
                        if (got == 0L) throw IOException("No data")
                        !partial to got // !partial: the whole file came in one go
                    }
                }
                while (total < 0 || done < total) {
                    if (isStopped) throw IOException("Cancelled")
                    kotlin.coroutines.coroutineContext.ensureActive()
                    var tries = 0
                    var result: Pair<Boolean, Long>? = null
                    while (result == null) {
                        result = try {
                            piece()
                        } catch (e: IOException) {
                            if (isStopped || !resumable || ++tries > 3) throw e
                            android.util.Log.w("Sangeet", "download piece broke at ${done / 1024} KB (${e.message}), again ($tries)")
                            delay(1000L * tries)
                            null
                        }
                    }
                    val (whole, got) = result!!
                    if (whole || (total < 0 && got < CHUNK)) break
                }
            }
            val out = File(dir, "${DownloadRepository.safe(trackId)}.$ext")
            if (!tmp.renameTo(out)) throw IOException("Could not save file")
            out
        }

    private suspend fun saveArtwork(track: Track): String? = withContext(Dispatchers.IO) {
        val url = track.artworkUrl?.takeIf { it.startsWith("http") } ?: return@withContext null
        runCatching {
            val file = File(DownloadRepository.dir(applicationContext), "${DownloadRepository.safe(track.id)}.jpg")
            Http.client.newCall(Request.Builder().url(url).build()).execute().use { res ->
                if (!res.isSuccessful) return@runCatching null
                res.body?.byteStream()?.use { input -> file.outputStream().use { input.copyTo(it) } }
            }
            Uri.fromFile(file).toString()
        }.getOrNull()
    }

    companion object {
        const val BULK_AT_ONCE = 3
        const val SINGLE_AT_ONCE = 2
        private val active = java.util.concurrent.atomic.AtomicInteger()
        /** Songs downloaded on their own (not a whole list): they go first and have their own places. */
        val priority: MutableSet<String> = java.util.concurrent.ConcurrentHashMap.newKeySet()
        /** The running download of each song, so cancelling stops it at once. */
        val jobs = java.util.concurrent.ConcurrentHashMap<String, Job>()
        const val KEY_TRACK_ID = "track_id"
        const val KEY_QUEUE = "queue"
        private const val CHUNK = 1L shl 20
        private const val CHANNEL = "downloads"
        private const val NOTIFICATION_ID = 4711
    }
}
