package com.sangeet.player.ui.components

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.util.Log
import android.widget.Toast
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.graphics.drawable.toBitmap
import com.sangeet.player.data.PlaylistShare
import com.sangeet.player.data.model.Track
import com.sangeet.player.ui.theme.Sangeet
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** An app the link can go to straight away (WhatsApp, Instagram…), if it's on the phone. */
private class ShareApp(val pkg: String, val label: String, val icon: ImageBitmap?)

/** Social apps first, in this order; only the ones on the phone are shown. */
private val SOCIAL = listOf(
    "com.whatsapp", "com.whatsapp.w4b", "com.instagram.android", "org.telegram.messenger", "com.facebook.katana",
    "com.facebook.orca", "com.twitter.android", "com.snapchat.android", "com.facebook.lite", "com.instagram.lite",
)

private fun shareApps(context: Context): List<ShareApp> {
    val pm = context.packageManager
    val send = Intent(Intent.ACTION_SEND).setType("text/plain")
    val found = runCatching { pm.queryIntentActivities(send, 0) }.getOrDefault(emptyList())
        .map { it.activityInfo.packageName }.toSet()
    return SOCIAL.filter { it in found }.mapNotNull { pkg ->
        runCatching {
            val info = pm.getApplicationInfo(pkg, 0)
            ShareApp(pkg, pm.getApplicationLabel(info).toString(), pm.getApplicationIcon(info).toBitmap(96, 96).asImageBitmap())
        }.getOrNull()
    }
}

/**
 * Share a playlist (owner, Dec 16): makes its link, then sends it straight to WhatsApp / Instagram / Telegram…,
 * copies it, or opens Android's own share list.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PlaylistShareSheet(name: String, tracks: List<Track>, artwork: String? = tracks.firstOrNull()?.artworkUrl, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val spec = Sangeet.spec
    var link by remember { mutableStateOf<String?>(null) }
    var count by remember { mutableIntStateOf(0) }
    var error by remember { mutableStateOf<String?>(null) }
    var apps by remember { mutableStateOf<List<ShareApp>>(emptyList()) }
    LaunchedEffect(Unit) {
        apps = withContext(Dispatchers.IO) { shareApps(context) }
    }
    // The songs as they were when the sheet opened (a singer page keeps adding songs while it loads).
    LaunchedEffect(Unit) {
        runCatching { PlaylistShare.link(context, name, tracks) }
            .onSuccess { (l, n) -> link = l; count = n }
            .onFailure { error = it.message ?: "Couldn't make the link"; Log.w("Sangeet", "playlist share failed", it) }
    }
    val text = link?.let { PlaylistShare.message(name, count, it) }

    fun send(pkg: String?) {
        val t = text ?: return
        val intent = Intent(Intent.ACTION_SEND).setType("text/plain")
            .putExtra(Intent.EXTRA_TEXT, t)
            .putExtra(Intent.EXTRA_SUBJECT, name)
        Log.i("Sangeet", "playlist share: sent to ${pkg ?: "the share list"}")
        val ok = pkg != null && runCatching {
            context.startActivity(Intent(intent).setPackage(pkg).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }.isSuccess
        if (!ok) context.startActivity(Intent.createChooser(intent, "Share playlist").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        onDismiss()
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
    ) {
        Column(Modifier.navigationBarsPadding().padding(bottom = 16.dp)) {
            Row(Modifier.padding(horizontal = 20.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Artwork(artwork, size = 56.dp, seed = name)
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text("Share playlist", style = MaterialTheme.typography.labelMedium, color = spec.muted)
                    Text(name, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    val n = if (count > 0) count else tracks.size
                    Text(if (n == 1) "1 song" else "$n songs", style = MaterialTheme.typography.bodySmall, color = spec.muted)
                }
            }
            when {
                error != null -> Text(error!!, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(20.dp))
                link == null -> Column(Modifier.padding(horizontal = 20.dp, vertical = 16.dp)) {
                    Text("Making the link…", color = spec.muted, style = MaterialTheme.typography.bodyMedium)
                    Spacer(Modifier.height(8.dp))
                    LinearProgressIndicator(Modifier.fillMaxWidth(), color = spec.accent)
                }
                else -> {
                    if (apps.isNotEmpty()) {
                        LazyRow(
                            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            items(apps, key = { it.pkg }) { app ->
                                Column(
                                    Modifier
                                        .width(72.dp)
                                        .clip(RoundedCornerShape(12.dp))
                                        .clickable { send(app.pkg) }
                                        .padding(vertical = 6.dp),
                                    horizontalAlignment = Alignment.CenterHorizontally,
                                ) {
                                    if (app.icon != null) Image(app.icon, app.label, Modifier.size(48.dp).clip(CircleShape))
                                    Spacer(Modifier.height(6.dp))
                                    Text(
                                        app.label, style = MaterialTheme.typography.labelSmall, maxLines = 1,
                                        overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center,
                                    )
                                }
                            }
                        }
                    }
                    ShareRow(Icons.Rounded.ContentCopy, "Copy link") {
                        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        cm.setPrimaryClip(ClipData.newPlainText(name, link))
                        Toast.makeText(context, "Link copied", Toast.LENGTH_SHORT).show()
                        Log.i("Sangeet", "playlist share: link copied")
                        onDismiss()
                    }
                    ShareRow(Icons.Rounded.Share, "More apps") { send(null) }
                }
            }
        }
    }
}

@Composable
private fun ShareRow(icon: ImageVector, label: String, onClick: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 24.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, null, tint = Sangeet.spec.onSurface)
        Spacer(Modifier.width(20.dp))
        Text(label, style = MaterialTheme.typography.bodyLarge)
    }
}
