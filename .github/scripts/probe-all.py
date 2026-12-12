#!/usr/bin/env python3
"""One-off check: every outside API and link the apps use answers as expected. Prints one line each, no secrets."""
import base64, gzip, json, os, sys, time, urllib.parse, urllib.request, urllib.error

UA = {"User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36"}
results = []

def get(url, headers=None, data=None, method=None, timeout=25, raw=False):
    h = dict(UA); h.update(headers or {})
    req = urllib.request.Request(url, data=data, headers=h, method=method)
    t = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            body = r.read(60_000_000) if method != "HEAD" else b""
            return r.status, body, r.headers, time.time() - t
    except urllib.error.HTTPError as e:
        return e.code, e.read(2000), e.headers, time.time() - t
    except Exception as e:
        return 0, str(e).encode(), {}, time.time() - t

def check(name, fn):
    try:
        ok, note = fn()
    except Exception as e:
        ok, note = False, f"error {type(e).__name__}: {e}"[:200]
    results.append((ok, name, note))
    print(("OK   " if ok else "FAIL ") + name + " — " + str(note)[:220], flush=True)

def js(b):
    return json.loads(b.decode("utf-8", "replace"))

# ---------------------------------------------------------------- JioSaavn
def saavn(method, **p):
    q = {"__call": method, "_format": "json", "_marker": "0", "api_version": "4", "ctx": "web6dot0"}; q.update(p)
    s, b, _, t = get("https://www.jiosaavn.com/api.php?" + urllib.parse.urlencode(q), {"Cookie": "L=hindi"})
    return s, (js(b) if s == 200 and b[:1] in (b"{", b"[") else None), t

state = {}
def s_search():
    s, j, t = saavn("search.getResults", q="kesariya arijit", n="20", p="1")
    r = (j or {}).get("results") or []
    if r: state["song"] = r[0]
    return bool(r), f"HTTP {s}, {len(r)} songs, {t:.1f}s, first: {r[0].get('title') if r else '-'}"
def s_trending():
    s, j, t = saavn("content.getTrending", entity_type="song", entity_language="hindi")
    n = len(j) if isinstance(j, list) else len((j or {}).get("data") or [])
    return n > 0, f"HTTP {s}, {n} songs"
def s_reco():
    out, best = [], 0
    for sid in [state["song"]["id"], "aRZbUYD7", "3dRWYsos"]:
        for v in ("4", None):
            q = {"pid": sid}
            s, j, t = saavn("reco.getreco", **q) if v else (lambda r: (r[0], js(r[1]) if r[0] == 200 and r[1][:1] in (b"[", b"{") else None, r[3]))(get("https://www.jiosaavn.com/api.php?" + urllib.parse.urlencode({"__call": "reco.getreco", "_format": "json", "_marker": "0", "ctx": "web6dot0", "pid": sid})))
            n = len(j) if isinstance(j, list) else len((j or {}).get("data") or []) if isinstance(j, dict) else 0
            out.append(f"{sid}/v{v or 'none'}:{n}" + ("" if n or not isinstance(j, dict) else f"({str(j)[:60]})")); best = max(best, n)
    return best > 0, " ".join(out)
def s_charts():
    s, j, t = saavn("content.getCharts")
    n = len(j) if isinstance(j, list) else 0
    return n > 0, f"HTTP {s}, {n} charts"
def s_featured():
    s, j, t = saavn("content.getFeaturedPlaylists", fetch_from_serialized_files="true", p="1", n="50")
    n = len((j or {}).get("data") or []) if isinstance(j, dict) else len(j or [])
    return n > 0, f"HTTP {s}, {n} playlists"
def s_artist():
    s, j, t = saavn("search.getArtistResults", q="arijit singh", n="3", p="1")
    r = (j or {}).get("results") or []
    if r: state["artist"] = r[0]["id"]
    return bool(r), f"HTTP {s}, {len(r)} singers, first: {r[0].get('name') if r else '-'}"
def s_artist_page():
    s, j, t = saavn("artist.getArtistPageDetails", artistId=state["artist"], n_song="50", n_album="0", page="0", category="", sort_order="")
    ts = (j or {}).get("topSongs") if isinstance(j, dict) else None
    n = len(ts) if isinstance(ts, list) else len((ts or {}).get("songs") or [])
    return n > 0, f"HTTP {s}, {n} top songs"
def s_artist_more():
    s, j, t = saavn("artist.getArtistMoreSong", artistId=state["artist"], n_song="50", page="2", category="", sort_order="")
    n = len(((j or {}).get("topSongs") or {}).get("songs") or []) if isinstance(j, dict) else 0
    return n > 0, f"HTTP {s}, {n} songs on page 2"
def s_album():
    s, j, t = saavn("search.getAlbumResults", q="brahmastra", n="10", p="1")
    r = (j or {}).get("results") or []
    if not r: return False, f"HTTP {s}, no albums"
    s2, j2, _ = saavn("content.getAlbumDetails", albumid=r[0]["id"])
    n = len((j2 or {}).get("list") or [])
    return n > 0, f"{len(r)} albums; '{r[0].get('title')}' has {n} songs"
def s_playlist():
    s, j, t = saavn("search.getPlaylistResults", q="hindi sad", n="20", p="1")
    r = (j or {}).get("results") or []
    if not r: return False, f"HTTP {s}, no playlists"
    s2, j2, _ = saavn("playlist.getDetails", listid=r[0]["id"], n="300", p="1")
    n = len((j2 or {}).get("list") or [])
    return n > 0, f"{len(r)} mood playlists; first has {n} songs"
def s_lyrics():
    s, j, t = saavn("lyrics.getLyrics", lyrics_id="aRZbUYD7")
    l = (j or {}).get("lyrics") or ""
    return len(l) > 100, f"HTTP {s}, {len(l)} chars (Tum Hi Ho)"
def s_launch():
    s, j, t = saavn("webapi.getLaunchData")
    keys = [k for k in ("new_albums", "new_trending") if (j or {}).get(k)]
    return bool(keys), f"HTTP {s}, has {keys}"
def s_stream():
    from Crypto.Cipher import DES
    enc = state["song"]["more_info"]["encrypted_media_url"]
    url = DES.new(b"38346591", DES.MODE_ECB).decrypt(base64.b64decode(enc))
    url = url[: -url[-1]].decode().replace("_96.", "_320.") if url[-1] < 9 else url.decode().strip()
    s, b, h, t = get(url, {"Range": "bytes=0-65535"})
    return s in (200, 206) and len(b) > 1000, f"HTTP {s}, {len(b)} bytes, {h.get('Content-Type')}, host {urllib.parse.urlparse(url).netloc}, CORS={h.get('Access-Control-Allow-Origin')}"
def s_image():
    img = state["song"].get("image", "").replace("150x150", "500x500")
    s, b, h, t = get(img, method="HEAD")
    return s == 200, f"HTTP {s} {urllib.parse.urlparse(img).netloc}"

def s_reco_raw():
    out = []
    for ctx in ("web6dot0", "android", "wap6dot0"):
        q = {"__call": "reco.getreco", "_format": "json", "_marker": "0", "api_version": "4", "ctx": ctx, "pid": "aRZbUYD7", "language": "hindi"}
        s, b, h, t = get("https://www.jiosaavn.com/api.php?" + urllib.parse.urlencode(q), {"Cookie": "L=hindi; geo=IN"})
        out.append(f"{ctx}:{s}:{b[:90]!r}")
    q = {"__call": "webradio.createEntityStation", "_format": "json", "_marker": "0", "api_version": "4", "ctx": "android", "entity_id": '["aRZbUYD7"]', "entity_type": "queue"}
    s, b, h, t = get("https://www.jiosaavn.com/api.php?" + urllib.parse.urlencode(q))
    out.append(f"station:{s}:{b[:120]!r}")
    try:
        st = js(b).get("stationid")
        if st:
            q = {"__call": "webradio.getSong", "_format": "json", "_marker": "0", "api_version": "4", "ctx": "android", "stationid": st, "k": "10", "next": "1"}
            s, b, h, t = get("https://www.jiosaavn.com/api.php?" + urllib.parse.urlencode(q))
            j = js(b); n = len([k for k in j if k.isdigit()]) if isinstance(j, dict) else 0
            out.append(f"station songs:{n}")
            state["station_songs"] = n
    except Exception as e:
        out.append(f"station err {e}")
    return state.get("station_songs", 0) > 0, " | ".join(out)
def s_reco_android():
    out = []; tot = 0
    for sid in ["aRZbUYD7", "3dRWYsos", "rjkrTnma"]:
        s, j, t = saavn("reco.getreco", pid=sid, ctx="android")
        lst = (j or {}).get(sid) if isinstance(j, dict) else j
        lst = lst or []; tot += len(lst)
        if lst and "keys" not in state:
            f = lst[0]; state["keys"] = 1
            out.append(f"keys={sorted(f)[:14]} more_info={sorted((f.get('more_info') or {}))[:12]} media={'encrypted_media_url' in (f.get('more_info') or {})}")
        out.append(f"{sid}:{len(lst)} [{', '.join(x.get('title','')[:22] for x in lst[:4])}]")
    return tot > 0, " | ".join(out)
check("JioSaavn: similar songs, android context (the fix)", s_reco_android)
for n, f in [("JioSaavn: song search", s_search), ("JioSaavn: trending (Hindi)", s_trending),
             ("JioSaavn: similar songs (radio)", s_reco), ("JioSaavn: charts", s_charts),
             ("JioSaavn: featured playlists", s_featured), ("JioSaavn: singer search", s_artist),
             ("JioSaavn: singer page", s_artist_page), ("JioSaavn: singer more songs", s_artist_more),
             ("JioSaavn: movie/album search + songs", s_album), ("JioSaavn: mood playlist search + songs", s_playlist),
             ("JioSaavn: lyrics", s_lyrics), ("JioSaavn: new releases (launch data)", s_launch),
             ("JioSaavn: song stream (decrypted link, 320 kbps)", s_stream), ("JioSaavn: cover picture", s_image)]:
    check(n, f)

# ---------------------------------------------------------------- YouTube
KEY = os.environ.get("YT_KEY", "")
def yt_api():
    s, b, _, t = get(f"https://www.googleapis.com/youtube/v3/videos?part=snippet&id=BddP6PYo2gs&key={KEY}")
    j = js(b) if b[:1] == b"{" else {}
    return s == 200 and j.get("items"), f"HTTP {s}, {len(j.get('items') or [])} video, {(j.get('error') or {}).get('message', '')[:90]}"
def yt_search_quota():
    s, b, _, t = get(f"https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=1&q=kesariya&key={KEY}")
    j = js(b) if b[:1] == b"{" else {}
    return s == 200, f"HTTP {s} {(j.get('error') or {}).get('message', 'search works')[:110]}"
def yt_watch():
    s, b, _, t = get("https://www.youtube.com/watch?v=BddP6PYo2gs")
    return s == 200 and b"ytInitialPlayerResponse" in b, f"HTTP {s}, page {len(b)//1024} KB"
def yt_thumb():
    s, _, _, _ = get("https://i.ytimg.com/vi/BddP6PYo2gs/hqdefault.jpg", method="HEAD"); return s == 200, f"HTTP {s}"
def yt_iframe():
    s, b, _, _ = get("https://www.youtube.com/iframe_api"); return s == 200 and b"YT" in b, f"HTTP {s}"
def yt_suggest():
    s, b, _, _ = get("https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&hl=hi&q=arijit")
    j = js(b) if s == 200 else []
    return s == 200 and len(j) > 1 and j[1], f"HTTP {s}, {len(j[1]) if s == 200 else 0} suggestions"
for n, f in [("YouTube Data API (app key): video details", yt_api), ("YouTube Data API: search quota", yt_search_quota),
             ("YouTube: watch page", yt_watch), ("YouTube: thumbnail", yt_thumb), ("YouTube: iframe player (web)", yt_iframe),
             ("Search suggestions", yt_suggest)]:
    check(n, f)

# ---------------------------------------------------------------- lyrics
def lrc_get():
    s, b, _, t = get("https://lrclib.net/api/get?" + urllib.parse.urlencode({"track_name": "Tum Hi Ho", "artist_name": "Arijit Singh"}))
    j = js(b) if s == 200 else {}
    return s == 200 and (j.get("syncedLyrics") or j.get("plainLyrics")), f"HTTP {s}, synced={bool(j.get('syncedLyrics'))}, {t:.1f}s"
def lrc_search():
    s, b, _, t = get("https://lrclib.net/api/search?q=kesariya+arijit")
    j = js(b) if s == 200 else []
    return s == 200 and len(j) > 0, f"HTTP {s}, {len(j)} results"
def ovh():
    s, b, _, t = get("https://api.lyrics.ovh/v1/Coldplay/Yellow", timeout=30)
    j = js(b) if s == 200 and b[:1] == b"{" else {}
    return s == 200 and j.get("lyrics"), f"HTTP {s}, {len(j.get('lyrics') or '')} chars, {t:.1f}s"
def genius():
    s, b, _, t = get("https://genius.com/api/search/multi?q=" + urllib.parse.quote("tujhe dekha to ye jana sanam"))
    j = js(b) if s == 200 and b[:1] == b"{" else {}
    hits = sum(len(sec.get("hits") or []) for sec in ((j.get("response") or {}).get("sections") or []))
    return s == 200 and hits > 0, f"HTTP {s}, {hits} hits (lyrics-line search)"
def genius2():
    s, b, h, t = get("https://genius.com/search?q=tujhe+dekha", timeout=20)
    return s == 200, f"HTTP {s} server={h.get('Server') if h else ''} cf={h.get('cf-mitigated') if h else ''}"
for n, f in [("Genius: web page (bot check?)", genius2), ("LRCLIB: synced lyrics", lrc_get), ("LRCLIB: search", lrc_search),
             ("lyrics.ovh", ovh), ("Genius: search by a lyrics line", genius)]:
    check(n, f)

# ---------------------------------------------------------------- AI
GEM = os.environ.get("GEMINI_KEY", "")
def gemini():
    if not GEM: return False, "secret GEMINI_API_KEY not available to this run"
    s, b, _, t = get("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", {"x-goog-api-key": GEM})
    j = js(b) if s == 200 else {}
    names = [m["name"].split("/")[-1] for m in j.get("models", []) if "flash" in m["name"]]
    state["gem"] = sorted([n for n in names if n.startswith("gemini-") and n.endswith("-flash") and n.count("-") == 2], reverse=True)
    return s == 200 and names, f"HTTP {s}, flash models: {state['gem'][:3]}"
def gemini_ask():
    if not state.get("gem"): return False, "no model"
    m = state["gem"][0]
    body = json.dumps({"contents": [{"parts": [{"text": "Name 3 real Haryanvi gym songs as 'Song - Singer', one per line."}]}]}).encode()
    s, b, _, t = get(f"https://generativelanguage.googleapis.com/v1beta/models/{m}:generateContent", {"x-goog-api-key": GEM, "Content-Type": "application/json"}, data=body, timeout=60)
    j = js(b) if b[:1] == b"{" else {}
    txt = "".join(p.get("text", "") for c in j.get("candidates", []) for p in (c.get("content") or {}).get("parts", []))
    return s == 200 and txt, f"HTTP {s} {m} {t:.0f}s: {txt.strip().replace(chr(10), ' | ')[:120] or (j.get('error') or {}).get('message', '')[:120]}"
def llm7():
    out = []
    for m in ["glm-5.2", "DeepSeek-V4-Flash-0731", "minimax-m3", "gemma4:31b"]:
        body = json.dumps({"model": m, "messages": [{"role": "user", "content": "Name 2 real Punjabi songs as 'Song - Singer'."}], "max_tokens": 80}).encode()
        s, b, _, t = get("https://api.llm7.io/v1/chat/completions", {"Authorization": "Bearer unused", "Content-Type": "application/json"}, data=body, timeout=30)
        out.append(f"{m}:{s}")
        if s == 200: return True, f"{' '.join(out)} ({t:.0f}s)"
    return False, " ".join(out)
for n, f in [("Gemini: models list (repo key)", gemini), ("Gemini: answer (DJ / lyrics meaning)", gemini_ask), ("LLM7 keyless AI (DJ fallback)", llm7)]:
    check(n, f)

# ---------------------------------------------------------------- other services
def radio():
    out, ok = [], False
    for h in ["all.api.radio-browser.info", "de1.api.radio-browser.info", "de2.api.radio-browser.info"]:
        s, b, _, t = get(f"https://{h}/json/stations/search?countrycode=IN&hidebroken=true&order=clickcount&reverse=true&limit=300")
        j = js(b) if s == 200 and b[:1] == b"[" else []
        https_ = [x for x in j if (x.get("url_resolved") or "").startswith("https://")]
        if https_ and "station" not in state: state["station"] = https_[0]
        out.append(f"{h.split('.')[0]}:{s}/{len(https_)} https"); ok = ok or bool(https_)
    return ok, " ".join(out)
def radio_stream():
    st = state["station"]; s, b, h, t = get(st["url_resolved"], {"Range": "bytes=0-4095"}, timeout=15)
    return s in (200, 206), f"HTTP {s} '{st.get('name','').strip()[:30]}' {h.get('Content-Type')}"
def ntfy():
    s, b, _, t = get("https://ntfy.sh/sangeet-web-listens-k4q8/json?poll=1&since=12h", timeout=30)
    lines = [l for l in b.decode("utf-8", "replace").splitlines() if '"message"' in l]
    return s == 200, f"HTTP {s}, {len(lines)} iPhone listening messages in 12 h"
def restful():
    s, b, _, t = get("https://api.restful-api.dev/objects?id=1")
    return s == 200, f"HTTP {s} (sync storage)"
def abacus():
    out = []
    for k in ["android-users", "web-users"]:
        s, b, _, t = get(f"https://abacus.jasoncameron.dev/get/sangeet-asdf968566/{k}")
        out.append(f"{k}={(js(b).get('value') if s == 200 else s)}")
    return all("=" in o and not o.endswith(("=0", "=404")) for o in out), " ".join(out)
def audius():
    s, b, _, t = get("https://api.audius.co/v1/tracks/trending?app_name=sangeet&limit=3")
    j = js(b) if s == 200 else {}
    return s == 200 and j.get("data"), f"HTTP {s}, {len(j.get('data') or [])} tracks"
def spotify():
    s, _, _, _ = get("https://open.spotify.com/embed/playlist/37i9dQZF1DX0XUfTFmNBRM", method="HEAD"); return s == 200, f"HTTP {s}"
def anthropic():
    s, b, _, _ = get("https://api.anthropic.com/v1/models")
    return s in (401, 403), f"HTTP {s} (reachable; needs the user's own key)"
for n, f in [("Live radio: Radio Browser (3 servers)", radio), ("Live radio: a station's stream", radio_stream),
             ("ntfy.sh (Listen together / iPhone listening data)", ntfy), ("restful-api.dev (Sync with another phone)", restful),
             ("Users counter (abacus)", abacus), ("Audius", audius), ("Spotify embed (web)", spotify), ("Anthropic API (own key DJ)", anthropic)]:
    check(n, f)

# ---------------------------------------------------------------- GitHub releases and the website
REPO = "asdf968566-art/song-by-gullu"
def rel(tag):
    s, b, _, _ = get(f"https://api.github.com/repos/{REPO}/releases/tags/{tag}", {"Authorization": f"Bearer {os.environ.get('GH_TOKEN','')}"})
    return s, (js(b) if s == 200 else {})
def latest():
    s, j = rel("latest")
    names = {a["name"]: a for a in j.get("assets", [])}
    need = ["Sangeet.apk", "Sangeet.aab", "Sangeet-play.aab"]
    miss = [n for n in need if n not in names]
    return s == 200 and not miss, f"'{j.get('name')}', assets {sorted(names)[:6]}, missing {miss}"
def link(url, minsize=1000):
    def f():
        s, b, h, t = get(url, method="HEAD", timeout=30)
        size = int(h.get("Content-Length") or 0) if h else 0
        return s == 200 and (size >= minsize or size == 0), f"HTTP {s}, {size//1024} KB"
    return f
def catalog():
    s, j = rel("catalog")
    names = sorted(a["name"] for a in j.get("assets", []))
    need = ["hindi.json.gz", "punjabi.json.gz", "haryanvi.json.gz", "pahadi.json.gz", "community.json.gz", "movies.json.gz"]
    miss = [n for n in need if n not in names]
    age = j.get("published_at") or ""
    return s == 200 and not miss, f"{len(names)} files, missing {miss}, published {age}"
def catalog_file(lang, minn=50):
    def f():
        s, b, _, _ = get(f"https://github.com/{REPO}/releases/download/catalog/{lang}.json.gz", timeout=60)
        if s != 200: return False, f"HTTP {s}"
        j = json.loads(gzip.decompress(b))
        n = len(j) if isinstance(j, list) else len(j.get("songs") or j.get("s") or j)
        return n >= minn, f"{len(b)//1024} KB, {n} entries, keys {list(j)[:8] if isinstance(j, dict) else 'list'}"
    return f
def stats():
    s, b, _, _ = get(f"https://github.com/{REPO}/releases/download/stats/downloads.json")
    return s == 200, f"HTTP {s} {b[:80].decode('utf-8','replace')}"
for n, f in [("Release 'latest' (APK, AAB, Play AAB)", latest),
             ("APK link", link(f"https://github.com/{REPO}/releases/download/latest/Sangeet.apk", 1_000_000)),
             ("AAB link", link(f"https://github.com/{REPO}/releases/download/latest/Sangeet.aab", 1_000_000)),
             ("Play AAB link", link(f"https://github.com/{REPO}/releases/download/latest/Sangeet-play.aab", 1_000_000)),
             ("Release 'catalog'", catalog), ("Catalog: hindi.json.gz", catalog_file("hindi")),
             ("Catalog: haryanvi.json.gz", catalog_file("haryanvi")), ("Catalog: pahadi.json.gz", catalog_file("pahadi")),
             ("Catalog: community.json.gz", catalog_file("community", 3)), ("Catalog: movies.json.gz", catalog_file("movies")),
             ("Download counter (stats release)", stats)]:
    check(n, f)

SITE = "https://asdf968566-art.github.io/song-by-gullu/"
def site_page(path, must=b""):
    def f():
        s, b, h, t = get(SITE + path, timeout=40)
        return s == 200 and must in b, f"HTTP {s}, {len(b)//1024} KB, {t:.1f}s"
    return f
def site_json(path, minn=1):
    def f():
        s, b, h, t = get(SITE + path, timeout=60)
        if s != 200: return False, f"HTTP {s}"
        j = js(b)
        n = len(j) if isinstance(j, (list, dict)) else 0
        extra = ""
        if path == "data/index.json": extra = " " + json.dumps(j)[:160]
        if path == "data/yt-servers.json": extra = f" servers={j if isinstance(j, list) else list(j)[:3]}"[:120]
        return n >= minn, f"{len(b)//1024} KB, {n} entries{extra}"
    return f
for n, f in [("Website: home page", site_page("", b"app.js")), ("Website: app.js", site_page("app.js", b"function")),
             ("Website: style.css", site_page("style.css")), ("Website: sw.js", site_page("sw.js")),
             ("Website: manifest", site_page("manifest.webmanifest") if True else None),
             ("Website: privacy page", site_page("privacy.html", b"rivacy")),
             ("Website: whats-new.json", site_json("whats-new.json")), ("Website: data/index.json", site_json("data/index.json")),
             ("Website: data/hindi.json", site_json("data/hindi.json", 100)), ("Website: data/punjabi.json", site_json("data/punjabi.json", 100)),
             ("Website: data/haryanvi.json", site_json("data/haryanvi.json", 100)), ("Website: data/pahadi.json", site_json("data/pahadi.json", 10)),
             ("Website: data/artists.json", site_json("data/artists.json", 100)), ("Website: data/movies.json", site_json("data/movies.json", 100)),
             ("Website: data/community.json", site_json("data/community.json")), ("Website: data/yt-servers.json", site_json("data/yt-servers.json", 0))]:
    check(n, f)

# a search-index file the web search reads
def site_index():
    s, b, _, _ = get(SITE + "data/index.json", timeout=40)
    j = js(b); print("index keys:", list(j)[:20] if isinstance(j, dict) else type(j), flush=True)
    return True, "printed"
check("Website: index layout", site_index)

bad = [r for r in results if not r[0]]
print(f"\nSUMMARY: {len(results) - len(bad)} of {len(results)} OK")
for _, n, note in bad: print("  FAILED:", n, "—", note[:200])
