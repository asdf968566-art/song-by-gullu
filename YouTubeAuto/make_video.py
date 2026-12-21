#!/usr/bin/env python3
"""Makes one original AI horror / suspense video, in Hindi or English, for the owner's YouTube channel and uploads it
once the channel is linked.

Two kinds:
  short  a 9:16 Short of about 30-40 s (9-11 scenes).
  long   a 16:9 video of about 8-12 min: an outline first (characters, 8 chapters in 4 phases), then each chapter's
         scenes. "Bhootiya Haveli" (Hindi) runs as a series; "Haunted India" (English) is an anthology series.
Two languages (owner, Dec 21: "Hindi and English dono ... abhi wale channel se"): --lang hi / en / auto (auto = the
other language than the last video of this kind). Everything is per language: prompts, voices, caption font,
trends, research, upload language, stats.

Steps: research once in 2 weeks per language and kind (real YouTube data: the most viewed videos of the niche and
YouTube's search-box suggestions -> Gemini: niche score, competitor DNA, channel identity, SEO keywords and the next
12 videos) -> what India / the US watch now -> a Gemini plan (10 titles, the best one, a hook, a thumbnail brief)
-> a picture per scene (Pollinations; a real picture re-cut when one fails) -> a voice per line, a different voice
per kind of speaker (edge-tts, gTTS) -> pictures that slowly move, captions, a soft drone -> upload with a thumbnail
and chapters for long videos.

Usage: make_video.py <state dir> <out dir> [--long] [--upload] [--lang hi|en|auto]
State dir: history.json (what was made, series episodes), research.json (the research per language and kind) and
token.enc / token2.enc (the channel login, encrypted).
"""
import base64, json, os, random, re, subprocess, sys, time, urllib.parse, urllib.request
from datetime import datetime, timedelta, timezone

STATE, OUT = sys.argv[1], sys.argv[2]
LONG = "--long" in sys.argv
KIND = "long" if LONG else "short"
os.makedirs(STATE, exist_ok=True)
os.makedirs(OUT, exist_ok=True)
WORK = os.path.join(OUT, "work")
os.makedirs(WORK, exist_ok=True)


def arg(name, default=""):
    for i, a in enumerate(sys.argv):
        if a == name and i + 1 < len(sys.argv):
            return sys.argv[i + 1]
        if a.startswith(name + "="):
            return a.split("=", 1)[1]
    return default


LANG_ARG = arg("--lang", "auto")
LANG = "hi"  # set in main()

YT_KEY = os.environ.get("YT_API_KEY", "")
GEMINI_KEY = os.environ.get("GEMINI_API_KEY", "")
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36"
W, H = (1920, 1080) if LONG else (1080, 1920)

# Everything that changes with the video's language.
LANGS = {
    "hi": {
        "name": "Hindi", "country": "India", "region": "IN", "geo": "IN", "hl": "hi", "font": "Noto Sans Devanagari",
        "narration": "simple everyday Hindi in Devanagari script (Hinglish words are fine)",
        "title": "Hindi in Devanagari or Hinglish", "short_words": "70-95", "chapter_words": "150-190",
        "hook_example": "ये गलती मत करना!",
        "search": {"short": ["horror story #shorts", "bhoot ki kahani #shorts", "suspense story #shorts",
                             "darawni kahani #shorts"],
                   "long": ["horror story hindi", "bhootiya kahani", "suspense thriller hindi", "horror movie hindi"]},
        "seeds": ["bhoot ki kahani", "horror story hindi", "darawni kahani", "chudail ki kahani", "haveli horror",
                  "suspense story hindi", "highway horror story"],
    },
    "en": {
        "name": "English", "country": "the US", "region": "US", "geo": "US", "hl": "en", "font": "Noto Sans",
        "narration": "simple, vivid spoken English (short everyday words, easy for Indian and international viewers)",
        "title": "English", "short_words": "80-100", "chapter_words": "170-210",
        "hook_example": "Never do this!",
        "search": {"short": ["scary story #shorts", "horror story #shorts", "creepy story #shorts",
                             "indian horror story #shorts"],
                   "long": ["scary stories animated", "horror story animated", "indian horror stories in english",
                            "creepy stories"]},
        "seeds": ["scary story", "horror story", "indian horror story", "creepy story", "haunted house story",
                  "mystery story", "folklore horror"],
    },
}

# Each format: what to make, and whether it is made for kids (YouTube's rule: say so truthfully).
# The channel is horror / suspense only (owner, Oct 27: one niche, so YouTube knows whom to show it to). The first
# two Short keys and "horror" / "mystery" / "trend" keep their old names so their view counts still count.
SHORT_FORMATS = [
    ("AI mini movie: suspense / mystery with a shocking last line", False),
    ("AI mini movie: horror story (spooky, not gory) set in an Indian village or old haveli", False),
    ("horror story in a city: a lift, a flat, a hostel, a hospital night shift or a metro, with a twist", False),
    ("highway / train / bus horror story at night, told like it really happened to the narrator", False),
    ("Indian folk horror: chudail, bhoot, pishach, daayan or a cursed well / tree from village stories", False),
    ("psychological thriller: something is wrong at home (a phone call, a CCTV clip, a mirror), last-line twist", False),
    ("mystery puzzle: a strange case with clues, and the viewer must guess the answer in the comments", False),
    (TREND_SHORT := "today's trend turned into an original horror or suspense story (use one of today's top searched "
                    "topics in India as the setting, never real people)", False),
]
LONG_FORMATS = [
    ("series:Bhootiya Haveli", "Bhootiya Haveli: an original Hindi horror series about one cursed haveli and the family "
                               "that moved in; each episode a new chilling night, the mystery slowly opening", False),
    ("series:Haunted India", "Haunted India: an English anthology series; every episode is a new standalone story about "
                             "one haunted place or legend of India (a fort, a highway, a village, a hill station), told "
                             "by the same calm narrator", False),
    ("horror", "horror movie (spooky, not gory) in an Indian village, haveli or highway, with a twist", False),
    ("mystery", "suspense thriller movie with clues and a twist ending", False),
    ("city-horror", "horror movie in a city: a new flat, a hostel, a hospital or an office at night", False),
    ("folk-horror", "Indian folk horror movie: chudail, daayan, pishach or a curse from village stories", False),
    ("trend", "an original horror or suspense movie set around what is trending most in the list below", False),
]
# Formats only one language uses; every other format is for both.
FORMAT_LANG = {"series:Bhootiya Haveli": "hi", "series:Haunted India": "en"}
ANTHOLOGY = {"Haunted India"}  # series whose episodes don't continue each other


def log(*a):
    print(*a, flush=True)


def http(url, data=None, headers=None, timeout=60, method=None):
    h = {"User-Agent": UA}
    h.update(headers or {})
    if isinstance(data, (dict, list)):
        data = json.dumps(data).encode()
        h.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, headers=h, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def load_history():
    try:
        return json.load(open(os.path.join(STATE, "history.json"), encoding="utf-8"))
    except Exception:
        return []


# ---------- 1. Trends ----------
TOPICS = []  # what people search most today (Google Trends, India or the US by language), from google_trends()


def google_trends():
    """Today's most searched topics (India for Hindi, the US for English) from Google Trends' public feed (no key),
    with their search counts."""
    try:
        x = http("https://trends.google.com/trending/rss?geo=" + LANGS[LANG]["geo"], timeout=30).decode("utf-8",
                                                                                                         "replace")
    except Exception as e:
        log("google trends failed:", e)
        return []
    out = []
    for item in re.findall(r"<item>(.*?)</item>", x, re.S):
        title = re.search(r"<title>(.*?)</title>", item, re.S)
        traffic = re.search(r"<ht:approx_traffic>(.*?)</ht:approx_traffic>", item, re.S)
        news = re.findall(r"<ht:news_item_title>(.*?)</ht:news_item_title>", item, re.S)[:1]
        if title:
            t = html_text(title.group(1))
            out.append(f"{t} ({html_text(traffic.group(1)) if traffic else '?'} searches)"
                       + (f": {html_text(news[0])[:90]}" if news else ""))
    log("google trends:", len(out), "topics, e.g.", out[:6])
    return out[:25]


def html_text(s):
    import html
    return html.unescape(re.sub(r"<!\[CDATA\[|\]\]>", "", s)).strip()


def yt_get(path, params):
    """A YouTube Data API read with the channel's own login when there is one (its own quota; the app's key is
    often used up), else the app's key."""
    token = access_token()
    q = dict(params)
    if not token:
        q["key"] = YT_KEY
    return json.loads(http("https://www.googleapis.com/youtube/v3/" + path + "?" + urllib.parse.urlencode(q),
                           headers={"Authorization": "Bearer " + token} if token else None))


def trends():
    """Titles of what the language's country (India / the US) watches now: the trending charts and the most viewed
    new videos of the niche."""
    global TOPICS
    TOPICS = google_trends()
    out = []
    if not (YT_KEY or access_token()):
        log("trends: no YouTube key")
        return out
    lg = LANGS[LANG]
    for cat in ["", "1", "24"]:  # all, Film & Animation, Entertainment
        q = {"part": "snippet,statistics", "chart": "mostPopular", "regionCode": lg["region"], "maxResults": "30"}
        if cat:
            q["videoCategoryId"] = cat
        try:
            d = yt_get("videos", q)
            out += [(int(v.get("statistics", {}).get("viewCount", 0)), v["snippet"]["title"]) for v in d["items"]]
        except Exception as e:
            log("trends: chart", cat or "all", "failed", e)
    since = (datetime.now(timezone.utc) - timedelta(days=7)).strftime("%Y-%m-%dT%H:%M:%SZ")
    for q in lg["search"][KIND]:
        p = {"part": "snippet", "q": q, "type": "video", "order": "viewCount", "regionCode": lg["region"],
             "relevanceLanguage": lg["hl"], "publishedAfter": since, "maxResults": "10",
             "videoDuration": "long" if LONG else "short"}
        try:
            d = yt_get("search", p)
            out += [(0, v["snippet"]["title"]) for v in d.get("items", [])]
        except Exception as e:
            log("trends: search", q, "failed", e)
            break  # 429 = the key's daily search quota is used up
    seen, titles = set(), []
    for _, t in sorted(out, key=lambda x: -x[0]):
        if t not in seen:
            seen.add(t)
            titles.append(t)
    log("trends:", len(titles), "titles, e.g.", titles[:5])
    return titles[:70]


# ---------- 2. Plan ----------
_models = None


def gemini_models():
    """Text models to try, best first: the newest plain Flash, then the other Flash / Flash-Lite / Pro ones
    (when one is busy, 503, another often isn't)."""
    global _models
    if _models is None:
        d = json.loads(http("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=" + GEMINI_KEY))
        names = [m["name"] for m in d.get("models", []) if "generateContent" in m.get("supportedGenerationMethods", [])
                 and re.match(r"^models/gemini-\d", m["name"])
                 and not re.search(r"image|tts|audio|live|embed|vision|computer|robotics", m["name"])]

        def rank(n):
            m = re.search(r"gemini-(\d+(?:\.\d+)?)", n)
            v = float(m.group(1)) if m else 0
            plain = bool(re.match(r"^models/gemini-\d+(\.\d+)?-flash(-latest)?$", n))
            kind = 0 if plain else 1 if "flash" in n and "lite" not in n else 2 if "lite" in n else 3
            return (kind, "preview" in n or "exp" in n, -v)

        _models = sorted(names, key=rank)[:6] or ["models/gemini-flash-latest"]
        log("plan: gemini models", [m.split("/")[-1] for m in _models])
    return _models


def ask_gemini(prompt, n=0):
    models = gemini_models()
    model = models[n % len(models)]
    log("plan: asking", model)
    body = {"contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {"responseMimeType": "application/json", "temperature": 1.0}}
    try:
        d = json.loads(http(f"https://generativelanguage.googleapis.com/v1beta/{model}:generateContent?key="
                            f"{GEMINI_KEY}", body, timeout=300))
    except urllib.error.HTTPError as e:
        if e.code == 404 and len(models) > 1:
            models.remove(model)  # listed, but "no longer available to new users"
        raise
    return "".join(p.get("text", "") for p in d["candidates"][0]["content"]["parts"] if not p.get("thought"))


def ask_llm7(prompt):
    for model in ["glm-5.2", "DeepSeek-V4-Flash-0731", "minimax-m3", "gemma4:31b"]:
        try:
            log("plan: asking LLM7", model)
            d = json.loads(http("https://api.llm7.io/v1/chat/completions",
                                {"model": model, "messages": [{"role": "user", "content": prompt}]},
                                headers={"Authorization": "Bearer unused"}, timeout=180))
            text = d["choices"][0]["message"].get("content") or ""
            if "{" in text:
                return text
            log("plan: LLM7", model, "gave no JSON:", text[:300])
        except Exception as e:
            log("plan: LLM7", model, "failed", e)
    raise RuntimeError("no LLM answered")


def parse_json(text):
    text = re.sub(r"<think>.*?</think>", "", text, flags=re.S)
    return json.loads(re.search(r"\{.*\}", text, re.S).group(0))


def ask_json(prompt, ok):
    """Gemini, 18 tries over its models for up to ~35 minutes (its free tier is often busy, 503, for a quarter of an
    hour at a time: Dec 21), then LLM7; `ok` checks the answer."""
    tries = 18 if GEMINI_KEY else 0
    for n in range(tries + 1):
        try:
            p = parse_json(ask_gemini(prompt, n) if n < tries else ask_llm7(prompt))
            if ok(p):
                return p
            log("plan: answer not complete, again")
        except Exception as e:
            log("plan failed:", type(e).__name__, str(e)[:300])
        if n < tries:
            time.sleep(min(20 + 15 * n, 120))
    raise RuntimeError("no plan")


def scenes_ok(n):
    return lambda p: len([s for s in p.get("scenes", []) if s.get("narration") and s.get("image_prompt")]) >= n


SCENE_RULES = """- narration: what is heard, in {narration}.
- speaker: who says it: "narrator", "man", "woman", "old_man", "old_woman", "boy", "girl" or "god" (a deep calm
  voice for gods and sages). Dialogue lines are said by the character; the narrator tells the rest.
- image_prompt: English, a detailed picture of that moment. Start with the art style words, describe every
  character in it with their fixed look from the character list (clothes, colors, age, hair), the place and the
  light. {shape}, no text, no letters, no watermark in the picture."""


# ---------- What works on the channel ----------
def channel_stats(history):
    """Views, likes and comments of the channel's own videos (1 quota unit per 50), kept in the history."""
    ids = [h["youtube"] for h in history if h.get("youtube") and not h.get("deleted")]
    if not ids:
        return
    token = None
    try:
        token = access_token()
    except Exception as e:
        log("stats: login failed", e)
    got = {}
    for k in range(0, len(ids), 50):
        q = "https://www.googleapis.com/youtube/v3/videos?part=statistics&id=" + ",".join(ids[k:k + 50])
        try:
            d = json.loads(http(q + ("" if token else "&key=" + YT_KEY),
                                headers={"Authorization": "Bearer " + token} if token else None))
            got.update({v["id"]: v.get("statistics", {}) for v in d.get("items", [])})
        except Exception as e:
            log("stats failed:", e)
            return
    now = datetime.now(timezone.utc)
    for h in history:
        s = got.get(h.get("youtube"))
        if s is None:
            continue
        h["views"], h["likes"] = int(s.get("viewCount", 0)), int(s.get("likeCount", 0))
        h["comments"] = int(s.get("commentCount", 0))
        made = datetime.strptime(h["date"], "%Y%m%d-%H%M").replace(tzinfo=timezone.utc)
        days = max(1.0, (now - made).total_seconds() / 86400)
        # Likes and comments count extra: they are what YouTube pushes.
        h["score"] = round((h["views"] + 20 * h["likes"] + 40 * h["comments"]) / days, 1)
    for h in history[-12:]:
        if "score" in h:
            log(f"stats: {h['score']:>8}/day  {h.get('views')} views  {h.get('lang', 'hi')}  {h['format'][:40]} | "
                f"{h['title'][:60]}")
    # Which language works: the owner decides from these after ~2 weeks.
    for lg in LANGS:
        for kind in ("short", "long"):
            hs = [h for h in history if h.get("lang", "hi") == lg and h.get("kind", "short") == kind
                  and "views" in h and not h.get("deleted")]
            if hs:
                log(f"stats {lg} {kind}: {len(hs)} videos, {sum(h['views'] for h in hs)} views, "
                    f"{sum(h.get('likes', 0) for h in hs)} likes, {sum(h.get('comments', 0) for h in hs)} comments, "
                    f"best {max(h['views'] for h in hs)}")


def pick_format(keys, history, kind, avoid):
    """Formats that did well on the channel come more often; untried ones get an average chance, and 1 in 4 picks
    is random so new trends still get tried. `avoid` = how many of the latest formats not to repeat."""
    mine = [h for h in history if h.get("kind", "short") == kind and h.get("lang", "hi") == LANG]
    recent = [h["format"] for h in mine][-avoid:] if avoid else []
    keys = [k for k in keys if k not in recent] or keys
    scores = {}
    for h in mine:
        if "score" in h:
            scores.setdefault(h["format"], []).append(h["score"])
    avg = {k: sum(v) / len(v) for k, v in scores.items()}
    if random.random() < 0.25 or not avg:
        pick = random.choice(keys)
        log("format: random pick", pick[:50])
        return pick
    mean = sum(avg.values()) / len(avg) or 1
    weights = [0.3 + 2 * avg.get(k, mean) / (mean or 1) for k in keys]
    pick = random.choices(keys, weights)[0]
    log("format: weighted", {k[:30]: round(w, 2) for k, w in zip(keys, weights)}, "->", pick[:50])
    return pick


def best_titles(history, kind, n=5):
    done = sorted([h for h in history if h.get("kind", "short") == kind and h.get("score")
                   and h.get("lang", "hi") == LANG], key=lambda h: -h["score"])
    return [f"{h['title']} ({h['views']} views)" for h in done[:n]]


def format_keys(kind):
    """The formats this language can use: (key, description, kids)."""
    rows = [(k, k, kids) for k, kids in SHORT_FORMATS] if kind == "short" else LONG_FORMATS
    return [r for r in rows if FORMAT_LANG.get(r[0], LANG) == LANG]


# ---------- Research (the Instagram method the owner sent, Dec 21): real data first, then Gemini ----------
def suggestions(seeds):
    """What people type in YouTube's search box (its public autocomplete, no key)."""
    out = []
    lg = LANGS[LANG]
    for q in seeds:
        try:
            d = json.loads(http("https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&hl=" + lg["hl"]
                                + "&gl=" + lg["region"] + "&q=" + urllib.parse.quote(q), timeout=20))
            out += [x for x in d[1] if x not in out]
        except Exception as e:
            log("research: suggestions failed for", q, e)
    return out[:70]


def competitors():
    """The most viewed videos of the niche in the last 60 days, with views, channel and length."""
    lg = LANGS[LANG]
    since = (datetime.now(timezone.utc) - timedelta(days=60)).strftime("%Y-%m-%dT%H:%M:%SZ")
    ids = []
    for q in lg["search"][KIND]:
        try:
            d = yt_get("search", {"part": "id", "q": q, "type": "video", "order": "viewCount",
                                  "regionCode": lg["region"], "relevanceLanguage": lg["hl"], "publishedAfter": since,
                                  "maxResults": "15", "videoDuration": "medium" if LONG else "short"})
            ids += [v["id"]["videoId"] for v in d.get("items", []) if v["id"]["videoId"] not in ids]
        except Exception as e:
            log("research: search failed", q, getattr(e, "code", e))
            break  # 429 / 403 = the day's search quota is used up
    rows = []
    for k in range(0, len(ids), 50):
        try:
            d = yt_get("videos", {"part": "snippet,statistics,contentDetails", "id": ",".join(ids[k:k + 50])})
        except Exception as e:
            log("research: videos failed", e)
            break
        for v in d.get("items", []):
            m = re.match(r"PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?", v.get("contentDetails", {}).get("duration", ""))
            secs = sum(int(x or 0) * f for x, f in zip(m.groups(), (3600, 60, 1))) if m else 0
            rows.append((int(v.get("statistics", {}).get("viewCount", 0)), v["snippet"]["title"],
                         v["snippet"].get("channelTitle", ""), secs))
    rows.sort(key=lambda r: -r[0])
    return rows[:30]


def research(history):
    """Niche score, competitor DNA, channel identity, SEO keywords and the next 12 videos for this language and
    kind, made from real YouTube data. Kept in research.json and made again after 14 days or when its 12 videos
    are used up."""
    path = os.path.join(STATE, "research.json")
    try:
        allr = json.load(open(path, encoding="utf-8"))
    except Exception:
        allr = {}
    key = f"{LANG}-{KIND}"
    r = allr.get(key)
    if r:
        age = (datetime.now(timezone.utc) - datetime.strptime(r["at"], "%Y%m%d").replace(tzinfo=timezone.utc)).days
        if age < 14 and r.get("used", 0) < len(r.get("plan", [])):
            log(f"research {key}: from {r['at']}, idea {r.get('used', 0) + 1} of {len(r['plan'])}")
            return r
    lg = LANGS[LANG]
    vids = competitors()
    sugg = suggestions(lg["seeds"])
    log(f"research {key}: {len(vids)} competitor videos, {len(sugg)} search suggestions")
    if len(vids) < 5 and len(sugg) < 10:
        log("research: not enough real data, skipped")
        return r
    keys = format_keys(KIND)
    ours = [h for h in history if h.get("kind", "short") == KIND and h.get("lang", "hi") == LANG][-15:]
    unit = "Shorts" if not LONG else "long videos (8-12 minutes)"
    prompt = f"""You plan a YouTube channel of ORIGINAL AI-made horror / suspense stories in {lg['name']} (AI pictures
that slowly move, an AI voice, captions). Plan its {unit} from this REAL YouTube data. Don't make up numbers.

The most viewed {lg['name']} videos of this niche in the last 60 days (views | title | channel | length):
{chr(10).join(f"- {v:,} | {t} | {c} | {s // 60}:{s % 60:02d}" for v, t, c, s in vids) or "- (no data)"}

What people type in YouTube's search box (autocomplete):
{chr(10).join("- " + x for x in sugg) or "- (no data)"}

Our channel's last {unit} in {lg['name']} (views | format | title):
{chr(10).join(f"- {h.get('views', '?')} | {h['format'][:50]} | {h['title']}" for h in ours) or "- (none yet)"}

Our formats (pick one per video by its number):
{chr(10).join(f"{i + 1}. {d}" for i, (k, d, kids) in enumerate(keys))}

Do all of this:
1. niche: 1-10 for monetization, demand, competition (10 = easy to stand out), longevity, production (10 = easy
   with AI pictures and voice); total out of 50; the biggest risk; one underserved angle we can own.
2. dna: what the top videos do: format, length and structure; the title formula of the top 10 titles; their
   thumbnail strategy; one content gap none of them fills.
3. identity: positioning in one line; 3 tone words and 1 tone to avoid; the target viewer; a recurring series
   that can run 50+ episodes, with its title formula.
4. keywords: 5 primary, 10 long-tail and 5 question keywords, taken from the search suggestions above where
   possible; 3 trending subtopics.
5. plan: the next 12 {unit}. Alternate "search" videos (built around one keyword people search, in the title and
   the first line of the description) and "feed" videos (built for the home / Shorts feed: shock, emotion,
   curiosity). Each: format number, type, keyword, a one-line story idea (original story, no real people, no
   copyrighted characters), a working title in {lg['title']}. Every idea different.
6. breakout: which plan item could break out, and why.

Answer with only this JSON:
{{"niche": {{"scores": {{"monetization": 0, "demand": 0, "competition": 0, "longevity": 0, "production": 0}},
  "total": 0, "risk": "...", "angle": "..."}},
 "dna": {{"structure": "...", "title_formula": "...", "thumbnails": "...", "gap": "..."}},
 "identity": {{"positioning": "...", "tone": ["...", "...", "..."], "avoid": "...", "viewer": "...",
  "series": "...", "series_title_formula": "..."}},
 "keywords": {{"primary": ["..."], "long_tail": ["..."], "questions": ["..."], "subtopics": ["..."]}},
 "plan": [{{"format": 1, "type": "search", "keyword": "...", "idea": "...", "title": "..."}}],
 "breakout": "..."}}"""
    try:
        new = ask_json(prompt, lambda o: len(o.get("plan", [])) >= 6 and o.get("dna") and o.get("keywords"))
    except Exception as e:
        log("research failed:", e)
        return r
    new.update(at=datetime.now(timezone.utc).strftime("%Y%m%d"), used=0, formats=[k for k, d, kids in keys])
    allr[key] = new
    json.dump(allr, open(path, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    log(f"research {key}:", json.dumps({k: new.get(k) for k in ("niche", "dna", "identity", "breakout")},
                                       ensure_ascii=False)[:2500])
    for i, it in enumerate(new["plan"]):
        log(f"  plan {i + 1}: [{it.get('type')}] {it.get('keyword')} | {it.get('title')} | {it.get('idea')}")
    return new


def idea_used():
    """The research plan's next idea was made into a video."""
    path = os.path.join(STATE, "research.json")
    try:
        allr = json.load(open(path, encoding="utf-8"))
        allr[f"{LANG}-{KIND}"]["used"] = allr[f"{LANG}-{KIND}"].get("used", 0) + 1
        json.dump(allr, open(path, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    except Exception:
        pass


def choose(history, r, avoid):
    """(format key, idea) of the next video: now and then today's trend, else the research plan's next idea, else a
    format that did well on the channel."""
    keys = [k for k, d, kids in format_keys(KIND)]
    trend = [k for k in keys if k in (TREND_SHORT, "trend")]
    if trend and TOPICS and random.random() < 0.25:
        log("format: today's trend")
        return trend[0], None
    if r and r.get("used", 0) < len(r.get("plan", [])):
        idea = r["plan"][r.get("used", 0)]
        f = idea.get("format")
        fmts = r.get("formats", keys)
        if isinstance(f, int) and 1 <= f <= len(fmts) and fmts[f - 1] in keys:
            return fmts[f - 1], idea
        return pick_format(keys, history, KIND, avoid), idea
    return pick_format(keys, history, KIND, avoid), None


def research_text(r, idea):
    """The research and this video's idea, for the plan prompts."""
    if not r:
        return ""
    k = r.get("keywords", {})
    # The research's series idea is for the owner; given to every video it made Shorts call themselves "Ep 41".
    ident = {x: y for x, y in (r.get("identity") or {}).items() if not x.startswith("series")}
    out = f"""
Channel identity: {json.dumps(ident, ensure_ascii=False)}
What the most viewed videos of this niche do: {json.dumps(r.get('dna', {}), ensure_ascii=False)}
Keywords people search: {', '.join((k.get('primary') or []) + (k.get('long_tail') or [])[:6])}
"""
    if idea:
        out += f"""This video, from the channel's plan: a "{idea.get('type')}" video. Idea: {idea.get('idea')}
Keyword: {idea.get('keyword')}. Working title: {idea.get('title')}
{"Put the keyword in the title and the first line of the description, the way a person would write it (its main "
  "words are enough, never a clumsy exact phrase)." if idea.get('type') == 'search' else
 "Make it for the feed: shock, emotion and curiosity in the first second."}
"""
    return out


TITLE_RULES = """- titles: 10 different title ideas: at least 2 curiosity gaps, 2 with a number, 2 high stakes, 1 a story
  in one line, 1 a contrast (expected vs what happened); 6-12 words each. Then "title" = the one most people would
  click, and it must match the first scene."""


def trend_lines(titles, n):
    return chr(10).join('- ' + t for t in titles[:n]) or '- (no data)'


TOPIC_RULE = """(Google Trends; if the format is about a trend, build the whole video around the best of these for a
family audience; skip politics, crimes and real people's deaths or illness, and don't state news as fact)"""


def fit_title(p, limit):
    """The chosen title if it fits, else the first of the other ideas that fits, else cut at a ' | ' or a word."""
    t = (p.get("title") or "").strip()
    if len(t) <= limit:
        return t
    tag = " #shorts" if t.endswith("#shorts") else ""
    for x in p.get("titles") or []:
        x = str(x).strip()
        if tag and not x.endswith("#shorts"):
            x += tag
        if 10 < len(x) <= limit:
            log("title: too long, using", x)
            return x
    body = t[:-len(tag)].rstrip() if tag else t
    while len(body) + len(tag) > limit and " | " in body:
        body = body.rsplit(" | ", 1)[0]
    if len(body) + len(tag) > limit:
        body = body[:limit - len(tag)].rsplit(" ", 1)[0]
    return body + tag


def plan_short(titles, history, r):
    lg = LANGS[LANG]
    key, idea = choose(history, r, avoid=2)
    fmt, kids = next((k, kids) for k, d, kids in format_keys("short") if k == key)
    recent = [h.get("title", "") for h in history[-40:]]
    best = best_titles(history, "short")
    prompt = f"""You run a YouTube channel of ORIGINAL AI-made horror / suspense stories. Make the next Short, in
{lg['name']}.

Format: {fmt}
{research_text(r, idea)}
Trending in {lg['country']} now (use it for the topic, mood and hook; never copy a video, never use real people,
brands, film names or copyrighted characters):
{trend_lines(titles, 50)}

Searched most in {lg['country']} today {TOPIC_RULE}:
{trend_lines(TOPICS, 20)}

Already made, don't repeat: {'; '.join(recent) or '(nothing yet)'}

Did best on this channel so far (learn what viewers liked: topic, hook, title style):
{chr(10).join('- ' + b for b in best) or '- (no data yet)'}

Rules:
- 9 to 11 scenes, each ONE short spoken sentence (max 12 words); all narration together {lg['short_words']} words
  (30-40 seconds). Short Shorts that people watch to the end (and again) are what YouTube shows to more people.
- Scene 1 is the hook, said in the first 2 seconds: the most extreme moment of the story, the same moment the hook
  text and the first picture show (no greeting, no intro, no channel name). The next scenes make it worse with one
  concrete detail each; around the middle, tease the answer; every scene must make people want the next one.
- The last scene is the twist and leads straight back into the first line, so the Short feels like a loop. No
  "like / subscribe" line; at most a 3-4 word question that makes people comment.
- hook: 2-5 words in {lg['name']} shown big on screen for the first 2 seconds, e.g. "{lg['hook_example']}".
{SCENE_RULES.format(shape="Vertical 9:16", narration=lg["narration"])}
{TITLE_RULES}
  Titles in {lg['title']}, max 70 characters including " #shorts" at the end.
- description: 2-3 lines in {lg['name']} (the first line has the main keyword) plus 3-5 hashtags. tags: 10-12 short
  tags, from the keywords people search where they fit.

Answer with only this JSON:
{{"titles": ["..."], "title": "...", "hook": "...", "description": "...", "tags": ["..."], "style": "...",
 "characters": [{{"name": "...", "look": "..."}}],
 "scenes": [{{"speaker": "narrator", "narration": "...", "image_prompt": "..."}}]}}"""
    p = ask_json(prompt, lambda o: scenes_ok(6)(o) and o.get("title"))
    p["title"] = fit_title(p, 100)
    p.update(format=fmt, kids=kids, kind="short", lang=LANG, idea=idea)
    log("titles:", p.get("titles"))
    return p


# Long videos follow the 4 phases of the method: hook (first minute), setup, core (escalating, a midpoint twist,
# mini hooks), payoff (an unexpected answer, no generic summary).
PHASES = ["HOOK", "SETUP", "CORE", "CORE", "CORE", "CORE", "PAYOFF", "PAYOFF"]
PHASE_RULES = {
    "HOOK": """- This chapter is the first minute; it decides whether people stay. Scene 1 = the most extreme moment
  of the story (what the thumbnail shows) in the first 5 seconds: no greeting, no intro, no channel name. Then make
  it worse with concrete details, then tease exactly what the viewer will find out at the end, then a second hook.""",
    "SETUP": "- Set up who, where and what is at stake, but keep one question unanswered in every scene.",
    "CORE": "- Escalate: every scene raises the danger or the mystery. End the chapter on a mini hook (a sound, a "
            "message, a door, a question) so nobody leaves.",
    "PAYOFF": "- The answer comes, with one fact nobody expected. No generic summary, no moral lecture.",
}


def plan_long(titles, history, r):
    lg = LANGS[LANG]
    longs = [h for h in history if h.get("kind") == "long"]
    key, idea = choose(history, r, avoid=1)
    key, fmt, kids = next(f for f in format_keys("long") if f[0] == key)
    best = best_titles(history, "long")
    series, episode, recaps = None, 1, []
    if key.startswith("series:"):
        series = key.split(":", 1)[1]
        past = [h for h in longs if h.get("series") == series]
        episode = len(past) + 1
        recaps = [f"Episode {h.get('episode')}: {h.get('recap', '')}" for h in past[-(12 if series in ANTHOLOGY else 6):]]
    recent = [h.get("title", "") for h in history[-40:]]
    if series in ANTHOLOGY:
        series_rule = f"""This is {series} episode {episode}: a new standalone story (a new place or legend, new
characters), told by the same calm narrator. Earlier episodes (use other places):
{chr(10).join(recaps) or '(none, this is the first episode)'}
Title format: "{series} #{episode}: <the place or legend> | <hook>" in English."""
    elif series:
        series_rule = f"""This is {series} episode {episode}. Continue the story in order from where the last episode
ended (or start from the very beginning for episode 1). Earlier episodes:
{chr(10).join(recaps) or '(none, this is the first episode)'}
Title format: "{series} Episode {episode} | <what happens>" in {lg['title']}."""
    else:
        series_rule = "Make an original story (new characters, no real people, no copyrighted characters or film names)."
    outline_prompt = f"""You run a YouTube channel of ORIGINAL AI-made horror / suspense movies. Plan the next long
video (8-12 minutes), in {lg['name']}.

Format: {fmt}
{series_rule}
{research_text(r, idea)}
Trending in {lg['country']} now (for mood and topic ideas; never copy a video):
{trend_lines(titles, 40)}

Searched most in {lg['country']} today {TOPIC_RULE}:
{trend_lines(TOPICS, 20)}

Already made, don't repeat: {'; '.join(recent) or '(nothing yet)'}

Did best on this channel so far (learn what viewers liked):
{chr(10).join('- ' + b for b in best) or '- (no data yet)'}

Make:
{TITLE_RULES}
  Titles in {lg['title']}, max 90 characters (a series keeps its title format).
- description: 5-6 lines in {lg['name']} that make people watch (the first line has the main keyword), plus 5
  hashtags. tags: 15 tags, from the keywords people search where they fit.
- style: one art style for every picture (for example "dark cinematic realistic, foggy night, cold blue and amber
  light" or "eerie Indian village at night, lantern light, film grain").
- characters: everyone who appears, each with a fixed look in English (age, face, hair, clothes, colors).
- chapters: exactly 8, each a short English summary of what happens, in 4 phases:
  1 HOOK (the first minute): opens on the most extreme moment of the story (the one the thumbnail shows), makes it
    worse with details, teases exactly what the viewer will find out at the end, then a second hook.
  2 SETUP: who, where, what is at stake.
  3-6 CORE: escalating; a twist at the midpoint (chapter 4 or 5); each chapter ends on a mini hook.
  7-8 PAYOFF: the answer, with one fact nobody expected; no generic summary{"; chapter 8 ends on a cliffhanger for the next episode" if series and series not in ANTHOLOGY else ""}.
- chapter_titles: 8 short chapter names (2-5 words each, in {lg['name']}) for YouTube's chapter list.
- recap: 2 lines in English of what happened in this video (for the next episodes).
- thumbnail: the thumbnail brief: background (the scene behind), foreground (ONE big face or object), text (max 4
  words in {lg['name']}, not the title), emotion (one), colors (2-3 hex colors that pop), variant_b (another idea
  to test), ctr_risk (what could stop the click).

Answer with only this JSON:
{{"titles": ["..."], "title": "...", "description": "...", "tags": ["..."], "style": "...",
 "characters": [{{"name": "...", "look": "..."}}], "chapters": ["..."], "chapter_titles": ["..."], "recap": "...",
 "thumbnail": {{"background": "...", "foreground": "...", "text": "...", "emotion": "...", "colors": ["#..."],
  "variant_b": "...", "ctr_risk": "..."}}}}"""
    p = ask_json(outline_prompt, lambda o: o.get("title") and len(o.get("chapters", [])) >= 5)
    p["title"] = fit_title(p, 100)
    log("titles:", p.get("titles"))
    log("thumbnail brief:", json.dumps(p.get("thumbnail"), ensure_ascii=False))
    chars = "\n".join(f"- {c.get('name')}: {c.get('look')}" for c in p.get("characters", []))
    p["scenes"] = []
    nch = len(p["chapters"])
    for n, ch in enumerate(p["chapters"]):
        phase = PHASES[min(len(PHASES) - 1, n * len(PHASES) // nch)]
        done = " ".join(s["narration"] for s in p["scenes"][-3:])
        extra = []
        if phase == "CORE" and n == nch // 2:
            extra.append("- The midpoint twist happens in this chapter: something the viewer believed turns out wrong.")
        if n == nch - 1:
            extra.append("- The last scene ends the video" + (
                " on a cliffhanger, and says the next episode comes soon" if series and series not in ANTHOLOGY else "")
                + ", with one short question that makes viewers comment (no list of like / subscribe / bell).")
        chap_prompt = f"""Write chapter {n + 1} of {nch} of the {lg['name']} video "{p['title']}".
Format: {fmt}. Art style for every picture: {p.get('style')}.
Characters (always use these looks in the pictures):
{chars}
Whole plan: {' | '.join(f'{i + 1}. {c}' for i, c in enumerate(p['chapters']))}
This chapter ({phase}): {ch}
The last lines before it: {done or '(this is the start)'}

Rules:
- 6 to 8 scenes, each 1-3 spoken sentences; this chapter together {lg['chapter_words']} words (about 75 seconds).
- Make it gripping: feelings, dialogue between the characters.
{PHASE_RULES[phase]}
{chr(10).join(extra)}
{SCENE_RULES.format(shape="Wide 16:9 cinematic", narration=lg["narration"])}

Answer with only this JSON:
{{"scenes": [{{"speaker": "narrator", "narration": "...", "image_prompt": "..."}}]}}"""
        c = ask_json(chap_prompt, scenes_ok(4))
        got = [s for s in c["scenes"] if s.get("narration") and s.get("image_prompt")][:9]
        for s in got:
            s["chapter"] = n
        p["scenes"] += got
        log(f"plan: chapter {n + 1} ({phase}): {len(got)} scenes")
        time.sleep(4)
    p.update(format=key, kids=kids, kind="long", series=series, episode=episode if series else None, lang=LANG,
             idea=idea)
    return p


# ---------- 3. Pictures ----------
def picture_pollinations(prompt, seed, path):
    q = urllib.parse.quote(prompt[:1200])
    gw, gh = (1344, 768) if LONG else (768, 1344)
    url = (f"https://image.pollinations.ai/prompt/{q}?width={gw}&height={gh}&seed={seed}&nologo=true"
           f"&model=flux&enhance=false")
    data = http(url, timeout=100)
    if len(data) < 20000 or data[:3] not in (b"\xff\xd8\xff", b"\x89PN"):
        raise RuntimeError(f"not a picture ({len(data)} bytes)")
    open(path, "wb").write(data)
    # The free tier stamps "pollinations.ai" in the bottom right corner; cut that strip off.
    from PIL import Image
    img = Image.open(path).convert("RGB")
    img.crop((0, 0, img.width, int(img.height * 0.93))).save(path, quality=95)


def picture_gemini(prompt, path):
    d = json.loads(http("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=" + GEMINI_KEY))
    models = [m["name"] for m in d.get("models", []) if "image" in m["name"] and "generateContent" in
              m.get("supportedGenerationMethods", [])]
    for model in sorted(models, reverse=True):
        try:
            body = {"contents": [{"parts": [{"text": prompt}]}], "generationConfig": {"responseModalities": ["IMAGE"]}}
            r = json.loads(http(f"https://generativelanguage.googleapis.com/v1beta/{model}:generateContent?key="
                                + GEMINI_KEY, body, timeout=120))
            for part in r["candidates"][0]["content"]["parts"]:
                if "inlineData" in part:
                    open(path, "wb").write(base64.b64decode(part["inlineData"]["data"]))
                    return
        except Exception as e:
            log("picture: gemini", model, "failed", str(e)[:200])
    raise RuntimeError("no gemini picture")


def picture_card(i, path):
    """Last resort: a soft gradient so the video still works."""
    from PIL import Image, ImageDraw
    rnd = random.Random(i * 7919)
    a = [rnd.randint(20, 120) for _ in range(3)]
    b = [rnd.randint(80, 220) for _ in range(3)]
    img = Image.new("RGB", (W, H))
    dr = ImageDraw.Draw(img)
    for y in range(H):
        t = y / H
        dr.line([(0, y), (W, y)], fill=tuple(int(a[k] + (b[k] - a[k]) * t) for k in range(3)))
    img.save(path, quality=92)


def trim_bars(img):
    """Cut the black bars some generated pictures have at the top / bottom (or sides): rows or columns with nothing
    brighter than near-black, as long as that is under a third of the picture."""
    g = img.convert("L")
    w, h = g.size
    px = g.load()

    def dark_row(y):
        return max(px[x, y] for x in range(0, w, 4)) < 28

    def dark_col(x):
        return max(px[x, y] for y in range(0, h, 4)) < 28

    top = 0
    while top < h // 3 and dark_row(top):
        top += 1
    bottom = h
    while bottom > h - h // 3 and dark_row(bottom - 1):
        bottom -= 1
    left = 0
    while left < w // 3 and dark_col(left):
        left += 1
    right = w
    while right > w - w // 3 and dark_col(right - 1):
        right -= 1
    if (top, bottom, left, right) != (0, h, 0, w) and bottom - top > h // 2 and right - left > w // 2:
        return img.crop((left, top, right, bottom))
    return img


def fit_picture(path):
    """Crop / scale any picture to exactly W x H."""
    from PIL import Image
    img = trim_bars(Image.open(path).convert("RGB"))
    r = max(W / img.width, H / img.height)
    img = img.resize((int(img.width * r + 1), int(img.height * r + 1)), Image.LANCZOS)
    x, y = (img.width - W) // 2, (img.height - H) // 2
    img.crop((x, y, x + W, y + H)).save(path, quality=93)


def reuse(src, dst, i):
    """Another part of a picture, zoomed in and mirrored, so the same picture doesn't look the same twice."""
    from PIL import Image, ImageOps
    img = Image.open(src).convert("RGB")
    w, h = int(img.width * 0.72), int(img.height * 0.72)
    x = [0, img.width - w, (img.width - w) // 2][i % 3]
    y = [(img.height - h) // 2, 0, img.height - h][i % 3]
    img = img.crop((x, y, x + w, y + h)).resize((W, H), Image.LANCZOS)
    if i % 2:
        img = ImageOps.mirror(img)
    img.save(dst, quality=93)


def pictures(p):
    """Pollinations' free tier allows about one picture at a time (402 when asked too fast) and is often slow, so
    wait between asks and stop asking when the time budget is used up. A scene with no picture of its own reuses
    the last real one, cut differently, instead of a plain card."""
    seed = random.randint(1, 10 ** 6)
    paths, kinds = [], []
    gemini_ok = bool(GEMINI_KEY)
    # PICTURE_MINUTES: test runs (upload off) wait less for the free picture service.
    budget = time.time() + float(os.environ.get("PICTURE_MINUTES") or (120 if LONG else 30)) * 60
    for i, s in enumerate(p["scenes"]):
        path = os.path.join(WORK, f"img{i:03d}.jpg")
        prompt = f"{p.get('style', '')}. {s['image_prompt']}. cinematic lighting, highly detailed"
        kind = "card"
        for attempt in range(3):
            if time.time() > budget:
                break
            try:
                picture_pollinations(prompt, seed + i, path)
                kind = "pollinations"
                break
            except Exception as e:
                log(f"picture {i}: pollinations try {attempt + 1} failed:", str(e)[:150])
                time.sleep(20 + attempt * 10)
        if kind == "card" and gemini_ok:
            try:
                picture_gemini(prompt, path)
                kind = "gemini"
            except Exception as e:
                log(f"picture {i}:", e)
                gemini_ok = False  # the free key usually has no picture quota; don't ask again
        if kind == "card":
            real = [k for k in range(i) if kinds[k] in ("pollinations", "gemini")]
            if real:
                reuse(paths[real[-1]], path, i)
                kind = "reused"
            else:
                picture_card(i, path)
        fit_picture(path)
        paths.append(path)
        kinds.append(kind)
        if kind == "pollinations":
            time.sleep(12)
    first = next((k for k, x in enumerate(kinds) if x in ("pollinations", "gemini")), None)
    if first is not None:
        for k in range(first):
            reuse(paths[first], paths[k], k)
            kinds[k] = "reused"
    log("pictures:", {k: kinds.count(k) for k in set(kinds)})
    return paths, kinds


# ---------- 4. Voice ----------
# edge-tts has two Hindi voices; pitch and speed make the other speakers. English has more voices of its own.
VOICES_EN = {
    "narrator": ("en-US-ChristopherNeural", "-6%", "-6Hz"),  # deep and calm: horror narration
    "man": ("en-US-GuyNeural", "+0%", "+0Hz"),
    "woman": ("en-US-AriaNeural", "+0%", "+0Hz"),
    "old_man": ("en-GB-OliverNeural", "-12%", "-12Hz"),
    "old_woman": ("en-GB-HollieNeural", "-10%", "-10Hz"),
    "boy": ("en-US-AnaNeural", "-4%", "-18Hz"),
    "girl": ("en-US-AnaNeural", "+0%", "+0Hz"),
    "god": ("en-US-ChristopherNeural", "-15%", "-20Hz"),
}
VOICES = {
    "narrator": ("hi-IN-MadhurNeural", "-2%", "-4Hz"),
    "man": ("hi-IN-MadhurNeural", "+4%", "+0Hz"),
    "woman": ("hi-IN-SwaraNeural", "+4%", "+0Hz"),
    "old_man": ("hi-IN-MadhurNeural", "-12%", "-14Hz"),
    "old_woman": ("hi-IN-SwaraNeural", "-10%", "-10Hz"),
    "boy": ("hi-IN-MadhurNeural", "+8%", "+30Hz"),
    "girl": ("hi-IN-SwaraNeural", "+8%", "+25Hz"),
    "god": ("hi-IN-MadhurNeural", "-15%", "-20Hz"),
}


def duration(path):
    return float(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of",
                                          "csv=p=0", path]).decode().strip())


def voices(p):
    out, kinds = [], set()
    table = VOICES_EN if LANG == "en" else VOICES
    for i, s in enumerate(p["scenes"]):
        voice, rate, pitch = table.get(s.get("speaker", "narrator"), table["narrator"])
        if not LONG:
            rate = f"{int(rate.rstrip('%')) + 8:+d}%"  # Shorts are told a little faster
        if not LONG and s.get("speaker", "narrator") == "narrator" and p.get("kids"):
            voice, rate, pitch = table["woman"]
        path = os.path.join(WORK, f"voice{i:03d}.mp3")
        ok = False
        for attempt in range(3):
            r = subprocess.run(["edge-tts", "--voice", voice, f"--rate={rate}", f"--pitch={pitch}",
                                "--text", s["narration"], "--write-media", path], capture_output=True, text=True)
            if r.returncode == 0 and os.path.exists(path) and os.path.getsize(path) > 2000:
                ok = True
                break
            log(f"voice {i}: edge-tts failed", r.stderr[-300:])
            time.sleep(3)
        if not ok:
            from gtts import gTTS
            gTTS(s["narration"], lang=LANG).save(path)
        kinds.add("edge" if ok else "gtts")
        out.append(path)
    log("voice:", kinds)
    return out, "+".join(sorted(kinds))


# ---------- 5. Video ----------
def plain(text):
    """Text for the captions / thumbnail font: no emoji (they show as boxes) and no ASS braces."""
    text = re.sub(r"[\U00010000-\U0010FFFF\u2600-\u27BF\uFE0F\u200D]", "", text)
    return re.sub(r"\s+", " ", text.replace("{", "(").replace("}", ")")).strip()


def ass_time(t):
    return f"{int(t // 3600)}:{int(t % 3600 // 60):02d}:{t % 60:05.2f}"


def ass_head(styles):
    return ["[Script Info]", "ScriptType: v4.00+", f"PlayResX: {W}", f"PlayResY: {H}", "", "[V4+ Styles]",
            "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, "
            "Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, "
            "Alignment, MarginL, MarginR, MarginV, Encoding"] + styles + [
            "", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text"]


def captions(p, durs, path, gap):
    """Shorts: 3 words at a time, big and yellow in the middle. Long: 7 words at a time at the bottom; the title
    shows for the first 5 seconds. Drawn by ffmpeg's ass filter with shaping=complex: the subtitles filter broke
    Devanagari conjuncts (अर्‌जुन for अर्जुन, कर्‌म for कर्म) in every Hindi video before Dec 21."""
    font = LANGS[LANG]["font"]
    if LONG:
        styles = [f"Style: Cap,{font},58,&H00FFFFFF,&H00FFFFFF,&H00000000,&H96000000,-1,0,0,0,100,100,0,0,"
                  "1,4,2,2,120,120,60,1",
                  f"Style: Title,{font},96,&H0000E1FF,&H00FFFFFF,&H00000000,&H96000000,-1,0,0,0,100,100,"
                  "0,0,1,6,3,8,100,100,90,1"]
        per = 7
    else:
        styles = [f"Style: Cap,{font},92,&H0000F6FF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,"
                  "1,7,3,2,70,70,560,1",
                  f"Style: Hook,{font},120,&H00FFFFFF,&H00FFFFFF,&H000000C8,&H96000000,-1,0,0,0,100,100,0,0,"
                  "1,9,4,8,60,60,260,1"]
        per = 3
    lines = ass_head(styles)
    if not LONG and p.get("hook"):
        # The hook in big white letters with a red edge at the top for the first 2.5 seconds.
        hook = plain(p['hook'])[:40]
        lines.append(f"Dialogue: 1,{ass_time(0.0)},{ass_time(2.5)},Hook,,0,0,0,,{{\\fad(0,300)}}"
                     f"{hook.upper() if LANG == 'en' else hook}")
    if LONG:
        title = plain(re.sub(r"\s*#\w+", "", p["title"]))
        lines.append(f"Dialogue: 1,{ass_time(0.3)},{ass_time(5.3)},Title,,0,0,0,,{{\\fad(300,400)}}{title}")
    t = 0.0
    for s, d in zip(p["scenes"], durs):
        words = plain(s["narration"]).split()
        if LANG == "en" and not LONG:
            words = [w.upper() for w in words]  # big capitals read faster in a Short
        chunks = [" ".join(words[k:k + per]) for k in range(0, len(words), per)] or [""]
        total = sum(len(c) for c in chunks) or 1
        c0 = t
        for c in chunks:
            c1 = c0 + (d - gap) * len(c) / total
            text = c
            lines.append(f"Dialogue: 0,{ass_time(c0)},{ass_time(c1)},Cap,,0,0,0,,{{\\fad(60,60)}}{text}")
            c0 = c1
        t += d
    open(path, "w", encoding="utf-8").write("\n".join(lines) + "\n")


def video(p, imgs, vox, path):
    gap = 0.45 if LONG else 0.35
    durs = [duration(v) + gap for v in vox]
    fps = 30 if not LONG else 25
    clips = []
    for i, (img, d) in enumerate(zip(imgs, durs)):
        clip = os.path.join(WORK, f"clip{i:03d}.mp4")
        n = int(d * fps) + 1
        # Slow zoom in or out and a little pan, different per scene, on a 2x picture so it stays sharp.
        step = 0.15 / n
        z = f"min(1.0+{step:.6f}*on,1.15)" if i % 2 == 0 else f"max(1.15-{step:.6f}*on,1.0)"
        xexpr = ["iw/2-(iw/zoom/2)", f"(iw-iw/zoom)*on/{n}", f"(iw-iw/zoom)*(1-on/{n})"][i % 3]
        vf = (f"scale={W * 2}:{H * 2},zoompan=z='{z}':x='{xexpr}':y='ih/2-(ih/zoom/2)':d={n}:s={W}x{H}:fps={fps},"
              f"format=yuv420p")
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-loop", "1", "-i", img, "-vf", vf, "-frames:v", str(n),
                        "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", clip], check=True)
        clips.append(clip)
    lst = os.path.join(WORK, "clips.txt")
    open(lst, "w").write("".join(f"file '{os.path.abspath(c)}'\n" for c in clips))
    alst = os.path.join(WORK, "voices.txt")
    pads = []
    for i, v in enumerate(vox):
        pv = os.path.join(WORK, f"pad{i:03d}.wav")
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", v, "-af", f"apad=pad_dur={gap}", "-ar", "44100",
                        "-ac", "2", pv], check=True)
        pads.append(pv)
    open(alst, "w").write("".join(f"file '{os.path.abspath(a)}'\n" for a in pads))
    ass = os.path.join(WORK, "captions.ass")
    captions(p, durs, ass, gap)
    total = sum(durs)
    # A soft tanpura-like drone (Sa and Pa) under the voice so the video isn't dead quiet between lines.
    bed = ("aevalsrc='(0.035*sin(2*PI*130.8*t)+0.02*sin(2*PI*196*t)+0.012*sin(2*PI*261.6*t))"
           f"*(0.65+0.35*sin(2*PI*0.08*t))':s=44100:d={total:.2f}")
    subprocess.run(["ffmpeg", "-v", "error", "-y",
                    "-f", "concat", "-safe", "0", "-i", lst,
                    "-f", "concat", "-safe", "0", "-i", alst,
                    "-f", "lavfi", "-i", bed,
                    "-filter_complex",
                    f"[0:v]ass='{ass}':shaping=complex[v];[2:a]aformat=channel_layouts=stereo,volume=0.6[b];"
                    f"[1:a][b]amix=inputs=2:duration=first:dropout_transition=0,loudnorm=I=-14:TP=-1.5[a]",
                    "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-preset", "medium", "-crf", "21",
                    "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", "-shortest",
                    path], check=True)
    log(f"video: {path} {total:.1f} s, {os.path.getsize(path) // 1024} KB")
    return total, durs


def ass_color(hexc):
    """#RRGGBB -> ASS &H00BBGGRR, or None."""
    m = re.fullmatch(r"#?([0-9a-fA-F]{6})", str(hexc or "").strip())
    if not m:
        return None
    x = m.group(1).upper()
    return f"&H00{x[4:6]}{x[2:4]}{x[0:2]}"


def lightness(hexc):
    x = str(hexc).strip().lstrip("#")
    r, g, b = (int(x[k:k + 2], 16) / 255 for k in (0, 2, 4))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def thumb_picture(p, path):
    """The thumbnail's own picture, from the brief: one big face or object on the right, dark room on the left for
    the words."""
    t = p.get("thumbnail") if isinstance(p.get("thumbnail"), dict) else {}
    if not t.get("foreground"):
        return False
    prompt = (f"{p.get('style', '')}. YouTube thumbnail, close-up of {t['foreground']}. Background: "
              f"{t.get('background', '')}. Emotion: {t.get('emotion', 'fear')}. Strong contrast, dramatic rim light, "
              f"sharp focus, simple composition, the subject on the right half, dark empty space on the left half. "
              f"No text, no letters, no watermark")
    for attempt in range(3):
        try:
            picture_pollinations(prompt, random.randint(1, 10 ** 6), path)
            from PIL import Image
            trim_bars(Image.open(path).convert("RGB")).save(path, quality=95)
            log("thumbnail: own picture from the brief")
            return True
        except Exception as e:
            log(f"thumbnail picture: try {attempt + 1} failed", str(e)[:150])
            time.sleep(20 + attempt * 10)
    return False


def thumbnail(p, imgs, kinds, path):
    """1280x720: the brief's own picture (else the first real scene picture) with its words big in the brief's
    brightest color (else yellow), on the left."""
    own = os.path.join(WORK, "thumb-picture.jpg")
    best = own if thumb_picture(p, own) else next(
        (im for im, k in zip(imgs, kinds) if k in ("pollinations", "gemini")), imgs[0])
    t = p.get("thumbnail") if isinstance(p.get("thumbnail"), dict) else {}
    text = plain(t.get("text") or p.get("thumbnail_text") or p["title"].split("|")[-1])[:40]
    if LANG == "en":
        text = text.upper()
    colors = [c for c in (t.get("colors") or []) if ass_color(c)]
    light = max(colors, key=lightness) if colors else None
    if not (light and lightness(light) > 0.45):
        light = "#FFEA00"  # the brief's colors are too dark for words on a dark picture
    color = ass_color(light)
    ass = os.path.join(WORK, "thumb.ass")
    lines = ["[Script Info]", "ScriptType: v4.00+", "PlayResX: 1280", "PlayResY: 720", "", "[V4+ Styles]",
             "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, "
             "Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, "
             "Alignment, MarginL, MarginR, MarginV, Encoding",
             f"Style: T,{LANGS[LANG]['font']},{140 if LANG == 'en' else 116},{color},&H00FFFFFF,&H00000000,&HA0000000,"
             "-1,0,0,0,100,100,0,0,1,10,6,4,56,560,40,1", "", "[Events]",
             "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
             f"Dialogue: 0,0:00:00.00,0:00:05.00,T,,0,0,0,,{text}"]
    open(ass, "w", encoding="utf-8").write("\n".join(lines) + "\n")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", best, "-vf",
                    "scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,"
                    f"eq=saturation=1.25:contrast=1.08,ass='{ass}':shaping=complex", "-frames:v", "1", "-q:v", "3", path],
                   check=True)
    log("thumbnail:", text, "color", light)


def chapter_list(p, durs):
    """YouTube's chapter list for the description: '0:00 Name' per chapter (needs 3+, each 10 s or more)."""
    names = p.get("chapter_titles") or []
    starts, t = {}, 0.0
    for s, d in zip(p["scenes"], durs):
        starts.setdefault(s.get("chapter", 0), t)
        t += d
    rows = sorted(starts.items())
    if len(rows) < 3 or any(b[1] - a[1] < 10 for a, b in zip(rows, rows[1:])):
        return ""
    out = []
    for n, st in rows:
        name = plain(names[n]) if n < len(names) and names[n] else f"Part {n + 1}"
        out.append(f"{int(st // 60)}:{int(st % 60):02d} {name}")
    out[0] = "0:00" + out[0][out[0].index(" "):]
    return "\n".join(out)


# ---------- 6. Upload (after the owner linked the channel with youtube_login.py) ----------
_token = [None, 0.0]


def access_token():
    """A fresh access token: the browser login (token2.enc, may also reply to comments) first, else the TV login."""
    if _token[0] and time.time() < _token[1]:
        return _token[0]
    for name, id_env, secret_env in (("token2.enc", "YT_DESKTOP_ID", "YT_DESKTOP_SECRET"),
                                     ("token.enc", "YT_CLIENT_ID", "YT_CLIENT_SECRET")):
        tok = os.path.join(STATE, name)
        cid, secret = os.environ.get(id_env, ""), os.environ.get(secret_env, "")
        if not (os.path.exists(tok) and cid and secret):
            continue
        refresh = subprocess.run(["openssl", "enc", "-d", "-aes-256-cbc", "-pbkdf2", "-a", "-A", "-in", tok,
                                  "-pass", "env:" + secret_env], capture_output=True, text=True).stdout.strip()
        if not refresh:
            log(f"upload: the saved login {name} can't be read; run the YouTube login again")
            continue
        try:
            d = json.loads(http("https://oauth2.googleapis.com/token", urllib.parse.urlencode(
                {"client_id": cid, "client_secret": secret, "refresh_token": refresh,
                 "grant_type": "refresh_token"}).encode(),
                headers={"Content-Type": "application/x-www-form-urlencoded"}))
        except urllib.error.HTTPError as e:
            log(f"LOGIN EXPIRED ({name}): run this workflow by hand with 'login' ticked", e.code,
                e.read().decode(errors="replace")[:200])
            continue
        _token[:] = [d["access_token"], time.time() + int(d.get("expires_in", 3600)) - 120]
        return d["access_token"]
    return None


def upload(p, path, thumb):
    token = access_token()
    if not token:
        log("upload: channel not linked yet (secrets YT_CLIENT_ID / YT_CLIENT_SECRET, then the YouTube login)")
        return None
    desc = p.get("description", "") + "\n\nThis story, its pictures and its voices are made with AI."
    lang = p.get("lang", "hi")
    # YouTube allows 500 characters of tags in all.
    tags, size = [], 0
    for t in p.get("tags", []):
        t = str(t).replace("#", "").replace("<", "").replace(">", "").strip()
        if t and size + len(t) + 3 <= 480:
            tags.append(t)
            size += len(t) + 3
    meta = {"snippet": {"title": p["title"][:100], "description": desc[:4900], "tags": tags[:30],
                        "categoryId": "1", "defaultLanguage": lang, "defaultAudioLanguage": lang},
            # containsSyntheticMedia: YouTube's "altered or synthetic content" label, required for AI-made videos.
            "status": {"privacyStatus": "public", "selfDeclaredMadeForKids": bool(p.get("kids")),
                       "containsSyntheticMedia": True}}
    size = os.path.getsize(path)
    req = urllib.request.Request(
        "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
        data=json.dumps(meta).encode(), method="POST",
        headers={"Authorization": "Bearer " + token, "Content-Type": "application/json; charset=UTF-8",
                 "X-Upload-Content-Type": "video/mp4", "X-Upload-Content-Length": str(size)})
    with urllib.request.urlopen(req, timeout=60) as r:
        loc = r.headers["Location"]
    with open(path, "rb") as f:
        req = urllib.request.Request(loc, data=f, method="PUT",
                                     headers={"Authorization": "Bearer " + token, "Content-Type": "video/mp4",
                                              "Content-Length": str(size)})
        with urllib.request.urlopen(req, timeout=1800) as r:
            v = json.loads(r.read())
    url = ("https://youtube.com/shorts/" if not LONG else "https://youtu.be/") + v["id"]
    log("UPLOADED", url, "privacy:", v.get("status", {}).get("privacyStatus"))
    if v.get("status", {}).get("privacyStatus") != "public":
        # Google keeps uploads from an API project it hasn't audited private; ask once more in case it allows it.
        try:
            r = json.loads(http("https://www.googleapis.com/youtube/v3/videos?part=status",
                                {"id": v["id"], "status": {"privacyStatus": "public",
                                                           "selfDeclaredMadeForKids": bool(p.get("kids")),
                                                           "containsSyntheticMedia": True}},
                                headers={"Authorization": "Bearer " + token}, method="PUT"))
            log("privacy now:", r.get("status", {}).get("privacyStatus"))
        except urllib.error.HTTPError as e:
            log("privacy: can't make it public", e.code, e.read().decode(errors="replace")[:300])
    if thumb and os.path.exists(thumb):
        try:
            http(f"https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId={v['id']}",
                 open(thumb, "rb").read(), headers={"Authorization": "Bearer " + token, "Content-Type": "image/jpeg"})
            log("thumbnail: set")
        except urllib.error.HTTPError as e:
            # Custom thumbnails need a phone-verified channel (youtube.com/verify), else 403.
            log("thumbnail: not set", e.code, e.read().decode(errors="replace")[:300])
    return v["id"]


def upload_pending(history):
    """Videos that were made but not uploaded (the login had expired, YouTube was down…) go up now, from their copy
    in the release youtube-videos: at most 3 a run, made in the last 10 days, 3 tries each."""
    now = datetime.now(timezone.utc)
    todo = [h for h in history if not h.get("youtube") and h.get("file") and h.get("tries", 0) < 3
            and (now - datetime.strptime(h["date"], "%Y%m%d-%H%M").replace(tzinfo=timezone.utc)).days <= 10][-3:]
    if not todo or not access_token():
        return
    global LONG
    for h in todo:
        base = h["file"][:-4]
        d = os.path.join(WORK, "pending")
        os.makedirs(d, exist_ok=True)
        r = subprocess.run(["gh", "release", "download", "youtube-videos", "-D", d, "--clobber",
                            "-p", base + ".mp4", "-p", base + ".json", "-p", base + ".jpg"], capture_output=True,
                           text=True)
        if not os.path.exists(os.path.join(d, base + ".json")):
            log("pending:", base, "has no copy in the release", r.stderr[-200:])
            h["tries"] = 3
            continue
        p = json.load(open(os.path.join(d, base + ".json"), encoding="utf-8"))
        h["tries"] = h.get("tries", 0) + 1
        was, LONG = LONG, h.get("kind") == "long"
        try:
            h["youtube"] = upload(p, os.path.join(d, base + ".mp4"), os.path.join(d, base + ".jpg") if LONG else None)
            log("pending: uploaded", base, h["youtube"])
        except urllib.error.HTTPError as e:
            log("pending: upload failed", base, e.code, e.read().decode(errors="replace")[:500])
        except Exception as e:
            log("pending: upload failed", base, e)
        LONG = was


# ---------- 7. Replies to comments ----------
def reply_text(title, comment):
    """A short friendly reply in the commenter's own language, or None for spam / abuse / links."""
    prompt = f"""You run a YouTube channel of AI-made horror / suspense stories in Hindi and English. A viewer
commented on the video "{title}".
Comment: {comment[:600]}

Write the channel's reply: warm, natural, 1-2 short sentences (max 25 words), in the same language and script as
the comment (Hindi, Hinglish or English). Thank them or answer their question; if they ask for a part 2 or a topic,
say it is coming soon. No links, no hashtags, at most one emoji, don't ask for likes or subscriptions.
If the comment is spam, abuse, a link, an ad or makes no sense, the reply is "SKIP".
Answer with only this JSON: {{"reply": "..."}}"""
    p = ask_json(prompt, lambda o: isinstance(o.get("reply"), str) and o["reply"].strip())
    r = p["reply"].strip()
    if r.upper().startswith("SKIP") or "http" in r.lower() or len(r) > 300:
        return None
    return r


def reply_comments(history, limit=60):
    """Answers new top-level comments on the channel's videos that have no reply from the channel yet."""
    token = access_token()
    if not token:
        return
    auth = {"Authorization": "Bearer " + token}
    path = os.path.join(STATE, "replied.json")
    try:
        replied = set(json.load(open(path)))
    except Exception:
        replied = set()
    try:
        me = json.loads(http("https://www.googleapis.com/youtube/v3/channels?part=id&mine=true", headers=auth))
        mine = me["items"][0]["id"]
        d = json.loads(http("https://www.googleapis.com/youtube/v3/commentThreads?part=snippet,replies&maxResults=100"
                            "&order=time&allThreadsRelatedToChannelId=" + mine, headers=auth))
    except Exception as e:
        log("comments: can't read", getattr(e, "code", ""), e.read().decode(errors="replace")[:300]
            if hasattr(e, "read") else e)
        return
    titles = {h.get("youtube"): h.get("title", "") for h in history}
    done = 0
    for th in d.get("items", []):
        top = th["snippet"]["topLevelComment"]["snippet"]
        if th["id"] in replied or top.get("authorChannelId", {}).get("value") == mine:
            continue
        if any(c["snippet"].get("authorChannelId", {}).get("value") == mine
               for c in th.get("replies", {}).get("comments", [])):
            replied.add(th["id"])
            continue
        if done >= limit:
            break
        text = top.get("textOriginal") or top.get("textDisplay") or ""
        try:
            r = reply_text(titles.get(th["snippet"].get("videoId"), ""), text)
        except Exception as e:
            log("comments: no reply text", e)
            break
        replied.add(th["id"])
        if not r:
            log("comments: skipped", text[:80])
            continue
        try:
            http("https://www.googleapis.com/youtube/v3/comments?part=snippet",
                 {"snippet": {"parentId": th["id"], "textOriginal": r}}, headers=auth)
            done += 1
            log(f"comments: replied  {text[:70]!r}  ->  {r!r}")
        except urllib.error.HTTPError as e:
            log("comments: reply failed", e.code, e.read().decode(errors="replace")[:400])
            replied.discard(th["id"])
            break
        time.sleep(3)
    json.dump(sorted(replied)[-3000:], open(path, "w"))
    log(f"comments: {done} replies, {len(d.get('items', []))} threads read")


def make_private(history, keep_views=2):
    """Owner, Nov 4: hide the weak old videos (fewer than `keep_views` views). Private, not deleted, so any of them
    can go public again in YouTube Studio."""
    token = access_token()
    if not token:
        return
    n = 0
    for h in history:
        if not h.get("youtube") or h.get("private") or (h.get("views") or 0) >= keep_views:
            continue
        try:
            http("https://www.googleapis.com/youtube/v3/videos?part=status",
                 {"id": h["youtube"], "status": {"privacyStatus": "private",
                                                 "selfDeclaredMadeForKids": h.get("format", "").startswith("cartoon"),
                                                 "containsSyntheticMedia": True}},
                 headers={"Authorization": "Bearer " + token}, method="PUT")
            h["private"] = True
            n += 1
            log("private:", h["youtube"], h["title"][:60])
        except urllib.error.HTTPError as e:
            log("private failed:", h["youtube"], e.code, e.read().decode(errors="replace")[:300])
    log(f"private: {n} videos hidden")


def delete_all(history):
    """Owner, Nov 4: "saare delete kr de ek baar". Deletes every upload from YouTube (copies stay in the release
    youtube-videos); history keeps them as `deleted`, so topics still don't repeat."""
    token = access_token()
    if not token:
        return
    n = 0
    for h in history:
        if not h.get("youtube") or h.get("deleted"):
            continue
        req = urllib.request.Request("https://www.googleapis.com/youtube/v3/videos?id=" + h["youtube"], method="DELETE",
                                     headers={"Authorization": "Bearer " + token, "User-Agent": UA})
        try:
            urllib.request.urlopen(req, timeout=60).read()
            h["deleted"] = True
            n += 1
            log("deleted:", h["youtube"], h["title"][:60])
        except urllib.error.HTTPError as e:
            if e.code == 404:
                h["deleted"] = True
            log("delete failed:", h["youtube"], e.code, e.read().decode(errors="replace")[:300])
    log(f"deleted: {n} videos")


def pick_lang(history):
    """--lang hi / en; auto = the other language than the last video of this kind (old videos are Hindi)."""
    if LANG_ARG in LANGS:
        return LANG_ARG
    mine = [h for h in history if h.get("kind", "short") == KIND]
    last = mine[-1].get("lang", "hi") if mine else "en"
    return "en" if last == "hi" else "hi"


def main():
    global LANG
    history = load_history()
    if "--delete-all" in sys.argv:
        delete_all(history)
        json.dump(history[-500:], open(os.path.join(STATE, "history.json"), "w", encoding="utf-8"),
                  ensure_ascii=False, indent=1)
        return
    if "--cleanup" in sys.argv:
        channel_stats(history)
        make_private(history)
        json.dump(history[-500:], open(os.path.join(STATE, "history.json"), "w", encoding="utf-8"),
                  ensure_ascii=False, indent=1)
        return
    if "--comments" in sys.argv:
        reply_comments(history)
        return
    if "--upload" in sys.argv:
        upload_pending(history)
    LANG = pick_lang(history)
    log("language:", LANGS[LANG]["name"], "| kind:", KIND)
    channel_stats(history)
    titles = trends()
    r = research(history)
    p = plan_long(titles, history, r) if LONG else plan_short(titles, history, r)
    log("plan:", KIND, LANG, p["format"], "|", p["title"], "|", len(p["scenes"]), "scenes")
    for s in p["scenes"]:
        log(f"  [{s.get('speaker', 'narrator')}]", s["narration"])
    imgs, kinds = pictures(p)
    vox, vkind = voices(p)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M")
    base = os.path.join(OUT, f"{KIND}-{stamp}")
    secs, durs = video(p, imgs, vox, base + ".mp4")
    if LONG:
        chapters = chapter_list(p, durs)
        if chapters:
            p["description"] = p.get("description", "").rstrip() + "\n\n" + chapters
            log("chapters:", chapters.replace("\n", " | "))
        thumbnail(p, imgs, kinds, base + ".jpg")
    else:
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", imgs[0], "-vf", "scale=540:-2", base + ".jpg"])
    vid = None
    if "--upload" in sys.argv:
        try:
            vid = upload(p, base + ".mp4", base + ".jpg" if LONG else None)
        except urllib.error.HTTPError as e:
            log("upload failed:", e.code, e.read().decode(errors="replace")[:1500])
        except Exception as e:
            log("upload failed:", e)
    entry = {"date": stamp, "kind": KIND, "lang": LANG, "format": p["format"], "title": p["title"],
             "seconds": round(secs, 1), "pictures": {k: kinds.count(k) for k in set(kinds)}, "voice": vkind,
             "youtube": vid, "file": os.path.basename(base) + ".mp4"}
    if p.get("idea"):
        entry["idea"] = {k: p["idea"].get(k) for k in ("type", "keyword")}
    if p.get("series"):
        entry.update(series=p["series"], episode=p["episode"], recap=p.get("recap", ""))
    # A series episode that didn't upload is not counted, so the next run makes it again.
    if not (p.get("series") and "--upload" in sys.argv and not vid):
        history.append(entry)
        if p.get("idea"):
            idea_used()
    json.dump(history[-500:], open(os.path.join(STATE, "history.json"), "w", encoding="utf-8"), ensure_ascii=False,
              indent=1)
    json.dump(p, open(base + ".json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    log("VIDEO MADE", json.dumps(entry, ensure_ascii=False))


if __name__ == "__main__":
    main()
