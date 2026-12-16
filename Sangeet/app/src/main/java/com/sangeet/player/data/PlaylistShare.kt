package com.sangeet.player.data

import android.content.Context
import android.util.Log
import com.sangeet.player.data.model.SourceType
import com.sangeet.player.data.model.Track
import com.sangeet.player.data.remote.Http
import java.io.IOException
import java.security.MessageDigest
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * A playlist as a link (owner, Dec 16: "playlist share karun toh uska link ban jaye"). The songs are packed like a
 * #sync link ({v, n: name, t: songs}) and kept on restful-api.dev (the free keyless store CloudSync uses), so the link
 * stays short: <site>#pl=<id>. When the store can't be reached, the whole playlist goes into the link itself
 * (<site>#list=<packed>), which always works but is long. The website opens both (iPhone), and so does the app.
 * Phone files and radio can't travel.
 */
object PlaylistShare {
    private const val API = "https://api.restful-api.dev/objects"
    private const val MAX = 1000
    private const val PREFS = "playlist_links"

    class Shared(val name: String, val tracks: List<Track>)

    /**
     * A Sangeet playlist link: the website's #pl= / #list=, or sangeet://playlist?pl=… (a YouTube "?list=" link is
     * not one).
     */
    fun isLink(text: String) = "#pl=" in text || "#list=" in text || "sangeet://playlist?" in text

    /** The "pl=…" / "list=…" part of a link (for a route), or null. */
    fun code(text: String): String? {
        val at = listOf("#pl=", "#list=", "?pl=", "?list=").map { text.indexOf(it) }.filter { it >= 0 }.minOrNull() ?: return null
        return text.substring(at + 1).takeWhile { !it.isWhitespace() && it != '&' }
    }

    /** Only JioSaavn and YouTube songs can travel (the same ones LibrarySync.encode takes). */
    fun canShare(tracks: List<Track>) = tracks.any { it.source == SourceType.JIOSAAVN || it.source == SourceType.YOUTUBE }

    /** The text that goes with the link. */
    fun message(name: String, count: Int, link: String) =
        "🎶 $name · ${if (count == 1) "1 song" else "$count songs"} on Sangeet\n$link"

    /** Returns (link, songs in it). The same playlist shared again gets the same link. */
    suspend fun link(context: Context, name: String, tracks: List<Track>): Pair<String, Int> {
        val songs = tracks.mapNotNull(LibrarySync::encode).distinct().take(MAX)
        if (songs.isEmpty()) throw IOException("Songs from this phone can't be shared")
        val packed = withContext(Dispatchers.Default) {
            LibrarySync.pack(buildJsonObject { put("v", 1); put("n", name.take(80)); put("t", JsonArray(songs)) }.toString())
        }
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val key = hash(packed)
        prefs.getString(key, null)?.let {
            Log.i("Sangeet", "playlist share: '$name', ${songs.size} songs, short link $it (made before)")
            return it to songs.size
        }
        val id = runCatching { withTimeout(12_000) { store(packed) } }
            .onFailure { Log.w("Sangeet", "playlist share: store not reachable (${it.message}), long link instead") }
            .getOrNull()
        val link = if (id != null) LibrarySync.site + "#pl=" + id else LibrarySync.site + "#list=" + packed
        if (id != null) prefs.edit().putString(key, link).apply()
        Log.i("Sangeet", "playlist share: '$name', ${songs.size} songs, ${if (id != null) "short link $link" else "long link (${link.length} chars)"}")
        return link to songs.size
    }

    /** Reads a playlist link. Throws when the link is broken or the playlist is no longer there. */
    suspend fun read(text: String): Shared {
        val id = part(text, "pl")
        val packed = if (id != null) fetch(id) else part(text, "list") ?: throw IOException("Not a playlist link")
        val root = withContext(Dispatchers.Default) { Http.json.parseToJsonElement(LibrarySync.unpack(packed)).jsonObject }
        val name = ((root["n"] as? JsonPrimitive)?.contentOrNull ?: "Shared playlist").take(80).ifBlank { "Shared playlist" }
        val tracks = (root["t"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonObject)?.let(LibrarySync::decode) }
            .distinctBy { it.id }
        if (tracks.isEmpty()) throw IOException("This playlist has no songs")
        Log.i("Sangeet", "playlist link: '$name', ${tracks.size} songs")
        return Shared(name, tracks)
    }

    /** "pl" in "…#pl=abc", "…?pl=abc" or "…&pl=abc". */
    private fun part(text: String, key: String): String? {
        val at = listOf("#$key=", "?$key=", "&$key=").map { text.indexOf(it) }.filter { it >= 0 }.minOrNull() ?: return null
        return text.substring(at + key.length + 2).takeWhile { it.isLetterOrDigit() || it == '-' || it == '_' }.ifEmpty { null }
    }

    private suspend fun store(packed: String): String = withContext(Dispatchers.IO) {
        val body = buildJsonObject {
            put("name", "sangeet-playlist")
            put("data", buildJsonObject { put("v", 1); put("z", packed) })
        }.toString().toRequestBody("application/json".toMediaType())
        Http.client.newCall(Request.Builder().url(API).post(body).build()).execute().use { res ->
            if (!res.isSuccessful) throw IOException("store HTTP ${res.code}")
            val o = Http.json.parseToJsonElement(res.body?.string().orEmpty()).jsonObject
            (o["id"] as? JsonPrimitive)?.contentOrNull ?: throw IOException("store gave no id")
        }
    }

    private suspend fun fetch(id: String): String = withContext(Dispatchers.IO) {
        Http.client.newCall(Request.Builder().url("$API/$id").build()).execute().use { res ->
            if (res.code == 404) throw IOException("This playlist link has expired. Ask for a new one.")
            if (!res.isSuccessful) throw IOException("Couldn't open the playlist (HTTP ${res.code})")
            val o = Http.json.parseToJsonElement(res.body?.string().orEmpty()).jsonObject
            ((o["data"] as? JsonObject)?.get("z") as? JsonPrimitive)?.contentOrNull
                ?: throw IOException("This playlist link is damaged")
        }
    }

    private fun hash(s: String) = MessageDigest.getInstance("SHA-256").digest(s.toByteArray())
        .take(12).joinToString("") { "%02x".format(it) }
}
