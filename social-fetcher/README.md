# Social Fetcher — local video downloader & Whisper transcriber

<p align="center"><img src="assets/logo.png" alt="Social Fetcher logo" width="320" /></p>

Chrome extension (Manifest V3) + local FastAPI backend. Detects videos on
Instagram, Facebook, LinkedIn, X, Pinterest and YouTube, shows a four-icon toolbar
(Download, MP3, Transcribe) on each video, and a side panel with detected videos,
transcription history and backend status. Everything runs on your machine:
no upload, no paid API.

## Install in one prompt (with Claude Code or any coding agent)

Paste this into your agent, in an empty folder:

```text
Install Social Fetcher from https://github.com/YOUR-GITHUB-USER/social-fetcher.
Clone it, read social-fetcher/CLAUDE.md, and follow it. Install what is missing (FFmpeg, Python, Deno),
start the backend in the background, then tell me how to load the extension in Chrome.
```

The agent runs `./install.sh`, which installs the tools, sets up the Python environment and starts the
backend as a background service that comes back after every login. You do one thing yourself:
Chrome's `chrome://extensions` → **Developer mode** → **Load unpacked** → pick the `extension/` folder
(Chrome does not let anything else do that for you).

No agent? Run it yourself: `git clone … && cd social-fetcher/social-fetcher && ./install.sh`.
`./install.sh --status` checks the server and `./install.sh --uninstall` removes the background service.

## Architecture

```
┌──────────────── Chrome ────────────────┐        ┌────────── Local backend (127.0.0.1:8765) ──────────┐
│ content/detector.js  find <video>,     │        │ app/main.py      FastAPI routes                    │
│   platform permalink, MutationObserver │        │ app/jobs.py      background job queue + progress   │
│ content/toolbar.js   4-icon overlay    │        │ app/media.py     yt-dlp probe/download, ffmpeg     │
│        │ chrome.runtime messages       │  HTTP  │ app/transcriber.py faster-whisper (local Whisper)  │
│ background.js  single gateway to API ──┼───────▶│ app/db.py        SQLite: history + download cache  │
│   per-tab video registry, job polling  │        │ app/config.py    paths, model, port (env vars)     │
│ sidepanel/     detected / history /    │        └────────────────────────────────────────────────────┘
│   status UI                            │
└────────────────────────────────────────┘
```

Flow for one click:

1. Content script posts `{action, video}` to the service worker.
2. Service worker calls `POST /download` or `POST /transcribe` → gets `job_id`.
3. Service worker polls `GET /jobs/{id}` every second, forwards progress to the
   toolbar and the side panel.
4. Download: Chrome saves the file to its download folder, with its usual download bubble and "Show in folder" (the side panel has the same link). Transcribe: transcript is stored in
   SQLite and shown in the side panel.

Content scripts never call the backend: the service worker and the side panel do, so web pages cannot reach it.

### Thumbnails

Instagram only. Open a profile's Reels page (`instagram.com/<username>/reels/`), hover a reel and click the
image icon, or press **Download** on its row in the side panel (titled with the caption's first line).
It saves that reel's cover in the highest resolution Instagram offers, not the video.

### How a video is fetched

- **X, Facebook, Pinterest, YouTube:** the extension sends the **post link**. The backend
  runs **yt-dlp** on it, picks the best video and audio streams and merges them with
  **FFmpeg** (MP4). Pinterest carousel pins that yt-dlp cannot parse fall back to
  Pinterest's public pin data. YouTube needs `deno` on PATH (yt-dlp's challenge solver).
- **Instagram:** Instagram refuses anonymous downloads, so the content script asks
  Instagram's own media API (`/api/v1/media/{id}/info/`) with **your signed-in session**,
  the same call the website makes. It reads the DASH manifest (up to 1080p video plus a
  separate audio track) and sends those stream URLs to the backend, which merges them.
- **LinkedIn:** LinkedIn blocks server requests (HTTP 999). The player's poster names the
  video asset; its MP4 URLs come from the page's own data or, for posts loaded while
  scrolling, from `content/page-hook.js`, which reads (never changes) LinkedIn's feed
  responses.
- Signed CDN URLs are fetched by FFmpeg with a network-only protocol whitelist, so a URL
  from the browser can never make the backend read a local file.
- If the `<video>` has a plain `https://…mp4` source, that URL is used as a fallback.
- Videos protected by DRM (Encrypted Media Extensions) are refused. Private,
  paywalled or login-only posts fail with a clear message. Use **"Transcribe a
  local file"** in the side panel for videos you own.
- Downloads are cached; asking again reuses the cached file.
- Instagram, YouTube and some LinkedIn videos are VP9/AV1. They are converted to H.264 so QuickTime and Photos can play them.
- Pages that were already open when the extension was installed or reloaded get the toolbar without a refresh.

### Platform detection notes

| Platform  | Player                        | Permalink found from                        |
|-----------|-------------------------------|---------------------------------------------|
| Instagram | `<video src="blob:">`         | `a[href*="/reel/"]`, `/p/` in the `<article>`; page URL for the centred video on `/reels/` |
| Facebook  | `blob:` MSE                   | `a[href*="/videos/"]`, `/reel/`, `/watch`   |
| LinkedIn  | `blob:` HLS (video.js)        | asset id from `[data-testid="poster-background"]` |
| X         | `blob:` HLS                   | `a[href*="/status/"]` in the `<article>`    |
| Pinterest | HLS / mp4                     | `a[href*="/pin/"]`, page URL on `/pin/` page |
| YouTube   | `blob:` MSE                   | `#movie_player` on `/watch`, centred Short, preview card link |

All sites are single-page apps with infinite scroll. The detector uses a
`MutationObserver` plus a URL-change check, and re-scans when videos start
playing (lazy players).

## Folder layout

```
backend/
  app/            FastAPI app, split per concern (see above)
  tests/          pytest suite (uses a generated test video, no network)
  requirements.txt
  run.sh          start the server
extension/
  manifest.json
  background.js   service worker: API gateway, tab registry, job polling
  content/        detector.js, toolbar.js, content.css
  sidepanel/      index.html, sidepanel.js, sidepanel.css
  icons/
```

## Setup

`./install.sh` does all of this for you (see above). By hand, you need macOS/Linux, Python 3.10–3.13,
FFmpeg, and Deno for YouTube:

```bash
cd backend
python3.13 -m venv .venv
.venv/bin/pip install -r requirements.txt
./run.sh
```

Then in Chrome: `chrome://extensions` → Developer mode → **Load unpacked** →
choose the `extension/` folder. Pin the icon; clicking it opens the side panel.

### Settings (env vars for `run.sh`)

| Var | Default | Meaning |
|-----|---------|---------|
| `SF_PORT` | `8765` | API port (change `API` in `extension/background.js` too) |
| `SF_WHISPER_MODEL` | `large-v3-turbo` | `tiny`, `base`, `small`, `medium`, `large-v3`, `large-v3-turbo` (use `small` on slow machines) |
| `SF_DEVICE` | `auto` | `cuda` when available, else `cpu`. `mps` uses the Apple GPU (experimental, ~1.5x faster) |
| `SF_DOWNLOAD_DIR` | `~/Downloads` | where videos are saved when the backend is called without the extension (the extension itself saves through Chrome) |
| `SF_GEMINI_MODEL` | `gemini-2.5-flash` | model for the optional Gemini pass (see below) |
| `SF_COOKIES_BROWSER` | unset | e.g. `chrome`: lets yt-dlp use **your own** login for posts you can already see |

The first transcription downloads the Whisper model (~1.6 GB for `large-v3-turbo`, ~460 MB for `small`).

## Optional: more accurate transcripts with your own Gemini key

By default nothing leaves your machine. If you paste a Gemini API key into the side panel
(**More accurate transcripts** box), each transcription becomes two passes: Whisper writes a draft locally,
then Gemini listens to the audio and corrects the draft (misheard words, names, punctuation, speech Whisper
skipped), keeping the language and script as spoken. With a key saved, **the audio of the videos you transcribe is sent to Google**.

- The key is stored in `chrome.storage.local` (this browser only) and sent to the local backend as the
  `X-Gemini-Key` header for transcription requests only. The backend never stores or logs it.
- If Gemini fails (bad key, quota, no network, odd answer), you still get the Whisper transcript, with a note.
- Transcripts made this way are marked "Refined with Gemini". Re-transcribing a Whisper-only video with a key saved upgrades it.
- Audio over about 14 MB (roughly 40 minutes) is checked as text only, without the audio.

## Tests

```bash
cd backend && .venv/bin/pytest -q
```

## Responsible use

Download or transcribe only videos you own or have permission to use. The tool
does not bypass DRM, paywalls or private accounts.
