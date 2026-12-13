package com.sangeet.player.playback

import android.content.SharedPreferences
import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor.AudioFormat
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.common.util.UnstableApi
import java.nio.ByteBuffer
import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.tan
import kotlin.math.tanh

/**
 * "Normalize volume": every song at about the same loudness, like Spotify / YouTube Music (owner, Dec 11: "kuch
 * gaano me volume km hota hai kuch me jyada").
 *
 * Runs inside ExoPlayer's audio pipeline, so it works on every phone (Android's DynamicsProcessing, used before,
 * pumped the volume up and down and isn't there on some phones). It measures the song's loudness the way
 * EBU R128 / ITU BS.1770 does (K-weighting, 400 ms blocks, gated) and moves the gain slowly towards
 * [TARGET_LUFS]: loud new songs softer, quiet old songs louder (at most [MAX_BOOST_DB]). The gain each song needed
 * is remembered, so the next time it starts at the right level at once. A soft limiter keeps boosted peaks from
 * clipping.
 */
@UnstableApi
class LoudnessLeveler(private val store: SharedPreferences) : BaseAudioProcessor() {

    /** Off: the gain goes back to 0 dB (the processor stays in the chain, so switching is smooth). */
    @Volatile var enabled = true

    /** The playing song (PlaybackService sets it on every song change). */
    @Volatile var songKey: String? = null

    private var activeKey: String? = null
    private var known = Float.NaN // the gain remembered for this song, in dB
    private var songFrames = 0L // frames processed of this song (loud or quiet)

    // K-weighting filters, one state per channel: [x1, x2, y1, y2] for each of the two stages.
    private var k1 = DoubleArray(5)
    private var k2 = DoubleArray(5)
    private var state = Array(2) { DoubleArray(8) }

    private var blockFrames = 1
    private var blockPos = 0
    private var blockSum = 0.0

    // Loudness of every loud-enough block, as a histogram (0.25 LU bins from -70 to +5 LUFS): energy and count.
    private val binEnergy = DoubleArray(BINS)
    private val binCount = IntArray(BINS)
    private var blocks = 0

    private var gainDb = 0f
    private var gain = 1f
    private var gainStep = 0f // per frame, to reach the next block's gain smoothly
    private var targetDb = 0f

    override fun onConfigure(inputAudioFormat: AudioFormat): AudioFormat {
        if (inputAudioFormat.encoding != C.ENCODING_PCM_16BIT && inputAudioFormat.encoding != C.ENCODING_PCM_FLOAT) {
            return AudioFormat.NOT_SET // anything else just passes through
        }
        return inputAudioFormat
    }

    override fun onFlush() {
        val fs = inputAudioFormat.sampleRate.takeIf { it > 0 } ?: return
        val ch = inputAudioFormat.channelCount.coerceAtLeast(1)
        k1 = shelf(fs.toDouble())
        k2 = highPass(fs.toDouble())
        state = Array(ch) { DoubleArray(8) }
        blockFrames = (fs * 0.4).toInt().coerceAtLeast(1)
        blockPos = 0
        blockSum = 0.0
        gainStep = 0f
    }

    override fun onReset() {
        saveSong()
        activeKey = null
        resetSong()
    }

    /** Set if levelling ever fails on this phone: from then on the sound passes through unchanged (never silence). */
    @Volatile private var broken = false

    override fun queueInput(inputBuffer: ByteBuffer) {
        val size = inputBuffer.remaining()
        if (size == 0) return
        val start = inputBuffer.position()
        val out = replaceOutputBuffer(size)
        if (!broken) {
            try {
                level(inputBuffer, out, size)
                out.flip()
                return
            } catch (t: Throwable) {
                broken = true
                android.util.Log.w("Sangeet", "loudness: levelling failed, the sound now passes through unchanged: $t")
                out.clear()
                inputBuffer.position(start)
            }
        }
        out.put(inputBuffer)
        out.flip()
    }

    private fun level(inputBuffer: ByteBuffer, out: ByteBuffer, size: Int) {
        val key = songKey
        if (key != activeKey) startSong(key)
        val ch = inputAudioFormat.channelCount.coerceAtLeast(1)
        val float = inputAudioFormat.encoding == C.ENCODING_PCM_FLOAT
        val frameBytes = ch * if (float) 4 else 2
        if (state.size != ch) state = Array(ch) { DoubleArray(8) }
        while (inputBuffer.remaining() >= frameBytes) {
            var sq = 0.0
            for (c in 0 until ch) {
                val x = if (float) inputBuffer.getFloat() else inputBuffer.getShort() / 32768f
                val w = kWeight(x.toDouble(), state[c])
                sq += w * w
                var y = x * gain
                val a = abs(y)
                if (a > KNEE) y = (if (y < 0) -1f else 1f) * (KNEE + (1f - KNEE) * tanh((a - KNEE) / (1f - KNEE)))
                if (float) out.putFloat(y) else out.putShort((y * 32767f).toInt().coerceIn(-32768, 32767).toShort())
            }
            blockSum += sq
            gain += gainStep
            if (++blockPos >= blockFrames) endBlock()
        }
        songFrames += (size / frameBytes)
        // A partial frame can't happen with PCM, but never leave input unread.
        if (inputBuffer.hasRemaining()) inputBuffer.position(inputBuffer.limit())
    }

    // ------------------------------------------------------------------------------------------ per block

    private fun endBlock() {
        val energy = blockSum / blockPos
        blockPos = 0
        blockSum = 0.0
        val lufs = loudness(energy)
        if (lufs > ABS_GATE) {
            val bin = ((lufs - ABS_GATE) * 4).toInt().coerceIn(0, BINS - 1)
            binEnergy[bin] += energy
            binCount[bin]++
            blocks++
        }
        val seconds = songFrames / inputAudioFormat.sampleRate.coerceAtLeast(1).toFloat()
        targetDb = when {
            !enabled -> 0f
            // A song heard before starts at its own level; its measurement takes over once there's enough of it.
            !known.isNaN() && blocks < 50 -> known
            blocks >= 3 -> wantedGain(integrated())
            else -> targetDb // first second: keep what we had
        }
        // Fast at the start of a song (and when switched off), then slow, so nothing pumps.
        val maxStep = (if (seconds < 8f || !enabled) 10f else 1f) * 0.4f
        gainDb += (targetDb - gainDb).coerceIn(-maxStep, maxStep)
        val next = 10f.pow(gainDb / 20f)
        gainStep = (next - gain) / blockFrames
    }

    private fun integrated(): Double {
        var e = 0.0
        var n = 0
        for (i in 0 until BINS) { e += binEnergy[i]; n += binCount[i] }
        if (n == 0) return TARGET_LUFS.toDouble()
        val rel = loudness(e / n) - 10.0
        var e2 = 0.0
        var n2 = 0
        val from = ((rel - ABS_GATE) * 4).toInt().coerceIn(0, BINS - 1)
        for (i in from until BINS) { e2 += binEnergy[i]; n2 += binCount[i] }
        return if (n2 == 0) loudness(e / n) else loudness(e2 / n2)
    }

    private fun wantedGain(lufs: Double) = (TARGET_LUFS - lufs).toFloat().coerceIn(-MAX_CUT_DB, MAX_BOOST_DB)

    // ------------------------------------------------------------------------------------------ songs

    private fun startSong(key: String?) {
        saveSong()
        activeKey = key
        resetSong()
        known = key?.let { store.getFloat(it, Float.NaN) } ?: Float.NaN
        // A new song starts at its own remembered level, else at 0 dB, not at the last song's: reached within a
        // block (0.4 s) so there's no jump.
        targetDb = if (enabled && !known.isNaN()) known else 0f
        gainDb = targetDb
        gainStep = (10f.pow(gainDb / 20f) - gain) / blockFrames
    }

    private fun resetSong() {
        binEnergy.fill(0.0)
        binCount.fill(0)
        blocks = 0
        songFrames = 0
        known = Float.NaN
    }

    /** Remembers the gain a song needed, once enough of it was heard (20 s of sound). */
    private fun saveSong() {
        val key = activeKey ?: return
        if (blocks < 50) return
        val lufs = integrated()
        val g = wantedGain(lufs)
        runCatching {
            store.edit().putFloat(key, g).apply()
            if (++saves % 200 == 0 && store.all.size > MAX_SONGS) store.edit().clear().apply()
        }
        android.util.Log.i("Sangeet", "loudness: %s %.1f LUFS, gain %+.1f dB (%d s of sound)".format(key, lufs, g, blocks * 2 / 5))
    }
    private var saves = 0

    // ------------------------------------------------------------------------------------------ K-weighting

    private fun kWeight(x: Double, s: DoubleArray): Double {
        // Stage 1: high shelf (+4 dB above ~1.5 kHz). Stage 2: high pass (~38 Hz). Direct form I.
        val y1 = k1[0] * x + k1[1] * s[0] + k1[2] * s[1] - k1[3] * s[2] - k1[4] * s[3]
        s[1] = s[0]; s[0] = x; s[3] = s[2]; s[2] = y1
        val y2 = k2[0] * y1 + k2[1] * s[4] + k2[2] * s[5] - k2[3] * s[6] - k2[4] * s[7]
        s[5] = s[4]; s[4] = y1; s[7] = s[6]; s[6] = y2
        return y2
    }

    companion object {
        /** Spotify / YouTube's level. */
        const val TARGET_LUFS = -14f
        const val MAX_BOOST_DB = 6f
        const val MAX_CUT_DB = 12f
        private const val KNEE = 0.89f // -1 dBFS
        private const val ABS_GATE = -70.0
        private const val BINS = 300
        private const val MAX_SONGS = 5000

        private fun loudness(meanSquare: Double) = if (meanSquare <= 0) -200.0 else -0.691 + 10 * log10(meanSquare)

        /** BS.1770 pre-filter, re-computed for any sample rate (as libebur128 does). [b0, b1, b2, a1, a2] */
        private fun shelf(fs: Double): DoubleArray {
            val f0 = 1681.974450955533
            val g = 3.999843853973347
            val q = 0.7071752369554196
            val k = tan(Math.PI * f0 / fs)
            val vh = 10.0.pow(g / 20)
            val vb = vh.pow(0.4996667741545416)
            val a0 = 1 + k / q + k * k
            return doubleArrayOf(
                (vh + vb * k / q + k * k) / a0, 2 * (k * k - vh) / a0, (vh - vb * k / q + k * k) / a0,
                2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0,
            )
        }

        private fun highPass(fs: Double): DoubleArray {
            val f0 = 38.13547087602444
            val q = 0.5003270373238773
            val k = tan(Math.PI * f0 / fs)
            val a0 = 1 + k / q + k * k
            return doubleArrayOf(1.0, -2.0, 1.0, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0)
        }
    }
}
