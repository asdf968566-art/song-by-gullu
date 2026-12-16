package com.sangeet.player.ui.library

import android.util.Log
import android.widget.Toast
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.LibraryAdd
import androidx.compose.material.icons.rounded.LibraryAddCheck
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import com.sangeet.player.data.PlaylistShare
import com.sangeet.player.data.model.Track
import com.sangeet.player.ui.LocalAppContainer
import com.sangeet.player.ui.Routes
import com.sangeet.player.ui.components.TrackOptionsSheet
import com.sangeet.player.ui.components.TrackRow
import com.sangeet.player.ui.theme.Sangeet
import com.sangeet.player.ui.theme.bottomBarPadding
import kotlinx.coroutines.launch

/** A playlist someone shared as a link (#pl= / #list=): play it, or save it to your playlists. */
@Composable
fun SharedPlaylistScreen(nav: NavController, link: String) {
    val c = LocalAppContainer.current
    val context = LocalContext.current
    val spec = Sangeet.spec
    var tries by remember { mutableIntStateOf(0) }
    var shared by remember(link) { mutableStateOf<PlaylistShare.Shared?>(null) }
    var error by remember(link) { mutableStateOf<String?>(null) }
    var savedId by remember(link) { mutableStateOf<Long?>(null) }
    var menuFor by remember { mutableStateOf<Track?>(null) }
    LaunchedEffect(link, tries) {
        error = null
        runCatching { PlaylistShare.read(link) }
            .onSuccess { shared = it }
            .onFailure { error = it.message ?: "That playlist link didn't work"; Log.w("Sangeet", "playlist link failed", it) }
    }
    menuFor?.let { TrackOptionsSheet(it, onDismiss = { menuFor = null }) }

    val list = shared
    if (list == null) {
        Column(Modifier.fillMaxSize().padding(bottomBarPadding())) {
            IconButton(onClick = { nav.popBackStack() }, modifier = Modifier.padding(4.dp)) {
                Icon(Icons.AutoMirrored.Rounded.ArrowBack, "Back", tint = spec.onSurface)
            }
            Column(
                Modifier.fillMaxWidth().padding(32.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                if (error == null) {
                    CircularProgressIndicator(color = spec.accent)
                    Text("Opening playlist…", color = spec.muted)
                } else {
                    Text(error!!, color = spec.onSurface, style = MaterialTheme.typography.bodyLarge)
                    OutlinedButton(onClick = { tries++ }) { Text("Try again") }
                }
            }
        }
        return
    }

    LazyColumn(Modifier.fillMaxSize(), contentPadding = bottomBarPadding()) {
        item {
            CollectionHeader(nav, list.name, "Shared playlist", list.tracks, playShuffled = true) {
                IconButton(onClick = {
                    val id = savedId
                    if (id != null) {
                        nav.navigate(Routes.playlist(id))
                    } else {
                        c.scope.launch {
                            val made = c.library.createPlaylist(list.name, list.tracks)
                            savedId = made
                            Log.i("Sangeet", "playlist link: saved '${list.name}' (${list.tracks.size} songs)")
                            Toast.makeText(context, "Saved to your playlists", Toast.LENGTH_SHORT).show()
                        }
                    }
                }) {
                    Icon(
                        if (savedId != null) Icons.Rounded.LibraryAddCheck else Icons.Rounded.LibraryAdd,
                        if (savedId != null) "Saved" else "Save to your playlists",
                        tint = if (savedId != null) spec.accent else spec.muted,
                        modifier = Modifier.size(26.dp),
                    )
                }
            }
        }
        itemsIndexed(list.tracks, key = { i, t -> "${i}_${t.id}" }) { i, t ->
            TrackRow(t, onClick = { c.player.play(list.tracks, i) }, index = i, onMore = { menuFor = t })
        }
        item { Spacer(Modifier.height(24.dp)) }
    }
}
