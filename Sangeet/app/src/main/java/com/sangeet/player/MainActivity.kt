package com.sangeet.player

import com.sangeet.player.data.AppExits
import com.sangeet.player.data.CrashReporter
import com.sangeet.player.playback.KeepPlaying
import kotlinx.coroutines.flow.first
import androidx.compose.runtime.setValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.material3.TextButton
import androidx.compose.material3.Text
import androidx.compose.material3.AlertDialog
import com.sangeet.player.data.settings.AppSettings
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import androidx.compose.runtime.remember
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.lifecycle.lifecycleScope
import com.sangeet.player.data.model.SourceType
import kotlinx.coroutines.launch
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.sangeet.player.data.ExternalTracks
import com.sangeet.player.ui.LocalAppContainer
import com.sangeet.player.ui.SangeetRoot
import com.sangeet.player.ui.theme.SangeetTheme

class MainActivity : ComponentActivity() {
    companion object {
        const val ACTION_DOWNLOADS = "com.sangeet.player.OPEN_DOWNLOADS"
        const val ACTION_INSTALL_UPDATE = "com.sangeet.player.INSTALL_UPDATE"
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val container = (application as SangeetApplication).container
        container.player.connect()
        if (savedInstanceState == null) handleIntent(intent)
        setContent {
            // Only the theme settings: changing any other setting must not rebuild the whole app.
            val themeOnly = remember {
                container.settings.settings
                    .map { AppSettings(theme = it.theme, darkMode = it.darkMode, accent = it.accent) }
                    .distinctUntilChanged()
            }
            val cur = container.settings.current
            val settings by themeOnly.collectAsStateWithLifecycle(AppSettings(theme = cur.theme, darkMode = cur.darkMode, accent = cur.accent))
            CompositionLocalProvider(LocalAppContainer provides container) {
                SangeetTheme(settings) {
                    SangeetRoot()
                    // Crashed last time: the report goes by itself (owner, Oct 10); only if that fails, ask.
                    var crash by remember { mutableStateOf<String?>(null) }
                    androidx.compose.runtime.LaunchedEffect(Unit) {
                        val pending = CrashReporter.pendingCrash(this@MainActivity)
                        if (pending != null) {
                            val sent = CrashReporter.canSendDirectly && container.online.canGoOnline && runCatching {
                                CrashReporter.submit(this@MainActivity, "(sent automatically after a crash)", includeLogs = true)
                            }.onFailure { android.util.Log.w("Sangeet", "auto crash report: ${it.message}") }.isSuccess
                            if (!sent) crash = pending
                            AppExits.markSent(this@MainActivity) // that crash's exit is in the report
                            return@LaunchedEffect
                        }
                        // Android stopped the app last time without a Java crash (memory, battery saver, a native
                        // crash or a freeze; report #69): that report goes by itself too.
                        val stopped = AppExits.unexpected(this@MainActivity) ?: return@LaunchedEffect
                        android.util.Log.i("Sangeet", "last run: ${stopped.lineSequence().first()}")
                        val sent = CrashReporter.canSendDirectly && container.online.canGoOnline && runCatching {
                            CrashReporter.submit(this@MainActivity, "$stopped\n(sent automatically)", includeLogs = false)
                        }.onFailure { android.util.Log.w("Sangeet", "auto stop report: ${it.message}") }.isSuccess
                        if (sent) AppExits.markSent(this@MainActivity)
                    }
                    // Report #69: some phones stop the music in the background to save battery. Ask once, when
                    // music first plays, to be let run (Android shows its own dialog after "Allow").
                    var keepAsk by remember { mutableStateOf(false) }
                    var keepAgain by remember { mutableStateOf(false) }
                    androidx.compose.runtime.LaunchedEffect(Unit) {
                        // The phone ended the app while it played last time: ask again now (even if asked before).
                        if (KeepPlaying.shouldAskAgain(this@MainActivity)) {
                            android.util.Log.i("Sangeet", "last run: the phone stopped the music, asking to keep playing")
                            kotlinx.coroutines.delay(1_500)
                            keepAgain = true
                            keepAsk = true
                            return@LaunchedEffect
                        }
                        if (!KeepPlaying.shouldAsk(this@MainActivity)) return@LaunchedEffect
                        container.player.state.first { it.isPlaying }
                        kotlinx.coroutines.delay(4_000)
                        keepAsk = KeepPlaying.shouldAsk(this@MainActivity)
                    }
                    if (keepAsk && crash == null) {
                        val done = {
                            if (keepAgain) KeepPlaying.markAskedAgain(this@MainActivity) else KeepPlaying.markAsked(this@MainActivity)
                            keepAsk = false
                        }
                        AlertDialog(
                            onDismissRequest = done,
                            title = { Text(if (keepAgain) "Music stopped" else "Keep music playing") },
                            text = {
                                Text(
                                    if (keepAgain) "Your phone closed Sangeet while it was playing. Allow Sangeet to keep playing in the background?"
                                    else "Some phones stop music apps in the background to save battery. Allow Sangeet to keep playing?",
                                )
                            },
                            confirmButton = { TextButton(onClick = { done(); KeepPlaying.ask(this@MainActivity) }) { Text("Allow") } },
                            dismissButton = { TextButton(onClick = done) { Text("Not now") } },
                        )
                    }
                    if (crash != null) {
                        AlertDialog(
                            onDismissRequest = { CrashReporter.clear(this@MainActivity); crash = null },
                            title = { Text("Sangeet closed unexpectedly") },
                            text = { Text("Send a report so it can be fixed? It opens GitHub with the error details.") },
                            confirmButton = { TextButton(onClick = {
                                container.openRoute.value = com.sangeet.player.ui.Routes.REPORT
                                crash = null
                            }) { Text("Send report") } },
                            dismissButton = { TextButton(onClick = { CrashReporter.clear(this@MainActivity); crash = null }) { Text("Not now") } },
                        )
                    }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntent(intent)
    }

    /**
     * - Audio file / link khola (VIEW) -> seedha bajao (YouTube link bhi).
     * - YouTube app se "Share -> Sangeet" (SEND) -> wo gaana bajao.
     * - sangeet://play?q=kesariya&source=jiosaavn -> search karke pehla gaana bajao.
     */
    private fun handleIntent(intent: Intent?) {
        val container = (application as SangeetApplication).container
        when (intent?.action) {
            ACTION_DOWNLOADS -> container.openRoute.value = com.sangeet.player.ui.Routes.DOWNLOADS
            ACTION_INSTALL_UPDATE -> container.updater.openReady()
            Intent.ACTION_SEND -> {
                val text = intent.getStringExtra(Intent.EXTRA_TEXT) ?: return
                // A Sangeet playlist link shared to the app: open it.
                if (com.sangeet.player.data.PlaylistShare.isLink(text)) {
                    container.openRoute.value = com.sangeet.player.ui.Routes.shared(text)
                    return
                }
                ExternalTracks.fromSharedText(text)?.let { container.player.play(listOf(it)) }
            }
            Intent.ACTION_VIEW -> {
                val uri = intent.data ?: return
                // A shared Sangeet song: sangeet://play?song=… (the website's "Open in app") or the website link.
                val shared = if (uri.getQueryParameter("song") != null || uri.fragment?.startsWith("play=") == true)
                    com.sangeet.player.data.LibrarySync.songFromLink(uri.toString()) else null
                if (shared != null) {
                    container.player.startRadio(shared)
                    return
                }
                // A friend's "Listen together" room (#together=… or sangeet://together?code=…): open it, which joins.
                (uri.fragment?.takeIf { it.startsWith("together=") }?.removePrefix("together=")
                    ?: uri.getQueryParameter("code")?.takeIf { uri.scheme == "sangeet" && uri.host == "together" })?.let {
                    container.openRoute.value = com.sangeet.player.ui.Routes.together(it)
                    return
                }
                // A shared playlist (#pl=… / #list=…, or sangeet://playlist?pl=… from the website): open it.
                if ((uri.host?.endsWith("github.io") == true || (uri.scheme == "sangeet" && uri.host == "playlist")) &&
                    com.sangeet.player.data.PlaylistShare.isLink(uri.toString())
                ) {
                    container.openRoute.value = com.sangeet.player.ui.Routes.shared(uri.toString())
                    return
                }
                // A sync link from the other phone (#joinsync=…): open Sync, which joins it.
                uri.fragment?.takeIf { it.startsWith("joinsync=") }?.let {
                    container.openRoute.value = com.sangeet.player.ui.Routes.sync(it.removePrefix("joinsync="))
                    return
                }
                if (uri.host?.endsWith("github.io") == true) return // another page of the website: nothing to play
                if (uri.scheme == "sangeet" && uri.host == "play") {
                    val q = uri.getQueryParameter("q") ?: return
                    val type = uri.getQueryParameter("source")?.let { name ->
                        SourceType.entries.firstOrNull { it.name.equals(name, true) }
                    }
                    lifecycleScope.launch {
                        val results = runCatching {
                            if (type != null) container.online.source(type)?.search(q, container.settings.current).orEmpty()
                            else container.online.searchAll(q)
                        }.onFailure { android.util.Log.w("Sangeet", "deep link search fail ($type, $q)", it) }
                            .getOrDefault(emptyList())
                        android.util.Log.i("Sangeet", "deep link $type '$q': ${results.size} results, first=${results.firstOrNull()?.title}")
                        if (results.isNotEmpty()) container.player.play(results.take(20))
                        // &download=1: also download the first result (used by the app check on CI).
                        if (uri.getQueryParameter("download") == "1") results.firstOrNull()?.let { container.downloads.download(it) }
                    }
                } else {
                    container.player.play(listOf(ExternalTracks.fromUri(this, uri)))
                }
            }
        }
    }
}
