"""Media access: yt-dlp for probing/downloading, FFmpeg for merging and audio extraction."""
import hashlib
import json
import re
import shutil
import subprocess
import unicodedata
import urllib.request
from pathlib import Path
from urllib.parse import quote, urlparse

import yt_dlp

from . import config, db
from .jobs import Job, UserError

PLATFORMS = {
    "instagram.com": "Instagram",
    "facebook.com": "Facebook",
    "fb.watch": "Facebook",
    "linkedin.com": "LinkedIn",
    "x.com": "X",
    "twitter.com": "X",
    "pinterest.": "Pinterest",
    "pin.it": "Pinterest",
}


def platform_of(url: str | None) -> str:
    host = urlparse(url or "").netloc.lower()
    return next((name for key, name in PLATFORMS.items() if key in host), "Web")


def _check_url(url: str):
    if urlparse(url).scheme not in ("http", "https"):
        raise UserError("Only http(s) URLs can be processed. blob: players need the post link.")


class _QuietLogger:
    # yt-dlp prints errors to stderr even when quiet; they already reach the UI via exceptions.
    def debug(self, msg): pass
    info = warning = error = debug


def _ydl_opts(**extra) -> dict:
    opts = {
        "logger": _QuietLogger(),
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,  # progress reaches the extension via hooks; keep the terminal clean
        "noplaylist": True,
        "ffmpeg_location": config.FFMPEG,
        "socket_timeout": 30,
        "retries": 3,
        "fragment_retries": 3,
    }
    if config.COOKIES_BROWSER:
        # The user's own browser session: same access they already have, nothing more.
        opts["cookiesfrombrowser"] = (config.COOKIES_BROWSER,)
    opts.update(extra)
    return opts


def _friendly(err: Exception) -> UserError:
    msg = re.sub(r"\x1b\[[0-9;]*m", "", str(err))  # yt-dlp colours its errors
    low = msg.lower()
    if "drm" in low:
        return UserError("This video is DRM-protected and cannot be downloaded.")
    if any(s in low for s in ("login", "log in", "private", "cookies", "rate-limit", "authentication")):
        return UserError(
            "The platform requires you to be signed in to access this video. "
            "If you can see it in Chrome, start the backend with SF_COOKIES_BROWSER=chrome, "
            "or save the video yourself and use 'Transcribe a local file'."
        )
    if "unsupported url" in low:
        return UserError("No downloadable video found at this link.")
    if "unavailable" in low or "404" in low:
        return UserError("The video is unavailable (removed, restricted, or region-blocked).")
    return UserError(re.sub(r"^ERROR:\s*", "", msg.splitlines()[0])[:300])


def _pinterest_fallback(url: str) -> tuple[str, dict] | None:
    """Video URL of a pin yt-dlp cannot parse (e.g. a video inside a carousel pin).

    Reads Pinterest's public pin endpoint, the same one its logged-out pin page uses.
    """
    m = re.search(r"/pin/(\d+)", url)
    if not m:
        return None
    data = quote(json.dumps({"options": {"field_set_key": "unauth_react_main_pin", "id": m.group(1)}}))
    req = urllib.request.Request(
        f"https://www.pinterest.com/resource/PinResource/get/?data={data}",
        headers={"X-Pinterest-PWS-Handler": "www/pin/[id].js", "User-Agent": "Mozilla/5.0"},
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            pin = json.load(r)["resource_response"]["data"]
    except Exception:
        return None

    lists = []
    def walk(o):
        if isinstance(o, dict):
            if isinstance(o.get("video_list"), dict):
                lists.append(o["video_list"])
            for v in o.values():
                walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)
    walk(pin)
    for vl in lists:
        # HLS first: it carries every quality. Otherwise the widest MP4.
        hls = [v["url"] for k, v in vl.items() if k.startswith("V_HLS") and v.get("url")]
        mp4 = sorted((v for v in vl.values() if str(v.get("url", "")).endswith(".mp4")),
                     key=lambda v: v.get("width") or 0, reverse=True)
        target = (hls or [v["url"] for v in mp4] or [None])[0]
        if target:
            title = (pin.get("title") or pin.get("grid_title") or pin.get("description") or "").strip().split("\n")[0][:80]
            thumb = (pin.get("images") or {}).get("orig", {}).get("url")
            return target, {"title": title or None, "thumbnail": thumb}
    return None


def _label_dash_segments(info: dict):
    """LinkedIn's DASH manifests type segments as 'video/iso.segment'; yt-dlp then derives an
    unknown file extension and refuses it. DASH segments are fragmented MP4, so name them so.
    Only formats downloaded as DASH segments are touched; the safety check stays on elsewhere."""
    for f in info.get("formats") or []:
        if f.get("protocol") == "http_dash_segments" and f.get("ext") not in ("mp4", "m4a", "webm"):
            f["ext"] = "m4a" if f.get("vcodec") == "none" else "mp4"
    for e in info.get("entries") or []:
        if isinstance(e, dict):
            _label_dash_segments(e)


def _extract(url: str, **opts) -> dict:
    _check_url(url)
    try:
        with yt_dlp.YoutubeDL(_ydl_opts(**opts)) as ydl:
            info = ydl.extract_info(url, download=False, process=False)
            _label_dash_segments(info)
            info = ydl.process_ie_result(info, download=opts.get("_download", False))
    except yt_dlp.utils.DownloadError as e:
        fb = "no video formats" in str(e).lower() and platform_of(url) == "Pinterest" and _pinterest_fallback(url)
        if not fb:
            raise _friendly(e) from e
        direct, meta = fb
        info = _extract(direct, **opts)
        info.update({k: v for k, v in meta.items() if v})
    if info.get("_type") == "playlist":  # posts with several clips: take the first video
        entries = [e for e in info.get("entries") or [] if e]
        if not entries:
            raise UserError("No video found in this post.")
        info = entries[0]
    return info


def probe(url: str) -> dict:
    """Metadata and the list of available qualities, without downloading."""
    info = _extract(url)
    if any(f.get("has_drm") for f in info.get("formats") or []):
        raise UserError("This video is DRM-protected and cannot be downloaded.")
    heights = sorted(
        {f["height"] for f in info.get("formats") or [] if f.get("height") and f.get("vcodec") != "none"},
        reverse=True,
    )
    return {
        "url": url,
        "platform": platform_of(url),
        "title": info.get("title"),
        "thumbnail": info.get("thumbnail"),
        "duration": info.get("duration"),
        "uploader": info.get("uploader"),
        "qualities": heights,
    }


def thumbnail_candidates(url: str) -> tuple[list[str], str | None]:
    """Thumbnail URLs for a post, best first (yt-dlp lists them worst to best), and the post title."""
    info = _extract(url)
    # JPEG wins a tie with WebP of the same size: no re-encode needed.
    # X lists its "orig" size without dimensions, below "large": put the original first.
    ranked = sorted(info.get("thumbnails") or [], reverse=True, key=lambda t: (
        "name=orig" in (t.get("url") or ""), t.get("preference") or 0,
        (t.get("width") or 0) * (t.get("height") or 0), ".jpg" in (t.get("url") or "")))
    urls = [t.get("url") for t in ranked]
    if info.get("thumbnail") not in urls:  # set by a fallback (e.g. Pinterest's original image): best we have
        urls.insert(0, info.get("thumbnail"))
    else:
        urls.append(info.get("thumbnail"))
    return [u for u in dict.fromkeys(urls) if u and u.startswith(("http://", "https://"))], info.get("title")


MAX_IMAGE = 25 * 1024 * 1024


def fetch_thumbnail(urls: list[str], job: Job, key: str) -> Path:
    """Download the first thumbnail URL that works. WebP/AVIF become JPEG so every viewer opens them."""
    ck = hashlib.sha1(f"thumb|{key}".encode()).hexdigest()
    cached = db.cache_get(ck)
    if cached and Path(cached["path"]).exists():
        return Path(cached["path"])
    out_dir = config.CACHE_DIR / ck
    out_dir.mkdir(parents=True, exist_ok=True)
    for i, url in enumerate(urls[:8]):
        _check_url(url)
        job.update("Downloading thumbnail", 0.2 + 0.6 * i / max(len(urls), 1))
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=30) as r:
                ctype = (r.headers.get("Content-Type") or "").split(";")[0].strip().lower()
                data = r.read(MAX_IMAGE + 1)
        except Exception:
            continue  # e.g. YouTube's maxresdefault is missing on older videos: try the next size
        if not ctype.startswith("image/") or not data or len(data) > MAX_IMAGE:
            continue
        ext = {"image/jpeg": ".jpg", "image/jpg": ".jpg", "image/png": ".png"}.get(ctype)
        raw = out_dir / f"raw{ext or '.img'}"
        raw.write_bytes(data)
        if ext:
            path = raw
        else:
            path = out_dir / "thumbnail.jpg"
            proc = subprocess.run([config.FFMPEG, "-nostdin", "-y", "-v", "error", "-i", str(raw), "-frames:v", "1",
                                   "-q:v", "2", str(path)], capture_output=True)
            raw.unlink(missing_ok=True)
            if proc.returncode != 0:
                continue
        db.cache_put(ck, str(path), None)
        return path
    shutil.rmtree(out_dir, ignore_errors=True)
    raise UserError("No thumbnail could be downloaded for this video.")


def _format_selector(height: int | None, audio_only: bool) -> str:
    if audio_only:
        return "bestaudio/best"
    if height:
        return f"bestvideo[height<={height}]+bestaudio/best[height<={height}]/best"
    return "bestvideo+bestaudio/best"


def fetch(url: str, job: Job, height: int | None = None, audio_only: bool = False,
          progress_span: tuple[float, float] = (0.0, 1.0)) -> tuple[Path, dict]:
    """Download (or reuse a cached copy of) the media. Returns (path, info)."""
    fmt = _format_selector(height, audio_only)
    key = hashlib.sha1(f"{url}|{fmt}".encode()).hexdigest()
    cached = db.cache_get(key)
    if cached and Path(cached["path"]).exists():
        job.update("Using cached copy", progress_span[1])
        return Path(cached["path"]), {"title": cached["title"], "cached": True}

    lo, hi = progress_span
    out_dir = config.CACHE_DIR / key
    out_dir.mkdir(parents=True, exist_ok=True)
    streams = {"n": 0}

    def hook(d):
        if d["status"] == "downloading":
            total = d.get("total_bytes") or d.get("total_bytes_estimate")
            frac = (d.get("downloaded_bytes", 0) / total) if total else 0
            # Separate video + audio streams arrive one after another: split the bar.
            part = 0.85 * frac if streams["n"] == 0 else 0.85 + 0.1 * frac
            job.update(f"Downloading {d.get('_percent_str', '').strip()}", lo + (hi - lo) * part)
        elif d["status"] == "finished":
            streams["n"] += 1

    def pp_hook(d):
        if d["status"] == "started" and d.get("postprocessor") in ("Merger", "FFmpegMerger"):
            job.update("Merging audio and video (FFmpeg)", lo + (hi - lo) * 0.96)

    job.update("Fetching video info", lo)
    try:
        info = _extract(
            url,
            _download=True,
            format=fmt,
            outtmpl=str(out_dir / "media.%(ext)s"),
            merge_output_format=None if audio_only else "mp4",
            progress_hooks=[hook],
            postprocessor_hooks=[pp_hook],
        )
    except UserError:
        shutil.rmtree(out_dir, ignore_errors=True)
        raise

    files = [p for p in out_dir.iterdir() if p.is_file() and not p.name.endswith((".part", ".ytdl"))]
    if not files:
        raise UserError("Download finished but no file was produced.")
    path = max(files, key=lambda p: p.stat().st_size)
    verify(path)
    db.cache_put(key, str(path), info.get("title"))
    _evict_cache()
    return path, info


# Input options for remote streams. The whitelist keeps FFmpeg to network protocols:
# URLs come from the browser and must never make it read local files.
_NET = ["-protocol_whitelist", "https,http,tls,tcp,crypto", "-reconnect", "1",
        "-reconnect_streamed", "1", "-reconnect_delay_max", "5", "-user_agent", "Mozilla/5.0"]


def _run_ffmpeg(args: list[str], job: Job, duration: float | None, span: tuple[float, float], stage: str):
    lo, hi = span
    proc = subprocess.Popen(
        [config.FFMPEG, "-nostdin", "-y", "-v", "error", "-progress", "pipe:1", *args],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )
    for line in proc.stdout:
        if line.startswith("out_time_us=") and duration:
            try:
                frac = min(int(line.split("=")[1]) / 1e6 / duration, 1.0)
            except ValueError:
                continue
            job.update(f"{stage} {int(frac * 100)}%", lo + (hi - lo) * frac)
    err = proc.stderr.read().strip()
    if proc.wait() != 0:
        if "does not contain any stream" in err or "matches no streams" in err:
            raise UserError("This video has no audio track to transcribe.")
        raise UserError(f"FFmpeg failed: {(err.splitlines() or ['unknown error'])[-1][:200]}")


def fetch_streams(video_url: str, audio_url: str | None, job: Job, key: str, duration: float | None,
                  progress_span=(0.0, 0.98)) -> tuple[Path, bool]:
    """Download direct stream URLs (resolved in the browser) and merge video + audio losslessly."""
    for u in filter(None, (video_url, audio_url)):
        _check_url(u)
    ck = hashlib.sha1(f"streams|{key}".encode()).hexdigest()
    cached = db.cache_get(ck)
    if cached and Path(cached["path"]).exists():
        job.update("Using cached copy", progress_span[1])
        return Path(cached["path"]), True
    out_dir = config.CACHE_DIR / ck
    out_dir.mkdir(parents=True, exist_ok=True)
    part, out = out_dir / "media.part.mp4", out_dir / "media.mp4"
    args = [*_NET, "-i", video_url]
    if audio_url:
        args += [*_NET, "-i", audio_url, "-map", "0:v:0", "-map", "1:a:0"]
    else:
        args += ["-map", "0:v:0", "-map", "0:a?"]
    args += ["-c", "copy", "-movflags", "+faststart", str(part)]
    stage = "Downloading and merging (FFmpeg)" if audio_url else "Downloading"
    try:
        _run_ffmpeg(args, job, duration, progress_span, stage)
        part.rename(out)
        verify(out)
    except UserError:
        shutil.rmtree(out_dir, ignore_errors=True)
        raise
    db.cache_put(ck, str(out), None)
    _evict_cache()
    return out, False


def to_mp3(src: str | Path, job: Job, key: str, duration: float | None, remote: bool,
           span: tuple[float, float] = (0.0, 0.98)) -> Path:
    """Encode the first audio stream as MP3 (VBR ~190 kbps). Cached by key."""
    ck = hashlib.sha1(f"mp3|{key}".encode()).hexdigest()
    cached = db.cache_get(ck)
    if cached and Path(cached["path"]).exists():
        job.update("Using cached copy", span[1])
        return Path(cached["path"])
    if remote:
        _check_url(str(src))
    out_dir = config.CACHE_DIR / ck
    out_dir.mkdir(parents=True, exist_ok=True)
    part, out = out_dir / "media.part.mp3", out_dir / "media.mp3"
    args = [*(_NET if remote else []), "-i", str(src), "-map", "0:a:0", "-vn",
            "-c:a", "libmp3lame", "-q:a", "2", "-id3v2_version", "3", str(part)]
    try:
        _run_ffmpeg(args, job, duration, span, "Extracting audio (MP3)")
        part.rename(out)
        verify(out)
    except UserError:
        shutil.rmtree(out_dir, ignore_errors=True)
        raise
    db.cache_put(ck, str(out), None)
    _evict_cache()
    return out


def audio_to_wav(url: str, dst: Path, job: Job, duration: float | None, progress_span=(0.0, 0.3)) -> Path:
    """Pull only the audio of a remote stream straight into Whisper's 16 kHz mono WAV."""
    _check_url(url)
    _run_ffmpeg([*_NET, "-i", url, "-map", "0:a:0", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(dst)],
                job, duration, progress_span, "Fetching audio")
    return dst


def ffprobe(path: Path) -> dict:
    probe_bin = shutil.which("ffprobe")
    out = subprocess.run(
        [probe_bin, "-v", "error", "-show_entries", "format=duration,bit_rate:stream=codec_type,codec_name",
         "-of", "json", str(path)],
        capture_output=True, text=True, timeout=60,
    )
    if out.returncode != 0:
        raise UserError(f"Media file is unreadable: {out.stderr.strip()[:200]}")
    return json.loads(out.stdout)


def verify(path: Path):
    """Reject truncated/corrupt output before it reaches the user."""
    meta = ffprobe(path)
    if not meta.get("streams") or float(meta.get("format", {}).get("duration") or 0) <= 0:
        raise UserError("Downloaded file is empty or corrupt.")


PLAYABLE_VCODECS = {"h264", "hevc"}  # what QuickTime, Photos, iOS and Windows play out of the box


def playable(path: Path, job: Job, duration: float | None, progress_span=(0.7, 0.99)) -> Path:
    """Re-encode VP9/AV1 video (Instagram DASH, some YouTube/LinkedIn streams) to H.264.

    MP4 files holding VP9 or AV1 open in browsers but not in QuickTime or Photos.
    The result is kept next to the source, so a repeat download reuses it.
    """
    meta = ffprobe(path)
    vcodec = next((s.get("codec_name") for s in meta.get("streams", []) if s.get("codec_type") == "video"), None)
    if vcodec is None or vcodec in PLAYABLE_VCODECS:
        return path
    out = path.with_name(path.stem + ".h264.mp4")
    if out.exists():
        return out
    part = path.with_name(path.stem + ".h264.part.mp4")
    duration = duration or float(meta.get("format", {}).get("duration") or 0) or None
    # Hardware encoder first (seconds on a Mac); libx264 where VideoToolbox is missing.
    src_rate = int(meta.get("format", {}).get("bit_rate") or 0)
    rate = str(max(2_000_000, int(src_rate * 1.6)))  # H.264 needs more bits than VP9/AV1 for the same quality
    encoders = [["-c:v", "h264_videotoolbox", "-b:v", rate, "-allow_sw", "1"],
                ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20"]]
    for i, enc in enumerate(encoders):
        try:
            _run_ffmpeg(["-i", str(path), "-map", "0:v:0", "-map", "0:a?", *enc, "-pix_fmt", "yuv420p",
                         "-c:a", "copy", "-movflags", "+faststart", str(part)],
                        job, duration, progress_span, f"Converting {vcodec.upper()} to H.264")
            break
        except UserError:
            part.unlink(missing_ok=True)
            if i == len(encoders) - 1:
                raise
    part.rename(out)
    verify(out)
    return out


def has_audio(path: Path) -> bool:
    return any(s.get("codec_type") == "audio" for s in ffprobe(path).get("streams", []))


def extract_audio(src: Path, dst: Path) -> Path:
    """16 kHz mono WAV: the input format Whisper expects."""
    if not has_audio(src):
        raise UserError("This video has no audio track to transcribe.")
    proc = subprocess.run(
        [config.FFMPEG, "-nostdin", "-y", "-v", "error", "-i", str(src),
         "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(dst)],
        capture_output=True, text=True,
    )
    if proc.returncode != 0:
        raise UserError(f"FFmpeg could not extract audio: {proc.stderr.strip()[:200]}")
    return dst


def safe_name(title: str | None, fallback: str = "video") -> str:
    # Chrome also refuses "~" and invisible characters (Unicode C*: emoji joiners, direction marks).
    text = "".join(" " if unicodedata.category(c)[0] == "C" else c for c in title or "")
    name = " ".join(re.sub(r'[\\/:*?"<>|~]+', " ", text).split())[:80].strip(" .")
    return name or fallback


def download_name(src: Path, title: str | None, platform: str, suffix: str = "") -> str:
    return f"{platform} - {safe_name(title)}{suffix}{src.suffix}"


def save_to_downloads(src: Path, title: str | None, platform: str) -> Path:
    config.DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)
    base = f"{platform} - {safe_name(title)}"
    dst = config.DOWNLOAD_DIR / f"{base}{src.suffix}"
    i = 1
    while dst.exists():
        i += 1
        dst = config.DOWNLOAD_DIR / f"{base} ({i}){src.suffix}"
    shutil.copy2(src, dst)
    return dst


def _evict_cache():
    """Keep the cache under CACHE_MAX_BYTES, oldest folders first."""
    dirs = [d for d in config.CACHE_DIR.iterdir() if d.is_dir()]
    sizes = {d: sum(f.stat().st_size for f in d.rglob("*") if f.is_file()) for d in dirs}
    total = sum(sizes.values())
    for d in sorted(dirs, key=lambda d: d.stat().st_mtime):
        if total <= config.CACHE_MAX_BYTES:
            break
        shutil.rmtree(d, ignore_errors=True)
        db.cache_delete(d.name)
        total -= sizes[d]
