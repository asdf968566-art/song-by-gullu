package com.sangeet.player.playback

import android.content.Context
import android.content.SharedPreferences
import com.sangeet.player.data.model.Track
import java.io.File
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * The queue, the song in it and the place in that song, kept on the phone (report #69: "15-20 minute chalne ke baad
 * app apne aap band ho jata hai … fir app ko dobara open karna padta hai"). When Android ends the app (battery saver,
 * low memory, a cleaner), the next open shows the same song at the same place, paused, and Play goes on from there.
 * The headset's play button and Android's media controls go on from there too (PlaybackService.onPlaybackResumption).
 *
 * It also notes whether music was playing when the app stopped without a pause or a goodbye: then the phone ended it
 * while it played ([stoppedWhilePlayingAt]; the app asks again to keep playing, and the report says so).
 *
 * The list is a file (written when the songs change), the place is SharedPreferences (written often, small).
 */
object QueueStore {
    private const val FILE = "queue.json"
    private const val PREFS = "queue"
    private const val ID = "id"
    private const val POS = "pos"
    private const val PLAYING = "playing"
    private const val AT = "at"
    private const val ENDED = "ended_playing_at"

    /** A singer's page can queue 2500 songs: the ones around the playing song are kept. */
    private const val KEEP_BEFORE = 100
    private const val KEEP = 500

    @Serializable
    private data class Saved(val tracks: List<Track>, val index: Int, val shuffle: Boolean = false, val repeat: Int = 0)

    class Restored(val tracks: List<Track>, val index: Int, val positionMs: Long, val shuffle: Boolean, val repeat: Int)

    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = false }
    @Volatile private var dir: File? = null
    @Volatile private var prefs: SharedPreferences? = null

    /**
     * The last time the app stopped while music played (the place was saved as playing and no pause came), within 3
     * days (0: none). Kept until a newer one, so it is still known if the phone ends the app again before it is
     * opened; AppExits matches it to Android's exit reasons by time.
     */
    @Volatile var stoppedWhilePlayingAt = 0L
        private set

    /** Application.onCreate, before anything plays: reads how the last run ended. */
    fun init(context: Context) {
        dir = context.filesDir
        val p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        prefs = p
        if (p.getBoolean(PLAYING, false)) {
            p.edit().putBoolean(PLAYING, false).putLong(ENDED, p.getLong(AT, 0L)).apply()
        }
        stoppedWhilePlayingAt = p.getLong(ENDED, 0L).takeIf { System.currentTimeMillis() - it < 3 * 86_400_000L } ?: 0L
    }

    private fun file(): File? = dir?.let { File(it, FILE) }

    /** Is there a queue to go on with? (The media button receiver asks this on the main thread: no parsing.) */
    fun hasSaved(): Boolean = (file()?.length() ?: 0L) > 0L

    /** The songs (when they change). Off the main thread, one write at a time. */
    fun saveList(tracks: List<Track>, index: Int, shuffle: Boolean, repeat: Int) {
        val f = file() ?: return
        if (tracks.isEmpty() || index !in tracks.indices) {
            f.delete()
            return
        }
        val from = (index - KEEP_BEFORE).coerceAtLeast(0)
        val part = tracks.subList(from, minOf(tracks.size, from + KEEP))
        runCatching {
            val tmp = File(f.parentFile, "$FILE.tmp")
            tmp.writeText(json.encodeToString(Saved.serializer(), Saved(part, index - from, shuffle, repeat)))
            if (!tmp.renameTo(f)) {
                f.delete()
                tmp.renameTo(f)
            }
        }.onFailure { android.util.Log.w("Sangeet", "queue: couldn't save the list: $it") }
    }

    /** The song, the place and whether it plays (often: every few seconds while playing, and on every change). */
    fun savePlace(id: String?, positionMs: Long, playing: Boolean) {
        prefs?.edit()
            ?.putString(ID, id)
            ?.putLong(POS, positionMs.coerceAtLeast(0L))
            ?.putBoolean(PLAYING, playing)
            ?.putLong(AT, System.currentTimeMillis())
            ?.apply()
    }

    /** The saved queue, at the saved song and place. Off the main thread. */
    fun load(): Restored? {
        val f = file()?.takeIf { it.length() > 0 } ?: return null
        val saved = runCatching { json.decodeFromString(Saved.serializer(), f.readText()) }.getOrElse {
            android.util.Log.w("Sangeet", "queue: the saved list can't be read, starting empty: $it")
            f.delete()
            return null
        }
        if (saved.tracks.isEmpty()) return null
        val p = prefs
        val id = p?.getString(ID, null)
        val index = saved.tracks.indexOfFirst { it.id == id }.takeIf { it >= 0 } ?: saved.index.coerceIn(saved.tracks.indices)
        val current = saved.tracks[index]
        // A live radio station has no place to go back to.
        val pos = if (current.id == id && !current.sourceId.startsWith("radio-")) p?.getLong(POS, 0L) ?: 0L else 0L
        return Restored(saved.tracks, index, pos, saved.shuffle, saved.repeat)
    }
}
