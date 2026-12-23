"""FastAPI app: HTTP routes only. Work happens in media.py / transcriber.py inside background jobs."""
import json
import shutil
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, File, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel

from . import config, db, gemini, jobs, media, transcriber
from .jobs import Job, UserError

@asynccontextmanager
async def lifespan(_app):
    db.init()
    if not config.FFMPEG:
        print("WARNING: ffmpeg not found on PATH; downloads with separate streams and transcription will fail.")
    yield


app = FastAPI(title="Social Fetcher", version="1.0.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^chrome-extension://[a-p]{32}$",
    allow_methods=["*"],
    allow_headers=["*"],
)

CLIENT_HEADER = "x-sf-client"


@app.middleware("http")
async def require_client_header(request: Request, call_next):
    # A custom header forces a CORS preflight, so random web pages cannot trigger jobs.
    if request.method not in ("GET", "OPTIONS", "HEAD") and CLIENT_HEADER not in request.headers:
        return JSONResponse({"detail": "Missing X-SF-Client header"}, status_code=403)
    return await call_next(request)


class Variant(BaseModel):
    height: int | None = None
    url: str                        # video stream (or muxed video+audio)
    audio_url: str | None = None    # separate audio stream, merged by FFmpeg


class Source(BaseModel):
    page_url: str | None = None     # post permalink (preferred)
    media_url: str | None = None    # direct <video> src, used if page_url fails
    # Stream URLs the extension resolved with the user's own session (Instagram, LinkedIn).
    # When present they are used instead of page_url/media_url.
    variants: list[Variant] | None = None
    key: str | None = None          # stable id for history/cache when the URLs are signed and change
    title: str | None = None
    thumbnail: str | None = None
    platform: str | None = None
    duration: float | None = None

    def source_key(self) -> str | None:
        return self.key or self.page_url or self.media_url


class DownloadReq(Source):
    quality: int | None = None      # max height in px; None = best
    format: str = "mp4"             # "mp3": audio only; "thumbnail": the cover image
    thumbnail_url: str | None = None  # best cover image found in the page (Instagram, LinkedIn)
    deliver: str = "disk"           # "browser": Chrome saves the file (shows its download bubble)


class TranscribeReq(Source):
    force: bool = False             # re-run even if a transcript exists


def _pick(variants: list[Variant], quality: int | None) -> Variant:
    ordered = sorted(variants, key=lambda v: v.height or 0, reverse=True)
    if not quality:
        return ordered[0]
    return next((v for v in ordered if (v.height or 0) <= quality), ordered[-1])


def _candidates(src: Source) -> list[str]:
    if src.variants:
        return []
    urls = [u for u in (src.page_url, src.media_url) if u and u.startswith(("http://", "https://"))]
    if not urls:
        raise HTTPException(400, "No usable URL. blob: videos need the post link; open the post and try again.")
    return list(dict.fromkeys(urls))


def _first_working(src: Source, fn):
    """Try the permalink, then the direct media URL. Report the first (most relevant) error."""
    first_err = None
    for url in _candidates(src):
        try:
            return url, fn(url)
        except UserError as e:
            first_err = first_err or e
    raise first_err


@app.get("/health")
def health():
    return {
        "status": "ok",
        "active_jobs": jobs.active_count(),
        "ffmpeg": bool(config.FFMPEG),
        "whisper": transcriber.device_info(),
        "download_dir": str(config.DOWNLOAD_DIR),
    }


@app.post("/detect")
def detect(src: Source):
    if src.variants:
        return {"url": src.source_key(), "platform": src.platform, "title": src.title, "thumbnail": src.thumbnail,
                "duration": src.duration, "qualities": sorted({v.height for v in src.variants if v.height}, reverse=True),
                "transcript_id": (db.find_transcript_by_url(src.source_key()) or {}).get("id")}
    try:
        url, info = _first_working(src, media.probe)
    except UserError as e:
        raise HTTPException(422, str(e))
    info["transcript_id"] = (db.find_transcript_by_url(src.page_url or url) or {}).get("id")
    return info


_deliveries: dict[str, tuple[Path, str]] = {}  # job id (random, unguessable) -> (file, download name)


@app.get("/files/{job_id}")
def files(job_id: str):
    if job_id not in _deliveries or not _deliveries[job_id][0].exists():
        raise HTTPException(404, "File is no longer available. Download it again.")
    path, name = _deliveries[job_id]
    return FileResponse(path, filename=name, media_type={".mp4": "video/mp4", ".mp3": "audio/mpeg", ".jpg": "image/jpeg", ".png": "image/png"}.get(path.suffix))


def _audio_mp3(req: "DownloadReq", job: Job) -> tuple[Path, str, dict]:
    """MP3 of the video's audio. Streams resolved in the browser are read remotely, audio only."""
    if req.variants:
        v = next((x for x in req.variants if x.audio_url), None) or _pick(req.variants, None)
        src = v.audio_url or v.url
        path = media.to_mp3(src, job, f"{req.source_key()}|audio", req.duration, remote=True)
        return path, req.source_key(), {"title": req.title}
    url, (audio, info) = _first_working(
        req, lambda u: media.fetch(u, job, audio_only=True, progress_span=(0.0, 0.6)))
    path = media.to_mp3(audio, job, f"{url}|audio", req.duration or info.get("duration"), remote=False, span=(0.6, 0.98))
    return path, url, info


def _thumbnail(req: "DownloadReq", job: Job) -> tuple[Path, str, dict]:
    """Highest-resolution cover: the page's own (Instagram/LinkedIn), else yt-dlp's list, else the poster."""
    urls = [u for u in (req.thumbnail_url,) if u]
    key, title = req.source_key(), req.title
    if not urls and not req.variants and (req.page_url or req.media_url):
        job.update("Looking up thumbnails", 0.05)
        try:
            key, (urls, title) = _first_working(req, media.thumbnail_candidates)
            title = title or req.title
        except UserError:
            urls = []
    if req.thumbnail and req.thumbnail.startswith(("http://", "https://")):
        urls.append(req.thumbnail)  # the <video> poster: lower resolution, last resort
    if not urls:
        raise UserError("No thumbnail found for this video.")
    return media.fetch_thumbnail(urls, job, key or urls[0]), key, {"title": title}


@app.post("/download")
def download(req: DownloadReq):
    if req.format != "thumbnail" or not (req.thumbnail_url or req.thumbnail):
        _candidates(req)

    def work(job: Job):
        if req.format == "mp3":
            path, url, info = _audio_mp3(req, job)
        elif req.format == "thumbnail":
            path, url, info = _thumbnail(req, job)
        elif req.variants:
            v = _pick(req.variants, req.quality)
            path, cached = media.fetch_streams(v.url, v.audio_url, job, f"{req.source_key()}|{v.height}", req.duration,
                                               progress_span=(0.0, 0.7))
            url, info = req.source_key(), {"title": req.title, "cached": cached}
        else:
            url, (path, info) = _first_working(
                req, lambda u: media.fetch(u, job, height=req.quality, progress_span=(0.0, 0.7)))
        if req.format == "mp4":
            path = media.playable(path, job, req.duration)
        platform = req.platform or media.platform_of(req.page_url or url)
        if req.deliver == "browser":
            name = media.download_name(path, info.get("title") or req.title, platform,
                                       " (thumbnail)" if req.format == "thumbnail" else "")
            _deliveries[job.id] = (path, name)
            return {"filename": name, "file_url": f"/files/{job.id}", "size": path.stat().st_size,
                    "cached": bool(info.get("cached"))}
        job.update("Saving to Downloads", 0.99)
        dst = media.save_to_downloads(path, info.get("title") or req.title, platform)
        return {"path": str(dst), "filename": dst.name, "size": dst.stat().st_size, "cached": bool(info.get("cached"))}

    return jobs.submit("download", work).public()


def _transcribe_file(job: Job, media_path: Path | None, duration: float | None, span_start: float,
                     remote_audio: str | None = None, gemini_key: str | None = None) -> dict:
    wav = config.TMP_DIR / f"{job.id}.wav"
    try:
        if remote_audio:
            media.audio_to_wav(remote_audio, wav, job, duration, (0.0, span_start))
        else:
            job.update("Extracting audio (FFmpeg)", span_start)
            media.extract_audio(media_path, wav)
        result = transcriber.transcribe(wav, job, duration, (span_start + 0.05, 0.9 if gemini_key else 1.0))
        if gemini_key:
            return gemini.refine(gemini_key, wav, result, job, (0.9, 1.0))
        return {**result, "engine": "whisper"}
    finally:
        wav.unlink(missing_ok=True)


@app.post("/transcribe")
def transcribe(req: TranscribeReq, x_gemini_key: str | None = Header(None)):
    _candidates(req)
    gkey = (x_gemini_key or "").strip() or None

    def work(job: Job):
        key = req.source_key()
        existing = db.find_transcript_by_url(key)
        # A plain-Whisper transcript is redone when a Gemini key is now available.
        if not req.force and existing and (not gkey or existing.get("engine") == "whisper+gemini"):
            return {"transcript_id": existing["id"], "reused": True}
        if req.variants:
            # Separate audio stream if there is one, else the smallest muxed file.
            v = next((v for v in req.variants if v.audio_url), None) or _pick(req.variants, 1)
            url, info = key, {"title": req.title, "duration": req.duration}
            result = _transcribe_file(job, None, req.duration, 0.35, remote_audio=v.audio_url or v.url, gemini_key=gkey)
        else:
            url, (path, info) = _first_working(
                req, lambda u: media.fetch(u, job, audio_only=True, progress_span=(0.0, 0.35))
            )
            result = _transcribe_file(job, path, info.get("duration"), 0.35, gemini_key=gkey)
        row = db.add_transcript(
            source_url=key,
            platform=req.platform or media.platform_of(req.page_url or url),
            title=info.get("title") or req.title,
            thumbnail=req.thumbnail or info.get("thumbnail"),
            duration=result["duration"],
            language=result["language"],
            text=result["text"],
            segments=json.dumps(result["segments"]),
            engine=result["engine"],
        )
        return {"transcript_id": row["id"], "reused": False, "note": result.get("note")}

    return jobs.submit("transcribe", work).public()


@app.post("/upload")
def upload(file: UploadFile = File(...), x_gemini_key: str | None = Header(None)):
    gkey = (x_gemini_key or "").strip() or None
    """Transcribe a video/audio file the user provides (the authorised fallback)."""
    tmp = config.TMP_DIR / f"upload-{uuid.uuid4().hex}{Path(file.filename or 'f').suffix}"
    size = 0
    with tmp.open("wb") as out:
        while chunk := file.file.read(1 << 20):  # stream to disk: large files never sit in RAM
            size += len(chunk)
            if size > config.MAX_UPLOAD_BYTES:
                out.close()
                tmp.unlink(missing_ok=True)
                raise HTTPException(413, "File too large")
            out.write(chunk)

    def work(job: Job):
        try:
            media.verify(tmp)
            result = _transcribe_file(job, tmp, None, 0.0, gemini_key=gkey)
        finally:
            tmp.unlink(missing_ok=True)
        row = db.add_transcript(
            source_url=None, platform="Local file", title=file.filename, thumbnail=None,
            duration=result["duration"], language=result["language"], text=result["text"],
            segments=json.dumps(result["segments"]), engine=result["engine"],
        )
        return {"transcript_id": row["id"], "reused": False, "note": result.get("note")}

    return jobs.submit("transcribe", work).public()


@app.get("/jobs/{job_id}")
def job_status(job_id: str):
    job = jobs.get(job_id)
    if not job:
        raise HTTPException(404, "Job not found (the backend may have restarted)")
    return job.public()


@app.get("/history")
def history(limit: int = 100):
    return db.list_transcripts(limit)


@app.get("/history/{tid}")
def history_item(tid: str):
    row = db.get_transcript(tid)
    if not row:
        raise HTTPException(404, "Transcript not found")
    row["segments"] = json.loads(row["segments"] or "[]")
    return row


@app.delete("/history/{tid}")
def history_delete(tid: str):
    if not db.delete_transcript(tid):
        raise HTTPException(404, "Transcript not found")
    return {"deleted": tid}


def _cleanup_tmp():
    shutil.rmtree(config.TMP_DIR, ignore_errors=True)
    config.TMP_DIR.mkdir(parents=True, exist_ok=True)


_cleanup_tmp()  # leftovers from a crash
