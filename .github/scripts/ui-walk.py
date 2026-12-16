#!/usr/bin/env python3
"""Taps through every tab, button and option of Sangeet on the emulator, like a user would.

After each step it checks that the app is still alive (no crash). At the end it prints a report:
  ✅ worked   ⚠️ button not found on screen   ❌ crash / wrong result
Exit code 1 if anything crashed or a check failed.
"""
import html
import re
import subprocess
import sys
import time

PKG = "com.sangeet.player"
results = []  # (status, step, detail)


def adb(*args, check=False):
    r = subprocess.run(["adb", *args], capture_output=True, text=True)
    return r.stdout


def sh(cmd):
    return adb("shell", cmd)


_size = None


def screen():
    """(width, height) of the emulator screen, so swipes stay on it."""
    global _size
    if not _size:
        m = re.search(r"(\d+)x(\d+)", adb("shell", "wm", "size"))
        _size = (int(m.group(1)), int(m.group(2))) if m else (720, 1280)
    return _size


def swipe_up():
    w, h = screen()
    sh(f"input swipe {w // 2} {int(h * 0.72)} {w // 2} {int(h * 0.32)} 300")


def swipe_down():
    w, h = screen()
    sh(f"input swipe {w // 2} {int(h * 0.3)} {w // 2} {int(h * 0.8)} 200")


def dump():
    sh("uiautomator dump /sdcard/ui.xml >/dev/null 2>&1")
    return adb("exec-out", "cat", "/sdcard/ui.xml")


def nodes(xml):
    for m in re.finditer(r"<node [^>]*>", xml):
        n = m.group(0)
        attr = lambda k: html.unescape((re.search(rf'{k}="([^"]*)"', n) or [None, ""])[1])
        b = list(map(int, re.findall(r"\d+", attr("bounds")))) or [0, 0, 0, 0]
        yield {"text": attr("text"), "desc": attr("content-desc"), "x": (b[0] + b[2]) // 2, "y": (b[1] + b[3]) // 2,
               "w": b[2] - b[0], "h": b[3] - b[1]}


def find(label, contains=False, scroll=0, lowest=False):
    """A node whose text or content-desc is `label` (or contains it). Scrolls down up to `scroll` times.
    lowest=True picks the match nearest the bottom (e.g. the mini player, not a shelf above it)."""
    for i in range(scroll + 1):
        hits = [n for n in nodes(dump()) for v in (n["text"], n["desc"])
                if v and (v == label or (contains and label.lower() in v.lower())) and n["w"] > 0 and n["h"] > 0]
        if hits:
            return max(hits, key=lambda n: n["y"]) if lowest else hits[0]
        if i < scroll:
            swipe_up()
            time.sleep(1)
    return None


def tap(label, contains=False, scroll=0, wait=2.0):
    n = find(label, contains, scroll)
    if not n:
        return False
    w, h = screen()
    if scroll and n["y"] > h * 0.75 and any(t["text"] == "Your Library" and t["y"] > h * 0.85 for t in nodes(dump())):
        # A row in a list, under the floating tab bar / mini player: bring it up first, or the tap lands on those.
        # (Only where the tab bar shows: not in Now Playing or sheets.)
        sh(f"input swipe {w // 2} {int(h * 0.6)} {w // 2} {int(h * 0.35)} 500")
        time.sleep(1.5)
        n = find(label, contains, 1)
        if not n:
            return False
    sh(f"input tap {n['x']} {n['y']}")
    time.sleep(wait)
    return True


def back(times=1):
    for _ in range(times):
        sh("input keyevent KEYCODE_BACK")
        time.sleep(1.2)


def alive():
    if not sh(f"pidof {PKG}").strip():
        return False
    log = adb("logcat", "-d")
    return "FATAL EXCEPTION" not in log or f"Process: {PKG}" not in log.split("FATAL EXCEPTION")[-1][:400]


def crash_trace():
    log = adb("logcat", "-d")
    i = log.rfind("FATAL EXCEPTION")
    return log[i:i + 3000] if i >= 0 else "(app process is gone)"


def step(name, action, verify=None):
    """Runs one user action. A missing button is a warning; a crash or failed check is an error."""
    adb("logcat", "-c")
    try:
        ok = action()
    except Exception as e:  # noqa: BLE001
        results.append(("❌", name, f"script error {e}"))
        return False
    if not alive():
        results.append(("❌", name, "CRASH\n" + crash_trace()))
        adb("exec-out", "screencap", "-p")
        relaunch()
        return False
    if ok is False:
        results.append(("⚠️", name, "button not found"))
        return False
    if verify:
        good, detail = verify()
        results.append(("✅" if good else "❌", name, detail))
        return good
    results.append(("✅", name, ""))
    return True


def relaunch():
    sh(f"am force-stop {PKG}")
    time.sleep(1)
    sh(f"am start -W -n {PKG}/.MainActivity")
    time.sleep(6)


def media():
    return sh("dumpsys media_session")


def playing():
    return re.search(r"state=PlaybackState \{state=(3|PLAYING)", media()) is not None


def playing_soon(secs=20):
    """Playing within [secs]: in CI a YouTube song is refused first and plays its JioSaavn copy a little later."""
    for _ in range(secs // 2):
        if playing():
            return True
        time.sleep(2)
    return playing()


def now_title():
    m = re.search(r"description=([^,\n]+)", media())
    return m.group(1).strip() if m else ""


def go_tab(name):
    return tap(name, wait=3)


def play_song(q="kesariya", source="jiosaavn"):
    sh(f"am start -W -a android.intent.action.VIEW -d 'sangeet://play?q={q}&source={source}' -n {PKG}/.MainActivity")
    for _ in range(30):
        if playing():
            return True
        time.sleep(2)
    return False


def toggle_twice(label, scroll=8):
    """Flip a switch and flip it back (settings stay as they were). find() only scrolls down, so when the page is
    already past the switch (main run of Oct 27: five switches missed), start again from the top."""
    def go():
        if not find(label, scroll=scroll):
            for _ in range(10):
                swipe_down()
            time.sleep(1)
        return tap(label, scroll=scroll, wait=1.5) and tap(label, scroll=0, wait=1.5)
    return go


def open_and_back(label, contains=False, scroll=0, wait=3):
    def act():
        if not tap(label, contains, scroll, wait):
            return False
        back()
        return True
    return act


def fresh(play=False):
    """Start every section from the same place: app restarted, optionally with a song playing."""
    relaunch()
    if play:
        play_song()
        time.sleep(2)
    return True


def open_now_playing():
    """Tap the mini player (the lowest place showing the current song's title)."""
    title = now_title()
    if not title:
        return False
    go_tab("Home")
    n = find(title, lowest=True) or find(title[:12], contains=True, lowest=True)
    if not n:
        return False
    sh(f"input tap {n['x']} {n['y']}")
    time.sleep(3)
    return True


def main():
    relaunch()

    # ---------------------------------------------------------------- bottom tabs
    for t in ["For You", "Home", "Search", "Your Library"]:
        step(f"Tab: {t}", lambda t=t: go_tab(t))

    # ---------------------------------------------------------------- For You
    go_tab("For You")
    time.sleep(8)
    step("For You: Sad mood", lambda: tap("Sad", contains=True, wait=8))
    step("For You: All moods back", lambda: tap("For You", contains=True, wait=6))
    step("For You: New feed", lambda: tap("New feed", wait=8))
    step("For You: Like", lambda: tap("Like", wait=2) and tap("Like", wait=2))
    # Main's run of Oct 27 08:22 checked once after 8 s, while the YouTube song was still moving to its JioSaavn copy.
    step("For You: Play", lambda: tap("Play/Pause", wait=8), lambda: (playing_soon(), f"playing: {now_title()}"))
    # Report #51: after 25 s of a feed song, songs like it (same singer, same years) are put next.
    def followed():
        for _ in range(25):
            lines = [l for l in adb("logcat", "-d").splitlines() if "For You:" in l and re.search(r"\sSangeet\s*:", l)]
            if any("songs like" in l for l in lines):
                return True, [l for l in lines if "songs like" in l][-1].split("For You:", 1)[-1].strip()
            if any("nothing like" in l for l in lines):
                return False, lines[-1].split("For You:", 1)[-1].strip()
            time.sleep(2)
        return False, f"no 'songs like' line after 50 s; playing={playing()} now={now_title()}"
    step("For You: songs like the playing one come next", lambda: True, followed)
    step("For You: Next", lambda: tap("Next", wait=10), lambda: (bool(now_title()), f"now: {now_title()}"))
    step("For You: swipe up", lambda: swipe_up() is None and time.sleep(6) is None)

    # ---------------------------------------------------------------- Home
    fresh()
    go_tab("Home")
    for label in ["Liked Songs", "Downloads", "On this phone", "Recently played"]:
        step(f"Home: {label}", open_and_back(label))
    step("Home: Refresh", lambda: tap("Refresh", wait=4))
    step("Home: AI DJ", open_and_back("AI DJ"))

    # Sangeet Top 50: the shelf's "See all" opens the numbered list.
    def top50():
        for _ in range(3):
            head = find("Sangeet Top 50", contains=True, scroll=3)
            if head:
                break
            time.sleep(4)
        if not head:
            return False
        # Low on the screen, "See all" sits under the floating tab bar and a tap hits the tab instead (main run
        # 39048835153 opened Search): scroll it up first.
        w, h = screen()
        if head["y"] > h * 0.6:
            sh(f"input swipe {w // 2} {int(h * 0.65)} {w // 2} {int(h * 0.35)} 500")
            time.sleep(2)
            head = find("Sangeet Top 50", contains=True) or head
        more = [n for n in nodes(dump()) if n["text"] == "See all" and abs(n["y"] - head["y"]) < 80]
        if not more:
            return False
        sh(f"input tap {more[0]['x']} {more[0]['y']}")
        time.sleep(10)
        with open("out/top50.png", "wb") as f:
            subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=f)
        return True
    def top50_listed():
        # The header reads "This week's most played • 50 songs • 3 hr 10 min".
        head = find("This week's most played", contains=True)
        rows = [n["text"] for n in nodes(dump()) if n["text"] in ("1", "2", "3")]
        if len(set(rows)) < 2:
            # Since the queue comes back after a restart, the mini player shows here too and row 2 can sit just
            # below it: scroll a little and look again.
            w, h = screen()
            sh(f"input swipe {w // 2} {int(h * 0.6)} {w // 2} {int(h * 0.35)} 500")
            time.sleep(2)
            rows += [n["text"] for n in nodes(dump()) if n["text"] in ("1", "2", "3") and n["text"] not in rows]
        return head is not None and len(set(rows)) >= 2, f"{(head or {}).get('text') or 'no header'}; numbered rows: {rows}"
    step("Home: Sangeet Top 50 → See all", top50, top50_listed)
    back()
    relaunch()
    go_tab("Home")
    step("Home: scroll to the end", lambda: [swipe_up() for _ in range(8)] and True)
    step("Home: Top charts → See all", lambda: tap("See all", scroll=4, wait=5) and (back() or True))

    # ---------------------------------------------------------------- Search
    fresh()
    go_tab("Search")

    def search():
        n = find("Search", contains=True)
        if not n:
            return False
        sh(f"input tap {n['x']} {n['y']}")
        time.sleep(1)
        sh("input text arijit")
        sh("input keyevent KEYCODE_ENTER")
        time.sleep(10)
        return True
    step("Search: type 'arijit'", search, lambda: (find("Arijit", contains=True) is not None, "results shown"))
    def play_result():
        # A song row below the search box: one with its own "More" button (main run of Oct 29 tapped an "arijit" row
        # that played nothing, likely the singer card). The keyboard can stay up and take the tap.
        if "mInputShown=true" in sh("dumpsys input_method"):
            sh("input keyevent KEYCODE_BACK")
            time.sleep(1)
        _, h = screen()
        all_nodes = list(nodes(dump()))
        box = next((r for r in all_nodes if "Search" in (r["text"] + r["desc"]) and r["y"] < h * 0.4), None)
        mores = [r["y"] for r in all_nodes if r["desc"] == "More"]
        rows = [n for n in all_nodes if "arijit" in (n["text"] + n["desc"]).lower() and box and box["y"] + 150 < n["y"] < h * 0.78
                and any(abs(y - n["y"]) < 70 for y in mores)]
        if not rows:
            print("  play a result: no song row; on screen: " + " | ".join((r["text"] or r["desc"])[:30] for r in all_nodes if r["text"] or r["desc"])[:600])
            return False
        before = now_title()
        for row in rows[:2]:
            print(f"  play a result: tapped {(row['text'] or row['desc'])[:60]}")
            sh(f"input tap {row['x']} {row['y']}")
            for _ in range(10):
                time.sleep(1)
                if now_title() and now_title() != before:
                    return True
        return True
    step("Search: play a result", play_result, lambda: (playing_soon(), f"playing: {now_title()}"))
    def clear_search():
        if not tap("Clear", wait=2):
            return False
        time.sleep(2)
        return True
    step("Search: recent searches after clearing", clear_search,
         lambda: (find("Recent searches") is not None and find("Song •", contains=True) is not None,
                  "picked song and words listed"))
    step("Search: remove one recent search", lambda: tap("Remove from recent", wait=2),
         lambda: (alive(), "removed"))

    # Report #63: a searched song plays, and songs of its own kind (Bollywood -> Hindi, Pahadi -> Pahadi) come next.
    def to_top():
        for _ in range(4):
            swipe_down()
        time.sleep(1)
    def search_box():
        # The box at the top, never the "Search" tab at the bottom.
        _, h = screen()
        n = find("What do you want to listen to?", contains=True)
        return n or next((r for r in nodes(dump()) if "Search" in (r["text"] + r["desc"]) and r["y"] < h * 0.4), None)
    def search_and_play(query, word):
        def go():
            to_top()
            tap("Clear", wait=1)
            n = search_box()
            if not n:
                print(f"  [{query}] no search box")
                return False
            sh(f"input tap {n['x']} {n['y']}")
            time.sleep(1)
            sh("input text '" + query.replace(" ", "%s") + "'")
            sh("input keyevent KEYCODE_ENTER")
            time.sleep(1)
            # The keyboard can stay up and take the tap (last run: "tapped: Kesariya", nothing played).
            if "mInputShown=true" in sh("dumpsys input_method"):
                sh("input keyevent KEYCODE_BACK")
                time.sleep(1)
            _, h = screen()
            before = now_title()
            swipes = 0
            for _ in range(7):
                time.sleep(2)
                all_nodes = list(nodes(dump()))
                # An online song: rows under the first source header ("YouTube" / "JioSaavn"), above the mini player.
                # Phone files, album cards and suggestion chips sit above it.
                head = next((r for r in all_nodes if r["text"] in ("YouTube", "JioSaavn")), None)
                if not head:
                    if swipes < 3 and any(r["text"] in ("On this phone", "💿 Movies & albums", "🎤 Songs with these lyrics") for r in all_nodes):
                        swipe_up()
                        swipes += 1
                        continue
                    # One source only (YouTube search blocked from CI, run of Oct 27): no headers, the rows start
                    # under the search box.
                    box = next((r for r in all_nodes if r["text"].lower() == query), None)
                    if not box:
                        continue
                    head = box
                end = h * 0.78
                rows = [r for r in all_nodes if word in (r["text"] + r["desc"]).lower() and head["y"] + 30 < r["y"] < end
                        and r["text"].lower() != query]
                if rows:
                    # The first rows that start a song (the playing song changes); a second try on the next row.
                    for row in rows[:2]:
                        print(f"  [{query}] tapped: {(row['text'] or row['desc'])[:60]}")
                        sh(f"input tap {row['x']} {row['y']}")
                        for _ in range(8):
                            time.sleep(1)
                            if now_title() and now_title() != before:
                                return True
                    print(f"  [{query}] nothing started; now={now_title()}")
                    return True
                if swipes < 3:
                    swipe_up()
                    swipes += 1
            print(f"  [{query}] no song row; on screen: " + " | ".join(
                (r["text"] or r["desc"])[:30] for r in nodes(dump()) if (r["text"] or r["desc"]))[:900])
            return False
        return go
    def radio_kind(kind, word):
        # The radio of the tapped song: its log line names the song and its singers.
        def check():
            seen = []
            for _ in range(14):
                seen = [l.split("radio:", 1)[1].strip() for l in adb("logcat", "-d").splitlines()
                        if re.search(r"\sSangeet\s*:\s*radio:", l)]
                for line in reversed(seen):
                    m = re.search(r"(\d+) songs after '(.*)' by (.*) \((\S+)\): (\d+) the same kind", line)
                    if m and word in (m.group(2) + " " + m.group(3)).lower():
                        n, got, same = int(m.group(1)), m.group(4), int(m.group(5))
                        return got == kind and n >= 5 and same >= min(8, n), f"after '{m.group(2)}' ({got}): {same} of {n} the same kind"
                time.sleep(3)
            return False, f"no radio for '{word}' after 42 s; radio lines: {seen[-3:]}; now={now_title()}"
        return check
    def with_reco(check):
        # The radio also asks JioSaavn for similar songs (reco.getreco); that answer must not be empty.
        def both():
            ok, note = check()
            got = [int(m.group(1)) for m in re.finditer(r"\sSangeet\s*:\s*reco: (\d+) similar songs", adb("logcat", "-d"))]
            return ok and bool(got) and max(got) > 0, f"{note}; JioSaavn similar songs: {got[-6:]}"
        return both
    step("Search: a Bollywood song brings Hindi songs next", search_and_play("kesariya arijit", "kesariya"), with_reco(radio_kind("hindi", "kesariya")))
    step("Search: a Pahadi song brings Pahadi songs next", search_and_play("narendra singh negi", "negi"), radio_kind("pahadi", "negi"))

    def lyric_line():
        # A line from the middle of "Tujhe Dekha To" (not its name).
        to_top()
        tap("Clear", wait=1)
        n = find("What do you want to listen to?", contains=True)
        if not n:
            return False
        sh(f"input tap {n['x']} {n['y']}")
        time.sleep(1)
        sh("input text 'pyaar%shota%shai%sdeewana%ssanam'")
        sh("input keyevent KEYCODE_ENTER")
        time.sleep(15)
        return True
    if step("Search: by a line of the lyrics", lyric_line, lambda: (alive(), "searched")):
        # Genius (the lyrics search) can be blocked from CI servers, so this is only reported.
        hit = find("Songs with these lyrics", contains=True, scroll=2)
        print(("✅" if hit else "⚠️") + " lyrics search section " + ("shown" if hit else "not shown (Genius may be blocked here)"))
    step("Search: voice search button", lambda: (to_top(), tap("Voice search", wait=3))[1],
         lambda: (alive(), "opens the speech prompt or says it isn't available"))
    back()
    back()

    # ---------------------------------------------------------------- Library
    def wrapped_button():
        fresh()
        go_tab("Your Library")
        if not tap("Your Stats", scroll=3, wait=4):
            return False
        # The Wrapped button shows once there is at least a minute of listening.
        ok = find("Share my Wrapped", contains=True, scroll=1) is not None or find("No stats yet", contains=True) is not None
        back()
        return ok
    step("Library: Your Stats has Share my Wrapped", wrapped_button)
    def blend_dialog():
        fresh()
        go_tab("Your Library")
        if not tap("Blend with a friend", scroll=3, wait=2):
            return False
        ok = find("Send link") is not None
        tap("Cancel", wait=1)
        return ok
    step("Library: Blend with a friend", blend_dialog)
    # Up to 7 ✨ mixes (Oct 27) sit before Recently played, Live radio and Listen together: room to scroll.
    for label in ["Online Library", "Live radio", "Your Stats", "Liked Songs", "Downloads", "On this phone"]:
        fresh()
        go_tab("Your Library")
        step(f"Library: {label}", open_and_back(label, scroll=6, wait=5))
    def together_room():
        fresh()
        go_tab("Your Library")
        if not tap("Listen together", scroll=6, wait=2) or not tap("Start a room", wait=2):
            return False
        ok = find("Room code") is not None and find("Invite friends") is not None
        tap("Leave", wait=1)
        back()
        return ok
    step("Library: Listen together (start a room, leave)", together_room)
    fresh()
    go_tab("Your Library")
    step("Library: Import playlist", open_and_back("Import playlist"))
    step("Library: New playlist", lambda: tap("New playlist", wait=2) and (back() or True))
    step("Library: Online Library → playlist", lambda: tap("Online Library", scroll=3, wait=8)
         and sh(f"input tap {screen()[0] // 2} {screen()[1] // 2}") is not None and time.sleep(6) is None and (back(2) or True))

    # ---------------------------------------------------------------- Now Playing
    fresh(play=True)
    step("Now Playing: open", open_now_playing, lambda: (find("Speed") is not None or find("Queue") is not None, "player screen"))
    step("Now Playing: Shuffle on/off", lambda: tap("Shuffle", wait=1) and tap("Shuffle", wait=1))
    # Song | Video: YouTube often refuses the CI's address, so the video may not come; the screen must stay fine.
    step("Now Playing: Video, then Song", lambda: tap("Video", wait=10) and (tap("Song", wait=2) or True),
         lambda: (find("Song") is not None and find("Video") is not None, "switch still there"))

    def speed_125():
        if not tap("Speed", wait=2):
            return False
        if not tap("1.25x", wait=1):
            return False
        return tap("Apply", wait=2)
    def speed_is(v):
        for _ in range(12):
            if f"speed={v}" in media():
                return True
            time.sleep(1)
        return False
    step("Now Playing: speed 1.25x", speed_125, lambda: (speed_is("1.25"), "player speed is 1.25"))
    step("Now Playing: speed back to 1x", lambda: tap("Speed", wait=2) and tap("1x", wait=1) and tap("Apply", wait=2),
         lambda: (speed_is("1.0"), "player speed is 1.0"))
    step("Now Playing: Sleep timer", lambda: tap("Sleep timer", wait=2) and (back() or True))
    step("Now Playing: Queue", lambda: tap("Queue", scroll=2, wait=2) and (back() or True))

    # Report #55: long-press a song in the queue and drag it down one place.
    def queue_titles():
        ns = [n for n in nodes(dump()) if n["h"] > 0]
        out = []
        for hd in (n for n in ns if n["desc"] == "Hold and drag to move"):
            row = [n for n in ns if n["text"] and n["x"] < hd["x"] and abs(n["y"] - hd["y"]) < hd["h"] * 1.3]
            if row:
                top = min(row, key=lambda n: n["y"])
                out.append((top["text"], top["x"], hd["y"]))
        return out
    moved = {}
    def drag_in_queue():
        if not tap("Queue", scroll=2, wait=2):
            return False
        rows = queue_titles()
        if len(rows) < 3:
            # Not enough songs yet: a radio fills the queue.
            back()
            if tap("Options", wait=2):
                tap("Start radio", scroll=2, wait=12)
            if not tap("Queue", scroll=2, wait=2):
                return False
            rows = queue_titles()
        if len(rows) < 3:
            back()
            return False
        title, x, y = rows[1]
        gap = rows[2][2] - y
        moved["title"], moved["before"] = title, [r[0] for r in rows]
        sh(f"input motionevent DOWN {x} {y}")
        time.sleep(1.2)
        for k in range(1, 9):
            sh(f"input motionevent MOVE {x} {y + int(gap * 1.4 * k / 8)}")
        sh(f"input motionevent UP {x} {y + int(gap * 1.4)}")
        time.sleep(3)
        # Close and open the queue again: the player's own queue must have the new order.
        back()
        tap("Queue", scroll=2, wait=2)
        moved["after"] = [r[0] for r in queue_titles()]
        back()
        return True
    step("Now Playing: hold and drag a song in the queue", drag_in_queue,
         lambda: (moved["title"] in moved["after"] and moved["after"].index(moved["title"]) > moved["before"].index(moved["title"]),
                  f"'{moved['title']}': {moved['before'][:4]} → {moved['after'][:4]}"))
    step("Now Playing: Car mode", lambda: tap("Car mode", wait=2),
         lambda: (find("Close car mode") is not None and find("Play/Pause") is not None, "big buttons shown"))
    tap("Close car mode", wait=2)
    step("Now Playing: Pause", lambda: tap("Play/Pause", wait=2) or tap("Pause", contains=True, wait=2),
         lambda: (not playing(), "paused"))
    step("Now Playing: Play", lambda: tap("Play/Pause", wait=4) or tap("Play", wait=4), lambda: (playing(), "playing again"))
    before = now_title()
    step("Now Playing: Next", lambda: tap("Next", wait=10), lambda: (now_title() != before, f"{before} → {now_title()}"))
    step("Now Playing: Previous", lambda: tap("Previous", wait=4) and tap("Previous", wait=8), lambda: (bool(now_title()), f"now: {now_title()}"))

    # Song options (3 dots), from a fresh Now Playing screen
    fresh(play=True)
    open_now_playing()
    def menu(item, then_back=True, wait=2):
        def act():
            if not (tap("Options", wait=2) or tap("More", wait=2)):
                return False
            if not tap(item, scroll=2, wait=wait):
                back()
                return False
            if then_back:
                back()
            return True
        return act
    def download():
        adb("logcat", "-c")
        if not menu("Download", then_back=False)():
            return False
        for _ in range(60):
            log = adb("logcat", "-d")
            if "download done:" in log or "download skipped, same song already downloaded" in log:
                return True
            time.sleep(2)
        return True
    def download_check():
        log = adb("logcat", "-d")
        m = re.search(r"download done: .*", log)
        if m:
            return True, m.group(0)
        # The emulator keeps its downloads between runs: when the search finds another copy of a song already
        # downloaded (same title and singer), the app rightly doesn't download it twice (Oct 12, run 38250751028).
        m = re.search(r"download skipped, same song already downloaded: .*", log)
        if m:
            return True, m.group(0)
        # Explain why: the worker's log lines and what the menu showed.
        # Only the app's own lines and WorkManager's (Android's Bluetooth service also logs "com.sangeet.player"
        # every 3 s, which used to push the useful lines out).
        why = [l for l in log.splitlines() if re.search(r"\s[VDIWEF] (Sangeet|DownloadWorker)\s*:", l)][-14:]
        why += [l for l in log.splitlines() if re.search(r"\s[VDIWEF] WM-\S+\s*:", l) and "DownloadWorker" in l][-6:]
        return False, "not finished in 2 min; now playing: " + now_title() + "\n" + "\n".join(why)
    step("Song menu: Download", download, download_check)

    # Set as ringtone: the part is cut from the (downloaded) song, saved in Ringtones/Sangeet and set.
    def ringtone():
        sh(f"appops set {PKG} WRITE_SETTINGS allow")
        before = sh("settings get system ringtone").strip()
        if not (tap("Options", wait=2) or tap("More", wait=2)):
            return False
        if not tap("Set as ringtone", scroll=2, wait=3):
            back()
            return False
        for _ in range(45):  # getting the song
            if find("Listen") or find("Allow") or find("Couldn", contains=True):
                break
            time.sleep(2)
        tap("Listen", wait=4)
        tap("Stop", wait=1)
        if not tap("Set", wait=2):
            back()
            return False
        for _ in range(30):
            if sh("settings get system ringtone").strip() != before:
                break
            time.sleep(1)
        if find("Allow") or find("Set as ringtone"):
            back()
        return True
    def ringtone_set():
        now = sh("settings get system ringtone").strip()
        files = sh("ls /sdcard/Ringtones/Sangeet/ 2>/dev/null").strip()
        why = [l for l in adb("logcat", "-d").splitlines() if re.search(r"\sSangeet\s*:.*ringtone", l)][-6:]
        return "media" in now and bool(files), f"ringtone: {now}; file: {files}\n" + "\n".join(why)
    step("Song menu: Set as ringtone", ringtone, ringtone_set)
    for item in ["Like", "Play next", "Add to queue", "Add to playlist", "Start radio", "Share"]:
        step(f"Song menu: {item}", menu(item, then_back=item in ("Add to playlist", "Share")))
    step("Song menu: Go to artist", menu("Go to artist", wait=6))

    back(2)

    # Report #55: a song isn't added to a playlist twice, and an own playlist can be sorted.
    fresh(play=True)
    open_now_playing()
    def add_twice():
        if not menu("Add to playlist", then_back=False)():
            return False
        if not tap("New playlist", wait=2):
            back()
            return False
        tap("Name", wait=1)
        sh("input text Walk55")
        time.sleep(1)
        if not tap("Create", wait=3):
            back()
            return False
        adb("logcat", "-c")
        if not menu("Add to playlist", then_back=False)():
            return False
        if not tap("Walk55", wait=3):
            back()
            return False
        return True
    def added_once():
        log = [l for l in adb("logcat", "-d").splitlines() if "playlist add:" in l]
        return any("added 0 of 1" in l for l in log), "\n".join(log[-3:]) or "no log line"
    step("Song menu: Add to playlist twice: added once", add_twice, added_once)
    def sort_title():
        # The song menu and Now Playing are still open: go back until the tabs show.
        for _ in range(3):
            if find("Your Library"):
                break
            back()
        go_tab("Your Library")
        if not tap("Walk55", scroll=3, wait=3):
            seen = sorted({n["text"] for n in nodes(dump()) if n["text"]})
            print("sort: playlist Walk55 not found; on screen: " + ", ".join(seen[:40]))
            return False
        for label, contains in (("Options", False), ("Sort by", True), ("Title", False)):
            if not tap(label, contains=contains, wait=2):
                seen = sorted({n["text"] or n["desc"] for n in nodes(dump()) if n["text"] or n["desc"]})
                print(f"sort: '{label}' not found; on screen: " + ", ".join(seen[:40]))
                back()
                return False
        return True
    def sorted_title():
        tap("Options", wait=2)
        ok = find("Sort by: Title") is not None
        back()
        return ok, "menu says Sort by: Title" if ok else "sort not kept"
    step("Playlist: Sort by Title", sort_title, sorted_title)

    # Owner, Dec 16: share a playlist as a link (Share → Copy link), then open that link in the app (Play, Save).
    shared = {}
    def share_playlist():
        if not tap("Share playlist", wait=2):
            return False
        for _ in range(8):  # "Making the link…" first
            if find("Copy link"):
                break
            time.sleep(2)
        return tap("Copy link", wait=2)
    def link_made():
        lines = [l for l in adb("logcat", "-d").splitlines() if "playlist share" in l]
        m = next((re.search(r"short link (\S+#pl=[\w-]+)", l) for l in lines if "short link" in l), None)
        shared["link"] = m.group(1) if m else ""
        return any("link copied" in l for l in lines), "\n".join(lines[-3:]) or "no log line"
    step("Playlist: Share → Copy link", share_playlist, link_made)
    def open_shared():
        if not shared.get("link"):
            print("shared link: no short link in the log (store not reachable?)")
            return False
        sh(f"am start -W -a android.intent.action.VIEW -d '{shared['link']}' {PKG}")
        time.sleep(8)
        return True
    def shared_opened():
        lines = [l for l in adb("logcat", "-d").splitlines() if "playlist link" in l]
        page = find("Shared playlist", contains=True)
        return page is not None and any("songs" in l for l in lines), f"{(page or {}).get('text') or 'no page'}; " + "\n".join(lines[-2:])
    step("Shared playlist link opens in the app", open_shared, shared_opened)
    def saved_shared():
        lines = [l for l in adb("logcat", "-d").splitlines() if "playlist link: saved" in l]
        return bool(lines), "\n".join(lines[-1:]) or "no log line"
    step("Shared playlist: Save to your playlists", lambda: tap("Save to your playlists", wait=3), saved_shared)
    back()

    # Owner, Dec 16: a playlist out to other apps (a YouTube playlist link, the song list for Spotify / Apple Music via
    # TuneMyMusic, a CSV file).
    def walk55_share():
        relaunch()
        go_tab("Your Library")
        if not tap("Walk55", scroll=3, wait=3) or not tap("Share playlist", wait=3):
            return False
        return find("Export to other apps") is not None or (swipe_up() or True) and find("Export to other apps") is not None
    def export_youtube():
        if not walk55_share() or not tap("YouTube playlist", wait=2):
            return False
        for _ in range(45):
            if any("export: YouTube" in l for l in adb("logcat", "-d").splitlines()):
                break
            time.sleep(2)
        line = next((l for l in adb("logcat", "-d").splitlines() if "export: YouTube" in l), "")
        print("youtube export: " + (line or "no log line"))
        back()
        return " 0 of " not in line and bool(line)  # YouTube search is often blocked on CI: then a warning
    def youtube_link():
        line = next((l for l in adb("logcat", "-d").splitlines() if "export: YouTube" in l), "")
        return "watch_videos?video_ids=" in line, line[line.find("export:"):][:200]
    step("Export: YouTube playlist", export_youtube, youtube_link)
    def watch_videos_works():
        # The link format itself, checked from the runner: YouTube should answer with a redirect to a playlist.
        import urllib.request
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, *a, **k):
                return None
        try:
            urllib.request.build_opener(NoRedirect).open(
                urllib.request.Request("https://www.youtube.com/watch_videos?video_ids=BddP6PYo2gs,kJQP7kiw5Fk",
                                       headers={"User-Agent": "Mozilla/5.0"}), timeout=20)
            print("watch_videos: no redirect")
            return False
        except urllib.error.HTTPError as e:
            where = e.headers.get("Location", "")
            print(f"watch_videos: HTTP {e.code} → {where[:160]}")
            return "list=" in where
        except Exception as e:  # noqa: BLE001
            print(f"watch_videos: {e}")
            return False
    step("Export: YouTube link format makes a playlist (from the runner)", watch_videos_works)
    def export_list():
        return walk55_share() and tap("Spotify, Apple Music & others", wait=4)
    def list_copied():
        line = next((l for l in adb("logcat", "-d").splitlines() if "export: song list copied" in l), "")
        return bool(line), line[line.find("export:"):] or "no log line"
    step("Export: song list for Spotify & others", export_list, list_copied)
    back()
    def export_csv():
        return walk55_share() and tap("Song list file (CSV)", wait=4)
    def csv_made():
        line = next((l for l in adb("logcat", "-d").splitlines() if "export: csv" in l), "")
        return "Walk55" in line, line[line.find("export:"):] or "no log line"
    step("Export: song list file (CSV)", export_csv, csv_made)
    back()

    # Download status screen: the downloaded song must be listed there.
    fresh()
    go_tab("Your Library")
    # The top line ("2 saved • 1 in progress") is always on screen; the "Saved on this phone" list can be below
    # the fold when songs are still downloading or failed above it (main run 184 failed on that, Oct 10).
    def saved_listed():
        top = find(" saved", contains=True)
        m = re.search(r"(\d+) saved", (top or {}).get("text") or "")
        if m and int(m.group(1)) > 0:
            return True, top["text"]
        return find("Saved on this phone", contains=True) is not None, (top or {}).get("text") or "no saved count"
    # Main's runs of Oct 27 found no saved line: the Downloads tile was the last row on screen, under the floating
    # tab bar and mini player, so the tap hit those and Library stayed. Bring the tile up first; tap again if needed.
    def open_downloads():
        _, h = screen()
        for attempt in range(2):
            tile = find("Downloads", scroll=3)
            if tile and tile["y"] > h * 0.7:
                w, _ = screen()
                sh(f"input swipe {w // 2} {int(h * 0.6)} {w // 2} {int(h * 0.35)} 500")
                time.sleep(2)
                tile = find("Downloads")
            if not tile:
                return False
            sh(f"input tap {tile['x']} {tile['y']}")
            time.sleep(4)
            for _ in range(6):
                if find(" saved", contains=True) or find("Saved on this phone", contains=True):
                    return True
                time.sleep(2)
            seen = sorted({n["text"] or n["desc"] for n in nodes(dump()) if n["text"] or n["desc"]})
            print(f"downloads: no saved line (try {attempt + 1}, tile at y={tile['y']} of {h}); on screen: " + ", ".join(seen[:40]))
        return True
    step("Downloads screen: open", open_downloads, saved_listed)
    def play_downloads():
        adb("logcat", "-c")
        return tap("Play downloads", wait=6)
    def downloads_shuffled():
        on = re.search(r"play: \d+ songs, shuffle on", adb("logcat", "-d")) is not None
        return playing() and on, f"playing: {now_title()}, shuffle {'on' if on else 'OFF'}"
    # Dec 12 (owner): downloads play with Shuffle on.
    step("Downloads screen: play downloads (shuffle on)", play_downloads, downloads_shuffled)
    back()

    # Report #41: the internet goes away during a song. The app waits on that song (30 s) instead of skipping
    # ahead, and plays it when the internet is back.
    def net(on):
        for what in ("wifi", "data"):
            sh(f"svc {what} {'enable' if on else 'disable'}")
    lost = {}
    def no_internet():
        fresh(play=True)
        time.sleep(4)
        try:
            net(False)
            time.sleep(3)
            sh("input keyevent KEYCODE_MEDIA_NEXT")
            time.sleep(3)
            lost["at"] = now_title()
            time.sleep(10)
            lost["after"] = now_title()
            # Report #69: while it waits, the music keeps its notification (a foreground service), so a phone like
            # the LAVA doesn't end the app.
            svc = sh(f"dumpsys activity services {PKG}")
            lost["fg"] = "isForeground=true" in svc
        finally:
            net(True)
        for _ in range(30):
            if playing():
                break
            time.sleep(2)
        lost["back"] = now_title()
        return True
    def stayed():
        log = [l for l in adb("logcat", "-d").splitlines() if "internet" in l and re.search(r"\sSangeet\s*:", l)][-4:]
        good = bool(lost.get("at")) and lost.get("at") == lost.get("after") == lost.get("back") and playing() and lost.get("fg")
        return good, (f"offline: {lost.get('at')} → {lost.get('after')} (foreground service: {lost.get('fg')}); "
                      f"back online: {lost.get('back')}, playing={playing()}\n" + "\n".join(log))
    step("No internet during a song: waits on it, then plays", no_internet, stayed)

    # Report #69: the phone ends the app while it plays (the LAVA's PriScreenOffKiller: a plain kill, no goodbye).
    # The next open shows the same song at the same place, paused, and Play goes on from there. The headset's play
    # button does the same without opening the app (MediaButtonReceiver → onPlaybackResumption).
    def kill_app():
        pid = sh(f"pidof {PKG}").strip().split()
        if not pid:
            return False
        sh(f"su 0 kill -9 {pid[0]}")
        time.sleep(2)
        if pid[0] in sh(f"pidof {PKG}").split():  # no su on this image: adb root
            adb("root")
            time.sleep(3)
            adb("wait-for-device")
            sh(f"kill -9 {pid[0]}")
            time.sleep(2)
        return pid[0] not in sh(f"pidof {PKG}").split()
    def mark(m):
        sh(f"log -t SangeetWalk {m}")
    def lines_after(m, word):
        out = adb("logcat", "-d").splitlines()
        at = max([i for i, l in enumerate(out) if m in l and "SangeetWalk" in l] or [0])
        return [l for l in out[at:] if word in l]
    gone = {}
    def end_while_playing():
        fresh(play=True)
        time.sleep(15)
        gone["title"] = now_title()
        gone["playing"] = playing()
        sh("input keyevent KEYCODE_HOME")
        time.sleep(2)
        mark("reopen-69")  # before the kill: Android may start the playback service again by itself right after it
        gone["killed"] = kill_app()
        time.sleep(2)
        sh(f"am start -W -n {PKG}/.MainActivity")
        time.sleep(8)
        return True
    def came_back():
        restored = lines_after("reopen-69", "queue: restored")
        m = re.search(r"at (\d+) s", restored[-1]) if restored else None
        place = int(m.group(1)) if m else -1
        same = bool(gone.get("title")) and now_title() == gone.get("title")
        good = gone.get("playing") and gone.get("killed") and same and place >= 6 and not playing()
        return good, (f"before: '{gone.get('title')}' (playing {gone.get('playing')}, killed {gone.get('killed')}); "
                      f"after: '{now_title()}', paused {not playing()}; " + (restored[-1].split(': ', 1)[-1] if restored else "no 'queue: restored' line"))
    step("Phone ends the app while playing: the song comes back at its place", end_while_playing, came_back)
    def play_on():
        sh("input keyevent KEYCODE_MEDIA_PLAY")
        return True
    step("After that, Play goes on with the same song", play_on,
         lambda: (playing_soon(30) and now_title() == gone.get("title"), f"playing: {playing()}, '{now_title()}'"))
    def headset_after_end():
        time.sleep(8)
        sh("input keyevent KEYCODE_HOME")
        time.sleep(2)
        mark("headset-69")
        gone["killed2"] = kill_app()
        time.sleep(3)
        sh("input keyevent KEYCODE_MEDIA_PLAY")
        return True
    def headset_played():
        ok = playing_soon(30)
        log = lines_after("headset-69", "queue: re")
        return (bool(gone.get("killed2")) and ok and now_title() == gone.get("title"),
                f"killed {gone.get('killed2')}, playing {ok}, '{now_title()}'; " + (log[-1].split(': ', 1)[-1] if log else "no queue line"))
    step("Headset play button after the app was ended: the music goes on", headset_after_end, headset_played)
    sh("input keyevent KEYCODE_MEDIA_PAUSE")

    # ---------------------------------------------------------------- tabs: tapping a tab goes to its own screen
    fresh()
    def home_from_settings():
        go_tab("Home")
        if not tap("Settings", wait=3):
            return False
        return go_tab("Home")
    step("Tab: Home from inside Settings goes back to Home", home_from_settings,
         lambda: (find("Good ", contains=True) is not None and find("Audio quality", contains=True) is None, "Home screen shown"))

    def languages_from_home():
        go_tab("Home")
        return tap("Song languages", wait=3)
    def languages_shown():
        ok = find("Haryanvi", contains=True, scroll=1) is not None
        if not ok:
            print("[languages] on screen: " + ", ".join(sorted({n["text"] or n["desc"] for n in nodes(dump()) if n["text"] or n["desc"]})[:40]))
            with open("out/languages.png", "wb") as f:
                subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=f)
        return ok, "language chips shown"
    step("Home: Song languages (outside Music sources)", languages_from_home, languages_shown)
    tap("Done", wait=3)

    # ---------------------------------------------------------------- Settings
    fresh()
    go_tab("Home")
    step("Settings: open", lambda: tap("Settings", wait=3))
    for label in ["Normalize volume", "Skip silence", "Hook preview in For You", "Resume on headphones", "Smart downloads",
                  "Autoplay", "Auto playlists", "Fetch lyrics automatically", "Offline mode", "Download on Wi-Fi only",
                  "New song alerts", "Song of the day", "Free online AI", "Update automatically"]:
        far = label in ("Free online AI", "Update automatically")  # further down (AI DJ, App update)
        step(f"Settings switch: {label}", toggle_twice(label, 14 if far else 8))
        for _ in range(6 if far else 2):
            swipe_down()  # back to the top for the next search
    def phone_copy():
        out = sh("content query --uri content://media/external/audio/media --projection _display_name:relative_path:artist")
        hits = [l for l in out.splitlines() if "Music/Sangeet" in l]
        if not hits:
            return False, "nothing in Music/Sangeet"
        # Nov 5: an .m4a copy carries the song's name, singer and cover (iTunes tags), so other apps show them.
        tagged = []
        for name in [l.strip() for l in sh("ls /sdcard/Music/Sangeet").splitlines() if l.strip().endswith(".m4a")][:3]:
            subprocess.run(["adb", "pull", f"/sdcard/Music/Sangeet/{name}", "/tmp/phone-copy.m4a"], capture_output=True)
            try:
                data = open("/tmp/phone-copy.m4a", "rb").read()
            except OSError:
                continue
            i = data.find(b"covr")
            tagged.append((name, b"\xa9ART" in data, i > 0 and b"\xff\xd8\xff" in data[i:i + 40]))
        good = any(art and cov for _, art, cov in tagged)
        return good, f"{len(hits)} copies; {hits[0].strip()[:90]}; tags (singer, cover): {[(n[:30], a, c) for n, a, c in tagged]}"
    step("Settings: Save downloads to phone storage", lambda: tap("Save downloads to phone storage", scroll=10, wait=6), phone_copy)
    step("Settings: Save downloads to phone storage (off again)", lambda: tap("Save downloads to phone storage", wait=2))
    swipe_down()
    swipe_down()
    def wrong_password():
        if not tap("Music sources", scroll=10, wait=3):
            return False
        n = find("Password")
        if not n:
            return False
        sh(f"input tap {n['x']} {n['y']}")
        sh("input text 1111")
        time.sleep(1)
        tap("Unlock", wait=4)
        return True
    step("Settings: Music sources is locked (wrong password refused)", wrong_password,
         lambda: (find("Wrong password") is not None, "wrong password refused"))
    back(2)

    def to_top():
        # Settings is long (song languages at the top): scroll all the way up before looking.
        for _ in range(6):
            swipe_down()
    to_top()
    for label in ["Theme", "Equalizer & Bass boost", "Alarm", "Open AI DJ", "Sync with another phone"]:
        step(f"Settings: {label}", open_and_back(label, scroll=10, wait=3))
        to_top()
    step("Settings: Move library to another phone", open_and_back("Move library to another phone", scroll=10, wait=4))
    def report_form():
        if not tap("Report a problem", scroll=10, wait=3):
            return False
        n = find("What went wrong?", contains=True)
        if not n:
            return False
        sh(f"input tap {n['x']} {n['y']}")
        sh("input text test")
        time.sleep(1)
        return True
    step("Settings: Report a problem (in-app form, not sent)", report_form,
         lambda: (find("WhatsApp", contains=True) is not None, "form with send buttons"))
    back(2)
    back(2)

    # ---------------------------------------------------------------- report #57: favourite singers
    # Pick a singer in Settings → Favourite singers; Home's "Your singers" plays all their songs (chosen languages).
    fresh()
    go_tab("Home")
    def pick_singer():
        if not tap("Settings", wait=3):
            return False
        if not tap("Favourite singers", scroll=4, wait=3):
            back()
            return False
        if not tap("Arijit Singh", scroll=3, wait=2):
            back(2)
            return False
        back()
        time.sleep(1)
        return True
    step("Settings: pick a favourite singer", pick_singer,
         lambda: (find("Arijit Singh", contains=True, scroll=3) is not None, "Settings lists Arijit Singh"))
    def singers_row():
        go_tab("Home")
        head = find("Your singers", scroll=4)
        if not head:
            return None
        w, h = screen()
        if head["y"] > h * 0.5:  # keep the row above the floating tab bar
            sh(f"input swipe {w // 2} {int(h * 0.6)} {w // 2} {int(h * 0.3)} 500")
            time.sleep(2)
            head = find("Your singers") or head
        return head
    # Report #69: a singer opens their page (all their songs, like a playlist); Play starts them.
    def open_singer():
        back()
        head = singers_row()
        if not head:
            return False
        tiles = [n for n in nodes(dump()) if n["text"] == "Arijit Singh" and head["y"] < n["y"] < head["y"] + 700]
        if not tiles:
            return False
        sh(f"input tap {tiles[0]['x']} {tiles[0]['y']}")
        for _ in range(30):
            if "singer page:" in adb("logcat", "-d"):
                break
            time.sleep(2)
        time.sleep(3)
        return True
    def singer_page():
        log = [l for l in adb("logcat", "-d").splitlines() if "singer page:" in l]
        m = re.search(r"singer page: (\d+) songs by", log[-1]) if log else None
        n = int(m.group(1)) if m else 0
        header = find("Singer •", contains=True)
        # Report #89: originals only.
        remix = [x["text"] for x in nodes(dump()) if re.search(r"(?i)remix|lo-?fi|slowed|mash ?up", x["text"])]
        return n >= 40 and header is not None and not remix, \
            (log[-1].split(": ", 1)[-1] if log else "no log line") + f"; header: {(header or {}).get('text')}; remixes: {remix[:3]}"
    step("Home: Your singers → the singer's page", open_singer, singer_page)
    step("Singer page: Play plays their songs", lambda: tap("Play", wait=8), lambda: (playing(), f"playing: {now_title()}"))
    def all_singers():
        back()
        head = singers_row()
        if not head:
            return False
        more = [n for n in nodes(dump()) if n["text"] == "See all" and abs(n["y"] - head["y"]) < 80]
        if not more:
            return False
        sh(f"input tap {more[0]['x']} {more[0]['y']}")
        time.sleep(4)
        return True
    step("Home: Your singers → See all", all_singers,
         lambda: (find("Edit singers") is not None and find("Arijit Singh") is not None, "the page lists Arijit Singh"))
    back()

    # Oct 27: Spotify / YouTube Music style mixes. Home's refresh builds them; the log lists each mix and its songs.
    def refresh_mixes():
        go_tab("Home")
        for _ in range(6):  # the singer steps left Home scrolled down; Refresh is in the top bar
            swipe_down()
            time.sleep(0.5)
        adb("logcat", "-c")
        if not tap("Refresh", wait=2):
            return False
        for _ in range(45):
            if re.search(r"Sangeet\s*:\s*mixes:", adb("logcat", "-d")):
                break
            time.sleep(2)
        return True
    def mixes_built():
        lines = [l.split("mixes:", 1)[1].strip() for l in adb("logcat", "-d").splitlines() if re.search(r"Sangeet\s*:\s*mixes:", l)]
        if not lines:
            return False, "no 'mixes:' line after 90 s"
        ids = dict(re.findall(r"(\w+):(\d+)", lines[-1].split(";")[0]))
        ok = len(ids) >= 3 and "supermix" in ids and any(k.startswith(("daily", "discover")) for k in ids)
        return ok, lines[-1][:400]
    step("Home: Made for you mixes (Supermix, Daily Mix…)", refresh_mixes, mixes_built)
    def open_supermix():
        if not tap("My Supermix", scroll=4, wait=4):
            return False
        return True
    def supermix_page():
        head = find(" songs", contains=True)
        m = re.search(r"(\d+) songs", (head or {}).get("text", ""))
        return bool(m) and int(m.group(1)) >= 10, (head or {}).get("text", "no header")
    step("Home: open My Supermix", open_supermix, supermix_page)
    # Dec 11 (owner): "Download all" on a 369-song playlist started every song at once, each stuck at a few
    # percent. Now only a few run at a time and the rest wait their turn.
    def download_mix():
        adb("logcat", "-c")
        if not tap("Download all", wait=2):
            return False
        time.sleep(25)
        return True
    def few_at_once():
        counts = [int(n) for n in re.findall(r"download start: .*?\((\d+) at once\)", adb("logcat", "-d"))]
        if not counts:
            return False, "no 'download start' line after 25 s"
        return max(counts) <= 5, f"{len(counts)} started, at most {max(counts)} at once"
    step("Supermix: Download all runs a few at a time", download_mix, few_at_once)
    # Dec 12 (LAVA tester): songs stayed "Waiting". One queue job now downloads them, also with the app closed.
    def leave_app():
        sh("input keyevent KEYCODE_HOME")
        time.sleep(75)
        sh(f"am start -W -n {PKG}/.MainActivity")
        time.sleep(3)
        return True
    def went_on():
        log = adb("logcat", "-d")
        done = len(re.findall(r"Sangeet\s*:\s*download done:", log))
        started = len(re.findall(r"Sangeet\s*:\s*download start:", log))
        return done >= 2, f"with the app closed for 75 s: {started} started, {done} done"
    step("Downloads go on with the app closed", leave_app, went_on)
    # Dec 12 (owner): cancelling a download asks first. Keep → still downloading; Cancel all → nothing in progress.
    def cancel_asks():
        if not go_tab("Your Library") or not open_downloads():
            return False
        if not tap("Cancel download", wait=2):
            return False
        asked = any(find(t) for t in ("Cancel download?", "Remove from downloads?"))
        tap("Keep", wait=2)
        kept = find("Cancel download") is not None
        if not tap("Cancel all", wait=2):
            # Fewer than 2 in progress (the queue is fast): cancel the one row and confirm instead.
            tap("Cancel download", wait=2)
            b = [n for n in nodes(dump()) if n["text"] in ("Cancel download", "Remove")]
            if b:
                n = max(b, key=lambda n: n["y"])  # the dialog's button
                sh(f"input tap {n['x']} {n['y']}")
                time.sleep(3)
            gone = not any(find(t) for t in ("Cancel download?", "Remove from downloads?"))
            ok = asked and kept and bool(b) and gone
            cancel_result[:] = [ok, f"asked={asked}, kept={kept}, confirmed one={bool(b) and gone} (no Cancel all: < 2 in progress)"]
            return True
        asked_all = find("Cancel all downloads?") is not None
        b = [n for n in nodes(dump()) if n["text"] == "Cancel all"]
        if b:
            n = max(b, key=lambda n: n["y"])  # the dialog's button, below the page's one
            sh(f"input tap {n['x']} {n['y']}")
            time.sleep(4)
        top = find(" saved", contains=True)
        ok = asked and kept and asked_all and "in progress" not in (top or {}).get("text", "")
        cancel_result[:] = [ok, f"asked={asked}, kept={kept}, asked all={asked_all}, now: {(top or {}).get('text')}"]
        return True
    cancel_result = [False, "not run"]
    step("Downloads: cancelling asks first (Keep, Cancel all)", cancel_asks, lambda: tuple(cancel_result))
    # Back to the Supermix page for the volume step.
    go_tab("Home")
    open_supermix()
    # Dec 11 (owner): some songs quiet, some loud. "Normalize volume" (on by default) measures each song's loudness
    # and remembers the gain it needed; the log line comes when the song changes after 20 s of sound.
    def play_mix_and_next():
        adb("logcat", "-c")
        if not tap("Play", wait=2):
            return False
        time.sleep(35)
        sh("input keyevent KEYCODE_MEDIA_NEXT")
        time.sleep(6)
        return True
    def leveled():
        lines = [l.split("loudness:", 1)[1].strip() for l in adb("logcat", "-d").splitlines() if "Sangeet" in l and "loudness:" in l]
        if not lines:
            return False, "no 'loudness:' line after 35 s of a song and Next"
        return True, lines[-1][:200]
    step("Volume: songs are levelled (Normalize volume)", play_mix_and_next, leveled)
    back()

    # Owner, Dec 12: "update nhi ho rha click krne par". The "Sangeet update ready" notification now opens the app,
    # which shows the update dialog (here: up to date, or the newest release) instead of doing nothing.
    def open_update():
        sh(f"am start -W -a com.sangeet.player.INSTALL_UPDATE -n {PKG}/.MainActivity")
        for _ in range(10):
            time.sleep(2)
            if any(find(t, contains=True) for t in ("up to date", "New version available", "Update ready", "Update failed")):
                return True
        return True
    def update_dialog():
        texts = [n["text"] for n in nodes(dump()) if n["text"]]
        hit = [t for t in texts if any(w in t for w in ("up to date", "New version available", "Update ready", "Update failed"))]
        back()
        return bool(hit), f"dialog: {hit[:1]}"
    step("Update notification tap: opens the update dialog", open_update, update_dialog)

    # ---------------------------------------------------------------- themes: Liquid Glass on every page
    def shot(name):
        path = f"out/theme-{name}.png"
        with open(path, "wb") as f:
            subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=f)
        # Also into the log as a small JPEG (artifacts can't always be opened), between SHOT markers.
        # A screenshot problem never fails the walk.
        try:
            import base64
            import io
            try:
                from PIL import Image
            except ImportError:
                print(f"(screenshot {name} not logged: Pillow missing)")
                return True
            img = Image.open(path).convert("RGB")
            img.thumbnail((300, 700))
            buf = io.BytesIO()
            img.save(buf, "JPEG", quality=45)
            data = base64.b64encode(buf.getvalue()).decode()
            print(f"SHOT-BEGIN {name}")
            for i in range(0, len(data), 3000):
                print("SHOT " + data[i:i + 3000])
            print(f"SHOT-END {name}")
        except Exception as e:  # noqa: BLE001
            print(f"(screenshot {name} not logged: {e})")
        return True

    def on_screen():
        return ", ".join(sorted({n["text"] or n["desc"] for n in nodes(dump()) if n["text"] or n["desc"]})[:40])

    def set_theme(name):
        def act():
            go_tab("Home")
            for label, scroll in [("Settings", 0), ("Theme", 8), (name, 6)]:
                if not tap(label, scroll=scroll, wait=3):
                    print(f"[theme] '{label}' not found; on screen: {on_screen()}")
                    shot(f"missing-{label.replace(' ', '')}")
                    return False
            shot(f"picker-{name.replace(' ', '')}")
            back(2)
            return True
        return act

    fresh(play=True)
    step("Theme: choose Liquid Glass", set_theme("Liquid Glass"))
    for t in ["Home", "Search", "Your Library", "For You"]:
        step(f"Liquid Glass: {t} page", lambda t=t: go_tab(t) and shot(t.replace(" ", "")))
    step("Liquid Glass: Now Playing", lambda: open_now_playing() and shot("NowPlaying"))
    step("Liquid Glass: song menu sheet", lambda: tap("Options", wait=2) and shot("Sheet"))
    back()
    # Close Now Playing too (its down arrow), so the tabs are reachable again.
    if find("Close"):
        tap("Close", wait=2)
    # Light mode of Liquid Glass.
    def mode(name):
        def act():
            go_tab("Home")
            if not tap("Settings", wait=3) or not tap("Theme", scroll=8, wait=3) or not tap(name, scroll=6, wait=3):
                return False
            back(2)
            return True
        return act
    step("Liquid Glass: light mode", mode("Light"))
    # For You in a light theme: the status bar must be black there with light icons (reports #35, #38).
    for t in ["For You", "Home", "Search", "Your Library"]:
        step(f"Liquid Glass light: {t} page", lambda t=t: go_tab(t) and shot("light-" + t.replace(" ", "")))
    step("Liquid Glass light: Now Playing", lambda: open_now_playing() and shot("light-NowPlaying"))
    if find("Close"):
        tap("Close", wait=2)
    step("Liquid Glass: dark mode again", mode("Dark"))
    # Crystal: everything see-through over the playing song's cover (owner, Oct 10).
    step("Theme: choose Crystal", set_theme("Crystal"))
    for t in ["Home", "Your Library"]:
        step(f"Crystal: {t} page", lambda t=t: go_tab(t) and shot("crystal-" + t.replace(" ", "")))
    step("Crystal: Now Playing", lambda: open_now_playing() and shot("crystal-NowPlaying"))
    if find("Close"):
        tap("Close", wait=2)
    # Neon Glass: blue-violet glass with glowing violet tabs (owner, Oct 13, from an Instagram reel).
    step("Theme: choose Neon Glass", set_theme("Neon Glass"))
    for t in ["Home", "Search", "Your Library"]:
        step(f"Neon Glass: {t} page", lambda t=t: go_tab(t) and shot("neon-" + t.replace(" ", "")))
    step("Neon Glass: Now Playing", lambda: open_now_playing() and shot("neon-NowPlaying"))
    if find("Close"):
        tap("Close", wait=2)
    # Soft UI (Neumorphism, the owner's picture, Oct 30): soft raised cards and buttons on every page. Picking it
    # switches Dark to Light.
    step("Theme: choose Neumorphism", set_theme("Neumorphism"))
    for t in ["Home", "Search", "Your Library"]:
        step(f"Neumorphism: {t} page", lambda t=t: go_tab(t) and shot("soft-" + t.replace(" ", "")))
    step("Neumorphism: Now Playing", lambda: open_now_playing() and shot("soft-NowPlaying"))
    if find("Close"):
        tap("Close", wait=2)
    step("Neumorphism: Settings", lambda: go_tab("Home") and tap("Settings", wait=3) and shot("soft-Settings") and (back() or True))
    step("Neumorphism: dark mode", mode("Dark"))
    step("Neumorphism dark: Home page", lambda: go_tab("Home") and shot("soft-dark-Home"))
    # Classic Dark, AMOLED Black and Material You are gone (report #53): the app starts in Liquid Glass.
    step("Theme: no Classic Dark any more", lambda: True,
         lambda: (go_tab("Home") and tap("Settings", wait=3) and tap("Theme", scroll=8, wait=3) and find("Classic Dark", scroll=4) is None
                  and (back(2) or True), "Classic Dark not in the theme picker"))
    step("Theme: back to Liquid Glass", set_theme("Liquid Glass"))

    # ---------------------------------------------------------------- report
    print("\n================ UI walk report ================")
    for status, name, detail in results:
        print(f"{status} {name}" + (f" — {detail}" if detail else ""))
    ok = sum(1 for r in results if r[0] == "✅")
    warn = sum(1 for r in results if r[0] == "⚠️")
    bad = [r for r in results if r[0] == "❌"]
    print(f"\n{ok} worked, {warn} not found, {len(bad)} failed")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
