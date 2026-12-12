package com.sangeet.player.data.remote

import android.util.Base64
import com.sangeet.player.data.model.AudioQuality
import com.sangeet.player.data.model.OnlinePlaylist
import com.sangeet.player.data.model.SourceType
import com.sangeet.player.data.model.Track
import com.sangeet.player.data.settings.AppSettings
import javax.crypto.Cipher
import javax.crypto.spec.SecretKeySpec
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import okhttp3.HttpUrl.Companion.toHttpUrl

/**
 * JioSaavn: Hindi, Punjabi, Bollywood aur baaki Indian gaane, 320 kbps tak.
 * (jiosaavnpy jaisa hi — JioSaavn ki web API, koi key nahi.) Sirf personal use ke liye.
 */
class JioSaavnSource : OnlineSource {
    override val type = SourceType.JIOSAAVN
    override val exactQuality = true

    override fun isEnabled(s: AppSettings) = s.jiosaavnEnabled

    override suspend fun trending(s: AppSettings, genre: String?): List<Track> {
        val langs = genre?.let { listOf(it.lowercase()) } ?: s.languages.take(3)
        val lists = langs.map { runCatching { byLanguage(it, s) }.getOrDefault(emptyList()) }
        return interleave(lists)
    }

    override suspend fun byLanguage(language: String, s: AppSettings): List<Track> {
        val lang = language.lowercase()
        val trending = runCatching { songsFrom(call("content.getTrending", "entity_type" to "song", "entity_language" to lang)) }
            .getOrDefault(emptyList())
        if (trending.size >= 10) return trending.map { if (it.language.isBlank()) it.copy(language = lang) else it }
        // Trending khaali mila to search se naye gaane
        return (trending + search("$lang new songs", s)).distinctBy { it.id }
    }

    override suspend fun search(query: String, s: AppSettings): List<Track> = searchPage(query, 1)

    /** Search ke aage ke pages (variety ke liye). */
    suspend fun searchPage(query: String, page: Int): List<Track> =
        songsFrom(call("search.getResults", "q" to query, "n" to "50", "p" to page.toString()))

    /** JioSaavn ki apni recommendations: is gaane ko sunne wale ye bhi sunte hain (users ke data se). */
    suspend fun similar(songId: String): List<Track> {
        // Since Dec 2026 the web context answers [] here; the android context answers {"<pid>": [songs]}.
        val root = call("reco.getreco", "pid" to songId, ctx = "android")
        val list = (root as? JsonObject)?.get(songId) as? JsonArray ?: (root as? JsonArray)
        val songs = songsFrom(list).ifEmpty { songsFrom(call("reco.getreco", "pid" to songId)) }
        android.util.Log.i("Sangeet", "reco: ${songs.size} similar songs for $songId")
        return songs
    }

    // ------------------------------------------------------------ online library (charts + playlists)

    /** Top charts: "Trending Today", "Bollywood Top 50", "Punjabi Top 50"... */
    suspend fun charts(s: AppSettings): List<OnlinePlaylist> =
        playlistsFrom(call("content.getCharts", langs = s.languages))

    /** Hazaron featured playlists, page-by-page (har page ~50). */
    suspend fun featuredPlaylists(s: AppSettings, page: Int): List<OnlinePlaylist> =
        playlistsFrom(call("content.getFeaturedPlaylists", "fetch_from_serialized_files" to "true", "p" to page.toString(), "n" to "50", langs = s.languages))

    /** Newest songs of a singer (their JioSaavn page, latest first), from [sinceYear] on. */
    suspend fun newSongsBy(artist: String, sinceYear: Int, limit: Int = 10): List<Track> {
        val found = (call("search.getArtistResults", "q" to artist, "n" to "3", "p" to "1") as? JsonObject)
            ?.get("results") as? JsonArray ?: return emptyList()
        val people = found.mapNotNull { it as? JsonObject }
        val id = (people.firstOrNull { (it.str("name") ?: it.str("title")).equals(artist, ignoreCase = true) } ?: people.firstOrNull())
            ?.str("id") ?: return emptyList()
        val page = call(
            "artist.getArtistPageDetails",
            "artistId" to id, "n_song" to "30", "n_album" to "0", "page" to "0", "category" to "latest", "sort_order" to "desc",
        ) as? JsonObject ?: return emptyList()
        val songs = (page["topSongs"] as? JsonArray) ?: ((page["topSongs"] as? JsonObject)?.get("songs") as? JsonArray) ?: return emptyList()
        return songs.mapNotNull { it as? JsonObject }
            .filter { (it.str("year")?.toIntOrNull() ?: 0) >= sinceYear }
            .mapNotNull(::toTrack)
            .take(limit)
    }

    /** The song's lyrics on JioSaavn (plain text, many Hindi / Punjabi songs have them), or null. */
    suspend fun lyrics(songId: String): String? {
        val o = call("lyrics.getLyrics", "lyrics_id" to songId) as? JsonObject ?: return null
        val text = o.str("lyrics") ?: return null
        return unescape(text.replace(Regex("(?i)<br\\s*/?>"), "\n").replace(Regex("<[^>]+>"), ""))
            .lines().joinToString("\n") { it.trim() }.trim().takeIf { it.length > 20 }
    }

    /**
     * Lyrics of the same song somewhere on JioSaavn: a search's results that have lyrics (`has_lyrics`; often only
     * one copy of a song has them), the first one [same] accepts.
     */
    suspend fun lyricsFor(query: String, same: (title: String, artists: String, durationMs: Long) -> Boolean): String? {
        val root = call("search.getResults", "q" to query, "n" to "20", "p" to "1") as? JsonObject ?: return null
        val items = (root["results"] as? JsonArray)?.mapNotNull { it as? JsonObject } ?: return null
        for (o in items) {
            if ((o["more_info"] as? JsonObject)?.str("has_lyrics") != "true") continue
            val t = toTrack(o) ?: continue
            if (!same(t.title, t.artist, t.durationMs)) continue
            lyrics(t.sourceId)?.let { return it }
        }
        return null
    }

    /**
     * All of a singer's songs JioSaavn gives, as they come (report #89: "sab singers ke saare songs"). Their page (~32
     * popular, ~49 latest; CI probe, Oct 17), its "more songs" pages (only ~9 a page of e.g. Arijit Singh's 4683) and a
     * search (a result counts only when the singer is named) come first, all at once, popular first. Then the next
     * pages of each, a few at a time (the catalog crawler pages their page the same way), as long as a kind of page
     * still brings songs not seen yet, up to [max]. Each emit is everything found so far.
     */
    fun artistSongs(artist: String, max: Int = 2500): Flow<List<Track>> = flow {
        val id = artistId(artist) ?: return@flow
        fun songsOf(root: JsonElement?): List<Track> {
            val o = root as? JsonObject ?: return emptyList()
            val songs = (o["topSongs"] as? JsonArray) ?: ((o["topSongs"] as? JsonObject)?.get("songs") as? JsonArray)
                ?: (o["songs"] as? JsonArray) ?: return emptyList()
            return songs.mapNotNull { (it as? JsonObject)?.let(::toTrack) }
        }
        suspend fun details(p: Int, category: String = "", order: String = "") = songsOf(call(
            "artist.getArtistPageDetails",
            "artistId" to id, "n_song" to "50", "n_album" to "0", "page" to p.toString(), "category" to category, "sort_order" to order,
        ))
        suspend fun more(p: Int) = songsOf(call(
            "artist.getArtistMoreSong", "artistId" to id, "n_song" to "50", "page" to p.toString(), "category" to "", "sort_order" to "",
        ))
        suspend fun search(p: Int) = searchPage(artist, p).filter { it.artist.contains(artist, ignoreCase = true) }

        val found = LinkedHashMap<String, Track>()
        // Asks all at once; how many new songs each answer brought, in order.
        suspend fun round(calls: List<suspend () -> List<Track>>): List<Int> = coroutineScope {
            calls.map { async { runCatching { it() }.getOrDefault(emptyList()) } }.awaitAll()
                .map { got -> got.count { found.putIfAbsent(it.id, it) == null } }
        }
        round(buildList<suspend () -> List<Track>> {
            add { details(0) }
            add { details(0, "latest", "desc") }
            for (p in 1..12) add { more(p) }
            for (p in 1..4) add { search(p) }
        })
        emit(found.values.toList())

        fun ask(get: suspend () -> List<Track>) = get
        class Pager(var next: Int, val each: Int, val get: suspend (Int) -> List<Track>) { var live = true }
        val pagers = listOf(Pager(1, 6) { details(it) }, Pager(13, 4) { more(it) }, Pager(5, 2) { search(it) })
        var rounds = 0
        while (found.size < max && rounds++ < 30) {
            val live = pagers.filter { it.live }
            if (live.isEmpty()) break
            val calls = live.flatMap { pg -> (pg.next until pg.next + pg.each).map { p -> pg to p } }
            val counts = round(calls.map { (pg, p) -> ask { pg.get(p) } })
            live.forEach { it.next += it.each; it.live = false }
            calls.forEachIndexed { i, (pg, _) -> if (counts[i] > 0) pg.live = true }
            if (counts.sum() == 0) break
            emit(found.values.toList())
        }
    }

    /** Singers for a search (name and photo), for picking favourite singers. */
    suspend fun searchArtists(query: String, n: Int = 20): List<Pair<String, String?>> {
        val found = (call("search.getArtistResults", "q" to query, "n" to n.toString(), "p" to "1") as? JsonObject)
            ?.get("results") as? JsonArray ?: return emptyList()
        return found.mapNotNull { it as? JsonObject }.mapNotNull { o ->
            val name = unescape(o.str("name") ?: o.str("title") ?: return@mapNotNull null)
            name to o.str("image")?.replace("150x150", "500x500")?.replace("50x50", "500x500")
        }.distinctBy { it.first.lowercase() }
    }

    private suspend fun artistId(artist: String): String? {
        val found = (call("search.getArtistResults", "q" to artist, "n" to "5", "p" to "1") as? JsonObject)
            ?.get("results") as? JsonArray ?: return null
        val people = found.mapNotNull { it as? JsonObject }
        return (people.firstOrNull { unescape(it.str("name") ?: it.str("title") ?: "").equals(artist, ignoreCase = true) } ?: people.firstOrNull())
            ?.str("id")
    }

    /** Albums and movies for a search ("aashiqui 2" -> the film's album, all its songs). */
    suspend fun searchAlbums(query: String): List<OnlinePlaylist> {
        val root = call("search.getAlbumResults", "q" to query, "n" to "10", "p" to "1")
        val items = ((root as? JsonObject)?.get("results") as? JsonArray) ?: (root as? JsonArray) ?: return emptyList()
        return items.mapNotNull { el ->
            val o = el as? JsonObject ?: return@mapNotNull null
            if (o.str("type").let { it != null && it != "album" }) return@mapNotNull null
            val id = o.str("id") ?: o.str("albumid") ?: return@mapNotNull null
            val info = o["more_info"] as? JsonObject
            val year = o.str("year") ?: info?.str("year")
            OnlinePlaylist(
                id = id,
                title = unescape(o.str("title") ?: o.str("album") ?: return@mapNotNull null),
                subtitle = unescape(listOfNotNull((info?.str("music") ?: o.str("subtitle"))?.takeIf { it.isNotBlank() }, year).joinToString(" · ")),
                artworkUrl = o.str("image")?.replace("150x150", "500x500"),
                songCount = (info?.str("song_count") ?: o.str("song_count"))?.toIntOrNull() ?: 0,
                year = year?.toIntOrNull() ?: 0,
            )
        }.distinctBy { it.id }
    }

    /** All songs of an album / movie, in its order. */
    suspend fun albumTracks(id: String): List<Track> = songsFrom(call("content.getAlbumDetails", "albumid" to id))

    /** Playlists for a search, like "hindi feel good" -> "Feel Good Hindi", "Happy Bollywood Hits". */
    suspend fun searchPlaylists(query: String, page: Int = 1): List<OnlinePlaylist> =
        playlistsFrom(call("search.getPlaylistResults", "q" to query, "n" to "20", "p" to page.toString()))

    suspend fun playlistTracks(id: String): List<Track> =
        songsFrom(call("playlist.getDetails", "listid" to id, "n" to "300", "p" to "1"))

    /** A shared JioSaavn playlist / album / song link -> (name, songs). */
    suspend fun fromLink(link: String): Pair<String, List<Track>>? {
        val url = runCatching { link.trim().toHttpUrl() }.getOrNull() ?: return null
        if (!url.host.endsWith("jiosaavn.com") && !url.host.endsWith("saavn.com")) return null
        val segs = url.pathSegments.filter { it.isNotBlank() }
        val token = segs.lastOrNull() ?: return null
        val type = when {
            "album" in segs -> "album"
            "song" in segs -> "song"
            else -> "playlist"
        }
        val root = call("webapi.get", "token" to token, "type" to type, "n" to "500", "p" to "1") as? JsonObject ?: return null
        val tracks = if (type == "song") songsFrom(root["songs"]) else songsFrom(root)
        val name = unescape((root["title"] as? JsonPrimitive)?.contentOrNull ?: tracks.firstOrNull()?.title ?: "JioSaavn playlist")
        return name to tracks
    }

    private fun playlistsFrom(root: JsonElement?): List<OnlinePlaylist> {
        val items: List<JsonElement> = when (root) {
            is JsonArray -> root
            is JsonObject -> (root["data"] as? JsonArray) ?: (root["results"] as? JsonArray) ?: emptyList()
            else -> emptyList()
        }
        return items.mapNotNull { el ->
            val o = el as? JsonObject ?: return@mapNotNull null
            if (o.str("type").let { it != null && it != "playlist" }) return@mapNotNull null
            val id = o.str("id") ?: o.str("listid") ?: return@mapNotNull null
            val info = o["more_info"] as? JsonObject
            OnlinePlaylist(
                id = id,
                title = unescape(o.str("title") ?: o.str("listname") ?: return@mapNotNull null),
                subtitle = unescape(o.str("subtitle") ?: ""),
                artworkUrl = o.str("image")?.replace("150x150", "500x500"),
                songCount = (info?.str("song_count") ?: o.str("count"))?.toIntOrNull() ?: 0,
            )
        }.distinctBy { it.id }
    }

    /** 96 kbps wale link se chahiye wali quality ka link banao. */
    override fun streamUrl(track: Track, quality: AudioQuality, s: AppSettings): String {
        val raw = track.streamUrl ?: throw IllegalStateException("JioSaavn link missing")
        val has320 = raw.endsWith(HAS_320)
        val base = raw.removeSuffix(HAS_320)
        val kbps = when (quality) {
            AudioQuality.LOW -> "96"
            AudioQuality.MEDIUM -> "160"
            AudioQuality.HIGH -> if (has320) "320" else "160"
        }
        return base.replace(BITRATE, "_$kbps.$2")
    }

    // ------------------------------------------------------------ http + parsing

    private suspend fun call(method: String, vararg params: Pair<String, String>, langs: List<String> = emptyList(), ctx: String = "web6dot0"): JsonElement? {
        val url = "https://www.jiosaavn.com/api.php".toHttpUrl().newBuilder()
            .addQueryParameter("__call", method)
            .addQueryParameter("_format", "json")
            .addQueryParameter("_marker", "0")
            .addQueryParameter("api_version", "4")
            .addQueryParameter("ctx", ctx)
            .apply { params.forEach { (k, v) -> addQueryParameter(k, v) } }
            .build()
        // JioSaavn bhasha cookie se samajhta hai (L=hindi,punjabi)
        val headers = if (langs.isEmpty()) emptyMap() else mapOf("Cookie" to "L=${langs.joinToString("%2C")}")
        val body = Http.getText(url.toString(), headers) ?: return null
        return Http.json.parseToJsonElement(body)
    }

    private fun songsFrom(root: JsonElement?): List<Track> {
        val items: List<JsonElement> = when (root) {
            is JsonArray -> root
            is JsonObject -> (root["results"] as? JsonArray) ?: (root["list"] as? JsonArray)
                ?: (root["songs"] as? JsonArray) ?: (root["data"] as? JsonArray) ?: emptyList()
            else -> emptyList()
        }
        return items.mapNotNull { (it as? JsonObject)?.let(::toTrack) }.distinctBy { it.id }
    }

    private fun toTrack(o: JsonObject): Track? {
        if (o.str("type").let { it != null && it != "song" }) return null
        val id = o.str("id") ?: return null
        val info = o["more_info"] as? JsonObject ?: JsonObject(emptyMap())
        val encrypted = info.str("encrypted_media_url") ?: o.str("encrypted_media_url") ?: return null
        val media = decrypt(encrypted) ?: return null
        val has320 = (info.str("320kbps") ?: o.str("320kbps")) == "true"
        val artists = ((info["artistMap"] as? JsonObject)?.get("primary_artists") as? JsonArray)
            ?.mapNotNull { (it as? JsonObject)?.str("name") }
            ?.joinToString(", ")
            ?.takeIf { it.isNotBlank() }
            ?: info.str("music") ?: o.str("subtitle")?.substringBefore(" - ") ?: "Unknown"
        return Track(
            id = Track.makeId(SourceType.JIOSAAVN, id),
            source = SourceType.JIOSAAVN,
            sourceId = id,
            title = unescape(o.str("title") ?: o.str("song") ?: return null),
            artist = unescape(artists),
            album = unescape(info.str("album") ?: o.str("album") ?: ""),
            durationMs = ((info.str("duration") ?: o.str("duration"))?.toLongOrNull() ?: 0L) * 1000,
            artworkUrl = o.str("image")?.replace("150x150", "500x500")?.replace("50x50", "500x500"),
            streamUrl = media + if (has320) HAS_320 else "",
            language = (o.str("language") ?: info.str("language") ?: "").lowercase(),
            year = (o.str("year") ?: info.str("year"))?.toIntOrNull() ?: 0,
            plays = (o.str("play_count") ?: info.str("play_count"))?.toLongOrNull() ?: 0L,
        )
    }

    private fun JsonObject.str(key: String): String? =
        (this[key] as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotBlank() }

    private fun interleave(lists: List<List<Track>>): List<Track> {
        val out = ArrayList<Track>()
        val max = lists.maxOfOrNull { it.size } ?: 0
        for (i in 0 until max) lists.forEach { l -> l.getOrNull(i)?.let(out::add) }
        return out.distinctBy { it.id }
    }

    companion object {
        /** streamUrl ke aakhir mein ye marker = 320 kbps bhi milta hai. */
        private const val HAS_320 = "#320"
        private val BITRATE = Regex("_(96|160|320)\\.(mp4|m4a|mp3)")

        /** JioSaavn media url DES-ECB (key "38346591") se encrypted hota hai. */
        fun decrypt(encrypted: String): String? = runCatching {
            val cipher = Cipher.getInstance("DES/ECB/PKCS5Padding")
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec("38346591".toByteArray(), "DES"))
            val bytes = cipher.doFinal(Base64.decode(encrypted.trim(), Base64.DEFAULT))
            String(bytes).trim().replace("http://", "https://")
        }.getOrNull()

        fun unescape(s: String): String = s
            .replace("&quot;", "\"").replace("&#039;", "'").replace("&apos;", "'")
            .replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">")
    }
}
