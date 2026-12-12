package com.sangeet.player.data.update

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.core.content.FileProvider
import com.sangeet.player.BuildConfig
import com.sangeet.player.data.remote.Http
import com.sangeet.player.data.settings.SettingsRepository
import java.io.File
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.longOrNull
import okhttp3.Request

data class AppUpdate(val build: Int, val title: String, val notes: String, val assetApiUrl: String, val sizeBytes: Long)

/**
 * App ke andar se update: GitHub ki "latest" release dekho, naya build ho to APK download karke installer kholo.
 * Public repo pe bina token chalta hai; private repo ho to Settings mein read-only GitHub token.
 */
class AppUpdater(private val context: Context, private val settings: SettingsRepository) {

    sealed interface State {
        data object Idle : State
        data object Checking : State
        data object UpToDate : State
        data class Available(val update: AppUpdate) : State
        data class Downloading(val update: AppUpdate, val percent: Int) : State
        data class ReadyToInstall(val file: File) : State
        data class Error(val message: String) : State
    }

    private val _state = MutableStateFlow<State>(State.Idle)
    val state: StateFlow<State> = _state.asStateFlow()

    val currentBuild: Int get() = BuildConfig.VERSION_CODE
    private val prefs = context.getSharedPreferences("updater", Context.MODE_PRIVATE)

    /**
     * App khulne par din mein ek-do baar chupchaap check. With "Update automatically" on, the background updater
     * downloads it; an update it already downloaded shows here once as "Install" (one tap, never silent).
     */
    suspend fun checkIfDue() {
        if (BuildConfig.PLAY_STORE) return // Google Play updates the Play version
        if (settings.current.autoUpdate) {
            readyApk()?.let { (build, file) ->
                if (prefs.getInt("ready_shown", -1) != build) {
                    prefs.edit().putInt("ready_shown", build).apply()
                    _state.value = State.ReadyToInstall(file)
                }
            }
            AutoUpdate.soon(context, 1)
            return
        }
        if (System.currentTimeMillis() - prefs.getLong("last_check", 0L) < 6 * 3_600_000L) return
        check(silent = true)
    }

    /**
     * Where updates are kept. Not the cache: phone cleaners (Xiaomi's Security app, "Clean storage") empty app caches,
     * and then the "tap to install" notification pointed at a file that was gone (owner, Dec 12: "update nhi ho rha").
     */
    private val dir get() = File(context.filesDir, "updates")

    /** The newest update the background updater has downloaded (build, file), if it is newer than this app. */
    fun readyApk(): Pair<Int, File>? =
        (dir.listFiles().orEmpty().toList() + File(context.cacheDir, "updates").listFiles().orEmpty().toList())
            .mapNotNull { f -> Regex("""Sangeet-(\d+)\.apk""").matchEntire(f.name)?.groupValues?.get(1)?.toIntOrNull()?.let { it to f } }
            .filter { (build, f) -> build > currentBuild && AutoUpdate.isNewerSangeet(context, f) }
            .maxByOrNull { it.first }

    /** The newest release (for the background updater), or null. */
    suspend fun latest(): AppUpdate? = fetchLatest().also { prefs.edit().putLong("last_check", System.currentTimeMillis()).apply() }

    /** The APK of [update], downloaded quietly (kept if it's already there). */
    suspend fun apkFor(update: AppUpdate): File {
        val have = File(dir, "Sangeet-${update.build}.apk")
        if (have.exists() && (update.sizeBytes <= 0 || have.length() == update.sizeBytes)) return have
        return fetchApk(update, quiet = true)
    }

    suspend fun check(silent: Boolean = false) {
        if (BuildConfig.PLAY_STORE) return
        if (!silent) _state.value = State.Checking
        _state.value = try {
            val update = fetchLatest()
            prefs.edit().putLong("last_check", System.currentTimeMillis()).apply()
            when {
                update == null -> if (silent) State.Idle else State.Error("No release found")
                update.build > currentBuild && update.build != prefs.getInt("skipped", -1) || (!silent && update.build > currentBuild) ->
                    State.Available(update)
                else -> if (silent) State.Idle else State.UpToDate
            }
        } catch (e: Exception) {
            if (silent) State.Idle else State.Error(e.message ?: "Update check failed")
        }
    }

    fun skip(update: AppUpdate) {
        prefs.edit().putInt("skipped", update.build).apply()
        _state.value = State.Idle
    }

    fun dismiss() { _state.value = State.Idle }

    suspend fun download(update: AppUpdate) {
        _state.value = State.Downloading(update, 0)
        _state.value = try {
            State.ReadyToInstall(fetchApk(update))
        } catch (e: Exception) {
            State.Error("Download failed: ${e.message}")
        }
    }

    /** Set while Android's "Allow from this source" page is open: coming back from it goes on with the install. */
    @Volatile private var waitingFor: File? = null

    /**
     * Android ka installer kholo. Pehli baar "Is source se install allow karo" maangega; turning it on and coming back
     * goes on by itself ([resume]). A file that is gone or broken is downloaded again instead of doing nothing.
     */
    fun install(file: File) {
        val ok = file.exists() && file.length() > 0 && AutoUpdate.isNewerSangeet(context, file)
        android.util.Log.i("Sangeet", "update: install tapped, ${file.name} ${if (ok) "ok" else "missing or broken"}, " +
            "allowed=${context.packageManager.canRequestPackageInstalls()}")
        if (!ok) {
            file.delete()
            waitingFor = null
            _state.value = State.Checking
            kotlinx.coroutines.CoroutineScope(Dispatchers.Main).launch {
                runCatching { fetchLatest() }.getOrNull()?.takeIf { it.build > currentBuild }
                    ?.let { download(it) }
                    ?: run { _state.value = State.Error("The update couldn't be found. Check for updates again.") }
            }
            return
        }
        if (!context.packageManager.canRequestPackageInstalls()) {
            waitingFor = file
            val page = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            runCatching { context.startActivity(page) }.onFailure {
                // Some phones have no per-app page: open the general list.
                runCatching { context.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
            }
            return
        }
        waitingFor = null
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", file)
        val view = Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        runCatching { context.startActivity(view) }.onFailure {
            android.util.Log.w("Sangeet", "update: installer didn't open: ${it.message}")
            _state.value = State.Error("Android's installer didn't open. Download the update from the link in your browser.")
        }
    }

    /** Back in the app after "Allow from this source": install now if it was turned on. */
    fun resume() {
        val f = waitingFor ?: return
        if (context.packageManager.canRequestPackageInstalls()) install(f)
    }

    /** The "update ready" notification was tapped: show the dialog and open the installer, or fetch it again. */
    fun openReady() {
        if (BuildConfig.PLAY_STORE) return
        val ready = readyApk()
        if (ready != null) {
            _state.value = State.ReadyToInstall(ready.second)
            install(ready.second)
        } else {
            kotlinx.coroutines.CoroutineScope(Dispatchers.Main).launch { check() }
        }
    }

    // ------------------------------------------------------------ github

    private fun authed(builder: Request.Builder): Request.Builder = builder.apply {
        header("X-GitHub-Api-Version", "2022-11-28")
        settings.current.githubToken.takeIf { it.isNotBlank() }?.let { header("Authorization", "Bearer $it") }
    }

    private suspend fun fetchLatest(): AppUpdate? = withContext(Dispatchers.IO) {
        val req = authed(Request.Builder())
            .url("https://api.github.com/repos/${BuildConfig.UPDATE_REPO}/releases/tags/latest")
            .header("Accept", "application/vnd.github+json")
            .build()
        Http.client.newCall(req).execute().use { res ->
            when (res.code) {
                200 -> Unit
                401, 403 -> throw IOException("GitHub token is invalid or expired")
                404 -> throw IOException(
                    if (settings.current.githubToken.isBlank()) "The repo is private — add a GitHub token in Settings → App update"
                    else "No release found (or the token can't access this repo)"
                )
                else -> throw IOException("GitHub HTTP ${res.code}")
            }
            val o = Http.json.parseToJsonElement(res.body?.string().orEmpty()) as? JsonObject ?: return@use null
            val title = (o["name"] as? JsonPrimitive)?.contentOrNull.orEmpty()
            val notes = (o["body"] as? JsonPrimitive)?.contentOrNull.orEmpty()
            val build = Regex("""build\s+(\d+)""", RegexOption.IGNORE_CASE).find("$title $notes")
                ?.groupValues?.get(1)?.toIntOrNull() ?: return@use null
            val asset = (o["assets"] as? JsonArray)?.mapNotNull { it as? JsonObject }
                ?.firstOrNull { (it["name"] as? JsonPrimitive)?.contentOrNull?.endsWith(".apk") == true }
                ?: return@use null
            AppUpdate(
                build = build,
                title = title,
                notes = notes,
                assetApiUrl = (asset["url"] as? JsonPrimitive)?.contentOrNull ?: return@use null,
                sizeBytes = (asset["size"] as? JsonPrimitive)?.longOrNull ?: 0L,
            )
        }
    }

    private suspend fun fetchApk(update: AppUpdate, quiet: Boolean = false): File = withContext(Dispatchers.IO) {
        File(context.cacheDir, "updates").deleteRecursively() // older builds kept updates there
        val dir = dir.apply { mkdirs() }
        dir.listFiles()?.forEach { it.delete() }
        val out = File(dir, "Sangeet-${update.build}.apk")
        val part = File(dir, "Sangeet-${update.build}.part")
        // Asset API url -> GitHub storage pe redirect hota hai (OkHttp token wahan nahi bhejta).
        val req = authed(Request.Builder()).url(update.assetApiUrl).header("Accept", "application/octet-stream").build()
        Http.client.newCall(req).execute().use { res ->
            if (!res.isSuccessful) throw IOException("HTTP ${res.code}")
            val body = res.body ?: throw IOException("Empty file")
            val total = body.contentLength().takeIf { it > 0 } ?: update.sizeBytes
            var done = 0L
            var last = -1
            body.byteStream().use { input ->
                part.outputStream().use { output ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        output.write(buf, 0, n)
                        done += n
                        if (total > 0) {
                            val pct = (done * 100 / total).toInt()
                            if (pct != last && !quiet) { last = pct; _state.value = State.Downloading(update, pct) }
                        }
                    }
                }
            }
        }
        if (!part.renameTo(out)) throw IOException("Couldn't save the update")
        out
    }
}
