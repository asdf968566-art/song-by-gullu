package com.sangeet.player.data.db

import androidx.room.Dao
import androidx.room.Embedded
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Transaction
import androidx.room.Upsert
import kotlinx.coroutines.flow.Flow

data class PlaylistRow(
    val id: Long,
    val name: String,
    val trackCount: Int,
    val coverUrl: String?,
)

/** History ka gaana + kitni baar aur kab suna. */
data class PlayedTrackRow(
    @Embedded val track: TrackEntity,
    val playCount: Int,
    val playedAt: Long,
)

@Dao
interface TrackDao {
    @Upsert
    suspend fun upsert(tracks: List<TrackEntity>)

    @Query("SELECT * FROM tracks WHERE id = :id")
    suspend fun get(id: String): TrackEntity?

    @Query("SELECT * FROM tracks WHERE id = :id")
    fun getBlocking(id: String): TrackEntity?
}

@Dao
abstract class PlaylistDao {
    @Query(
        """
        SELECT p.id AS id, p.name AS name,
            (SELECT COUNT(*) FROM playlist_tracks c WHERE c.playlistId = p.id) AS trackCount,
            (SELECT t.artworkUrl FROM playlist_tracks x JOIN tracks t ON t.id = x.trackId
                WHERE x.playlistId = p.id AND t.artworkUrl IS NOT NULL ORDER BY x.position LIMIT 1) AS coverUrl
        FROM playlists p ORDER BY p.createdAt DESC
        """
    )
    abstract fun observePlaylists(): Flow<List<PlaylistRow>>

    @Query("SELECT * FROM playlists WHERE id = :id")
    abstract fun observePlaylist(id: Long): Flow<PlaylistEntity?>

    @Query(
        """
        SELECT t.* FROM tracks t JOIN playlist_tracks pt ON pt.trackId = t.id
        WHERE pt.playlistId = :id ORDER BY pt.position
        """
    )
    abstract fun observeTracks(id: Long): Flow<List<TrackEntity>>

    @Query(
        """
        SELECT t.* FROM tracks t JOIN playlist_tracks pt ON pt.trackId = t.id
        WHERE pt.playlistId = :id ORDER BY pt.position
        """
    )
    abstract suspend fun getTracks(id: Long): List<TrackEntity>

    @Insert
    abstract suspend fun insert(p: PlaylistEntity): Long

    @Query("UPDATE playlists SET name = :name WHERE id = :id")
    abstract suspend fun rename(id: Long, name: String)

    @Query("DELETE FROM playlists WHERE id = :id")
    abstract suspend fun deletePlaylistRow(id: Long)

    @Query("DELETE FROM playlist_tracks WHERE playlistId = :id")
    abstract suspend fun clearTracks(id: Long)

    @Query("SELECT COALESCE(MAX(position), -1) FROM playlist_tracks WHERE playlistId = :id")
    abstract suspend fun maxPosition(id: Long): Int

    @Insert(onConflict = OnConflictStrategy.IGNORE)
    abstract suspend fun insertRefs(refs: List<PlaylistTrackEntity>)

    @Query("SELECT COUNT(*) FROM playlists WHERE id = :id")
    abstract suspend fun count(id: Long): Int

    @Query("DELETE FROM playlist_tracks WHERE playlistId = :playlistId AND trackId = :trackId")
    abstract suspend fun removeTrack(playlistId: Long, trackId: String)

    @Transaction
    open suspend fun delete(id: Long) {
        clearTracks(id)
        deletePlaylistRow(id)
    }

    @Transaction
    open suspend fun replaceTracks(id: Long, trackIds: List<String>) {
        clearTracks(id)
        addTracks(id, trackIds)
    }

    @Transaction
    open suspend fun addTracks(playlistId: Long, trackIds: List<String>) {
        var pos = maxPosition(playlistId) + 1
        insertRefs(trackIds.distinct().map { PlaylistTrackEntity(playlistId, it, pos++) })
    }
}

@Dao
interface FavoriteDao {
    @Query("SELECT t.* FROM tracks t JOIN favorites f ON f.trackId = t.id ORDER BY f.addedAt DESC")
    fun observeTracks(): Flow<List<TrackEntity>>

    @Query("SELECT t.* FROM tracks t JOIN favorites f ON f.trackId = t.id ORDER BY f.addedAt DESC")
    suspend fun tracksOnce(): List<TrackEntity>

    @Query("SELECT trackId FROM favorites")
    fun observeIds(): Flow<List<String>>

    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun insert(f: FavoriteEntity)

    @Query("DELETE FROM favorites WHERE trackId = :trackId")
    suspend fun delete(trackId: String)
}

@Dao
abstract class HistoryDao {
    @Query(
        """
        SELECT t.* FROM tracks t JOIN history h ON h.trackId = t.id
        ORDER BY h.playedAt DESC LIMIT :limit
        """
    )
    abstract fun observeRecent(limit: Int): Flow<List<TrackEntity>>

    @Query(
        """
        SELECT t.* FROM tracks t JOIN history h ON h.trackId = t.id
        ORDER BY h.playCount DESC, h.playedAt DESC LIMIT :limit
        """
    )
    abstract fun observeMostPlayed(limit: Int): Flow<List<TrackEntity>>

    @Query(
        """
        SELECT t.*, h.playCount AS playCount, h.playedAt AS playedAt
        FROM tracks t JOIN history h ON h.trackId = t.id
        ORDER BY h.playedAt DESC LIMIT :limit
        """
    )
    abstract suspend fun played(limit: Int): List<PlayedTrackRow>

    @Query("SELECT playCount FROM history WHERE trackId = :id")
    abstract suspend fun playCount(id: String): Int?

    @Upsert
    abstract suspend fun upsert(e: HistoryEntity)

    @Query("DELETE FROM history")
    abstract suspend fun clear()

    @Transaction
    open suspend fun recordPlay(id: String) {
        upsert(HistoryEntity(id, System.currentTimeMillis(), (playCount(id) ?: 0) + 1))
    }
}

@Dao
interface DownloadDao {
    @Query("SELECT * FROM downloads ORDER BY createdAt DESC")
    fun observeAll(): Flow<List<DownloadEntity>>

    @Query(
        """
        SELECT t.* FROM tracks t JOIN downloads d ON d.trackId = t.id
        WHERE d.state = 'DONE' ORDER BY d.createdAt DESC
        """
    )
    fun observeDownloadedTracks(): Flow<List<TrackEntity>>

    /** Songs of every download, whatever its state (for the download status screen). */
    @Query("SELECT t.* FROM tracks t JOIN downloads d ON d.trackId = t.id ORDER BY d.createdAt DESC")
    fun observeAllDownloadTracks(): Flow<List<TrackEntity>>

    @Query("SELECT * FROM downloads WHERE trackId = :trackId")
    suspend fun get(trackId: String): DownloadEntity?

    @Upsert
    suspend fun upsert(e: DownloadEntity)

    @Query("UPDATE downloads SET state = :state, progress = :progress WHERE trackId = :trackId")
    suspend fun updateState(trackId: String, state: String, progress: Int)

    @Query("DELETE FROM downloads WHERE trackId = :trackId")
    suspend fun delete(trackId: String)

    /** Downloads that were running when the app last stopped: nothing runs at start, so they wait again. */
    @Query("UPDATE downloads SET state = 'QUEUED', progress = 0 WHERE state = 'DOWNLOADING'")
    suspend fun requeueRunning(): Int

    /** Songs waiting to download, oldest first (a playlist downloads in its order). */
    @Query("SELECT trackId FROM downloads WHERE state = 'QUEUED' ORDER BY createdAt ASC")
    suspend fun queued(): List<String>

    @Query("SELECT COUNT(*) FROM downloads WHERE state = 'DOWNLOADING'")
    suspend fun countRunning(): Int
}

@Dao
interface LyricsDao {
    @Query("SELECT * FROM lyrics WHERE trackId = :trackId")
    suspend fun get(trackId: String): LyricsEntity?

    @Upsert
    suspend fun upsert(e: LyricsEntity)

    @Query("DELETE FROM lyrics WHERE trackId = :trackId")
    suspend fun delete(trackId: String)
}

data class ArtistTime(val artist: String, val ms: Long)
data class TrackTime(val trackId: String, val title: String, val artist: String, val ms: Long, val plays: Int)
data class HourTime(val hour: Int, val ms: Long)

/** A song's listens in a time window: how often, how long, when last, and how often it was skipped (< 30 s). */
data class ListenStat(
    @Embedded val track: TrackEntity,
    /** How many times it was listened to (the track's own `plays` column is JioSaavn's count). */
    val listens: Int,
    val ms: Long,
    val lastAt: Long,
    val skips: Int,
)

@Dao
interface ListenDao {
    @Insert
    suspend fun insert(e: ListenEntity)

    @Query("SELECT COALESCE(SUM(playedMs), 0) FROM listen_log WHERE startedAt >= :since")
    suspend fun totalMs(since: Long): Long

    @Query(
        """
        SELECT artist, SUM(playedMs) AS ms FROM listen_log
        WHERE startedAt >= :since AND artist != '' GROUP BY artist ORDER BY ms DESC LIMIT :limit
        """
    )
    suspend fun topArtists(since: Long, limit: Int): List<ArtistTime>

    @Query(
        """
        SELECT trackId, MAX(title) AS title, MAX(artist) AS artist, SUM(playedMs) AS ms, COUNT(*) AS plays
        FROM listen_log WHERE startedAt >= :since GROUP BY trackId ORDER BY ms DESC LIMIT :limit
        """
    )
    suspend fun topTracks(since: Long, limit: Int): List<TrackTime>

    @Query(
        """
        SELECT CAST(strftime('%H', startedAt / 1000, 'unixepoch', 'localtime') AS INTEGER) AS hour, SUM(playedMs) AS ms
        FROM listen_log WHERE startedAt >= :since GROUP BY hour ORDER BY ms DESC
        """
    )
    suspend fun byHour(since: Long): List<HourTime>

    @Query("SELECT DISTINCT date(startedAt / 1000, 'unixepoch', 'localtime') FROM listen_log WHERE startedAt >= :since ORDER BY 1 DESC")
    suspend fun activeDays(since: Long): List<String>

    /** Each song listened to since [since] (Made for you: On Repeat, Top songs, skipped songs). */
    @Query(
        """
        SELECT t.*, COUNT(*) AS listens, SUM(l.playedMs) AS ms, MAX(l.startedAt) AS lastAt,
            SUM(CASE WHEN l.playedMs < 30000 THEN 1 ELSE 0 END) AS skips
        FROM listen_log l JOIN tracks t ON t.id = l.trackId
        WHERE l.startedAt >= :since GROUP BY l.trackId ORDER BY ms DESC LIMIT :limit
        """
    )
    suspend fun stats(since: Long, limit: Int): List<ListenStat>

    /** The same, only listens that started between the hours [fromHour] and [toHour] (wrapping past midnight): Daylist. */
    @Query(
        """
        SELECT t.*, COUNT(*) AS listens, SUM(l.playedMs) AS ms, MAX(l.startedAt) AS lastAt,
            SUM(CASE WHEN l.playedMs < 30000 THEN 1 ELSE 0 END) AS skips
        FROM listen_log l JOIN tracks t ON t.id = l.trackId
        WHERE l.startedAt >= :since AND (
            (:fromHour <= :toHour AND CAST(strftime('%H', l.startedAt / 1000, 'unixepoch', 'localtime') AS INTEGER) BETWEEN :fromHour AND :toHour) OR
            (:fromHour > :toHour AND (CAST(strftime('%H', l.startedAt / 1000, 'unixepoch', 'localtime') AS INTEGER) >= :fromHour OR
                CAST(strftime('%H', l.startedAt / 1000, 'unixepoch', 'localtime') AS INTEGER) <= :toHour))
        )
        GROUP BY l.trackId ORDER BY ms DESC LIMIT :limit
        """
    )
    suspend fun statsAt(since: Long, fromHour: Int, toHour: Int, limit: Int): List<ListenStat>
}
