package com.sangeet.player.data

import android.content.Context
import android.util.Log
import com.sangeet.player.data.model.Track
import com.sangeet.player.data.remote.YouTubeSource
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext

/**
 * A playlist out to other apps (owner, Dec 16: "jaise youtube se import kr skta hu waise hi mere app se bhi export"):
 * - YouTube: each song's YouTube id, then youtube.com/watch_videos?video_ids=… (YouTube makes a playlist of up to 50
 *   videos from it, which can be saved there; longer lists get several links).
 * - Spotify, Apple Music…: the songs as "Singer - Title" lines, which TuneMyMusic / Soundiiz take as free text (and
 *   Sangeet's own Import too), or as a CSV file in Exportify's columns.
 */
object PlaylistExport {
    private const val YT_MAX = 300
    private const val PER_LINK = 50
    const val CONVERTER = "https://www.tunemymusic.com/"
    private val UNSAFE = Regex("[^\\p{L}\\p{N} _-]")

    class YouTube(val links: List<String>, val found: Int, val total: Int)

    /** One "Singer - Title" line a song. */
    fun songList(tracks: List<Track>): String = tracks.joinToString("\n") { t ->
        val singer = t.artist.substringBefore(",").trim()
        if (singer.isBlank() || singer.equals("unknown", true)) t.title else "$singer - ${t.title}"
    }

    private fun cell(s: String) = "\"" + s.replace("\"", "\"\"") + "\""

    /** Exportify's columns, which most playlist converters read. */
    fun csv(tracks: List<Track>): String = buildString {
        append("Track Name,Artist Name(s),Album Name,Duration (ms)\n")
        tracks.forEach { t -> append(listOf(cell(t.title), cell(t.artist), cell(t.album), t.durationMs.toString()).joinToString(",")).append('\n') }
    }

    /** The CSV in the shareable cache folder (FileProvider path "share/"). */
    suspend fun csvFile(context: Context, name: String, tracks: List<Track>): File = withContext(Dispatchers.IO) {
        val dir = File(context.cacheDir, "share").apply { mkdirs() }
        val safe = name.replace(UNSAFE, "").replace(Rx.SPACES, " ").trim().take(60).ifBlank { "Sangeet playlist" }
        File(dir, "$safe.csv").apply { writeText(csv(tracks)) }
            .also { Log.i("Sangeet", "export: csv '$name', ${tracks.size} songs") }
    }

    /** YouTube playlist links for the songs, 4 searches at a time. [progress] gets (done, total). */
    suspend fun youTube(yt: YouTubeSource, tracks: List<Track>, progress: (Int, Int) -> Unit): YouTube = coroutineScope {
        val list = tracks.take(YT_MAX)
        var done = 0
        val ids = ArrayList<String?>()
        for (batch in list.chunked(4)) {
            ids += batch.map { t -> async { runCatching { yt.idFor(t) }.getOrNull() } }.awaitAll()
            done += batch.size
            progress(done, list.size)
        }
        val found = ids.filterNotNull().distinct()
        val links = found.chunked(PER_LINK).map { "https://www.youtube.com/watch_videos?video_ids=" + it.joinToString(",") }
        Log.i("Sangeet", "export: YouTube ${found.size} of ${list.size} songs found, ${links.size} links ${links.firstOrNull()?.take(120) ?: ""}")
        YouTube(links, found.size, list.size)
    }
}
