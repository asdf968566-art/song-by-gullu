package com.sangeet.player.playback

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
import java.util.concurrent.ConcurrentHashMap

/**
 * Tries a load again for longer only when the connection is the problem (report #41): a timeout, a dropped or
 * refused connection, no DNS. Anything else (a refused YouTube link, a missing song) gives up after 3 tries as
 * before, so the next song comes quickly.
 *
 * A connection problem is tried again for [CONNECTION_RETRY_MS] from its first failure, however many tries that takes
 * (each try without internet waits up to 4 s in StreamResolver). Meanwhile the player shows the song as loading, not
 * as failed: Android keeps the music notification and the foreground service, and ExoPlayer keeps its wake and Wi-Fi
 * locks (report #69: while the player sat failed, the phone took the notification away, slept, and ended the app).
 */
@OptIn(UnstableApi::class)
class NetworkRetryPolicy : DefaultLoadErrorHandlingPolicy(Int.MAX_VALUE) {
    /** When each load first failed for a connection problem (by load task, until the task ends). */
    private val firstFailure = ConcurrentHashMap<Long, Long>()

    override fun getRetryDelayMsFor(info: LoadErrorHandlingPolicy.LoadErrorInfo): Long {
        if (connectionProblem(info.exception)) {
            val now = android.os.SystemClock.elapsedRealtime()
            if (firstFailure.size > 64) firstFailure.clear() // tasks that ended without telling us
            val since = firstFailure.getOrPut(info.loadEventInfo.loadTaskId) { now }
            if (now - since >= CONNECTION_RETRY_MS) return C.TIME_UNSET
            return minOf(info.errorCount * 1_000L, 3_000L)
        }
        // The error count is no limit any more (Int.MAX_VALUE above), so the other errors stop here, as before.
        if (info.errorCount > OTHER_RETRIES) return C.TIME_UNSET
        return super.getRetryDelayMsFor(info)
    }

    override fun onLoadTaskConcluded(loadTaskId: Long) {
        firstFailure.remove(loadTaskId)
    }

    companion object {
        private const val OTHER_RETRIES = 3
        private const val CONNECTION_RETRY_MS = 25_000L

        /** The connection broke, timed out or couldn't be made (not a server that answered "no"). */
        fun connectionProblem(e: Throwable?): Boolean {
            var cause = e
            while (cause != null) {
                if (cause is HttpDataSource.InvalidResponseCodeException) return false
                // No internet when the song's link was looked up (StreamResolver).
                if (cause is androidx.media3.datasource.DataSourceException &&
                    cause.reason == androidx.media3.common.PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED
                ) return true
                if (cause is java.net.SocketTimeoutException || cause is java.net.UnknownHostException ||
                    cause is java.net.ConnectException || cause is java.net.SocketException ||
                    cause is javax.net.ssl.SSLException
                ) return true
                cause = cause.cause
            }
            return false
        }
    }
}
