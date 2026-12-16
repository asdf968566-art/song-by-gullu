package com.sangeet.player.playback

import android.content.Intent
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaButtonReceiver

/**
 * The headset's / car's play button when the app isn't running (report #69: the phone ended it): Android sends it
 * here, the playback service starts and goes on with the saved queue (PlaybackService.onPlaybackResumption). It also
 * lets Android's own media controls offer the last song after the app was ended.
 *
 * Only when a queue was saved: a service started for a button must start playing at once, or Android ends the app.
 */
@OptIn(UnstableApi::class)
class ResumeButtonReceiver : MediaButtonReceiver() {
    override fun shouldStartForegroundService(intent: Intent): Boolean = QueueStore.hasSaved()
}
