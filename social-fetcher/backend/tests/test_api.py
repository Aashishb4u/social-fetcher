"""End-to-end API tests against a local HTTP server. No social-media network access.

The test video is generated with FFmpeg (+ macOS `say` for real speech when available).
The Whisper 'tiny' model is downloaded on first run.
"""
import functools
import http.server
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

import pytest

TMP = Path(tempfile.mkdtemp(prefix="sf-test-"))
os.environ["SF_DATA_DIR"] = str(TMP / "data")
os.environ["SF_DOWNLOAD_DIR"] = str(TMP / "downloads")
os.environ.setdefault("SF_WHISPER_MODEL", "tiny")

from fastapi.testclient import TestClient  # noqa: E402

from app import media  # noqa: E402
from app.main import app  # noqa: E402

H = {"X-SF-Client": "test"}
PHRASE = "Hello world. This is a transcription test."


@pytest.fixture(scope="session")
def server():
    www = TMP / "www"
    www.mkdir()
    audio = ["-f", "lavfi", "-i", "sine=frequency=440:duration=4"]
    if shutil.which("say") and sys.platform == "darwin":
        subprocess.run(["say", "-o", str(TMP / "speech.aiff"), PHRASE], check=True)
        audio = ["-i", str(TMP / "speech.aiff")]
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=25:duration=4",
         *audio, "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(www / "clip.mp4")],
        check=True,
    )
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=25:duration=2",
         "-c:v", "libx264", "-pix_fmt", "yuv420p", str(www / "silent.mp4")],
        check=True,
    )
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(www))
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{httpd.server_address[1]}"
    httpd.shutdown()


@pytest.fixture(scope="session")
def client():
    with TestClient(app) as c:
        yield c


def wait(client, job, timeout=600):
    end = time.time() + timeout
    while time.time() < end:
        j = client.get(f"/jobs/{job['id']}").json()
        if j["status"] in ("done", "error"):
            return j
        time.sleep(0.3)
    raise TimeoutError(job)


def test_health(client):
    r = client.get("/health").json()
    assert r["status"] == "ok" and r["ffmpeg"] is True


def test_post_without_client_header_is_rejected(client):
    assert client.post("/download", json={"page_url": "http://x"}).status_code == 403


def test_blob_url_rejected(client):
    r = client.post("/download", json={"media_url": "blob:https://x.com/abc"}, headers=H)
    assert r.status_code == 400


def test_detect(client, server):
    r = client.post("/detect", json={"page_url": f"{server}/clip.mp4"}, headers=H)
    assert r.status_code == 200, r.text
    assert r.json()["platform"] == "Web"


def test_detect_falls_back_to_media_url(client, server):
    r = client.post("/detect", json={"page_url": f"{server}/missing", "media_url": f"{server}/clip.mp4"}, headers=H)
    assert r.status_code == 200, r.text


def test_download_saves_valid_file_and_uses_cache(client, server):
    body = {"page_url": f"{server}/clip.mp4", "platform": "Instagram"}
    j = wait(client, client.post("/download", json=body, headers=H).json())
    assert j["status"] == "done", j
    out = Path(j["result"]["path"])
    assert out.parent == TMP / "downloads" and out.name.startswith("Instagram - ")
    probe = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", str(out)],
                           capture_output=True, text=True).stdout.split()
    assert sorted(probe) == ["audio", "video"]

    j2 = wait(client, client.post("/download", json=body, headers=H).json())
    assert j2["result"]["cached"] is True and j2["result"]["path"] != j["result"]["path"]


def test_download_error_is_reported(client, server):
    j = wait(client, client.post("/download", json={"page_url": f"{server}/nope.mp4"}, headers=H).json())
    assert j["status"] == "error" and j["error"]


def test_transcribe_history_and_reuse(client, server):
    url = f"{server}/clip.mp4"
    j = wait(client, client.post("/transcribe", json={"page_url": url}, headers=H).json())
    assert j["status"] == "done", j
    tid = j["result"]["transcript_id"]

    item = client.get(f"/history/{tid}").json()
    if (TMP / "speech.aiff").exists():
        assert "transcription" in item["text"].lower() or "hello" in item["text"].lower(), item["text"]
    assert any(h["id"] == tid for h in client.get("/history").json())

    again = wait(client, client.post("/transcribe", json={"page_url": url}, headers=H).json())
    assert again["result"] == {"transcript_id": tid, "reused": True}
    assert not list((TMP / "data" / "tmp").glob("*.wav")), "temp audio not cleaned up"


def test_transcribe_silent_video_errors(client, server):
    j = wait(client, client.post("/transcribe", json={"page_url": f"{server}/silent.mp4"}, headers=H).json())
    assert j["status"] == "error"


def test_upload_transcribe(client, server):
    data = (TMP / "www" / "clip.mp4").read_bytes()
    r = client.post("/upload", files={"file": ("my clip.mp4", data, "video/mp4")}, headers=H)
    j = wait(client, r.json())
    assert j["status"] == "done", j
    item = client.get(f"/history/{j['result']['transcript_id']}").json()
    assert item["platform"] == "Local file"
    assert client.delete(f"/history/{item['id']}", headers=H).status_code == 200


@pytest.fixture(scope="session")
def split_streams(server):
    www = TMP / "www"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(www / "clip.mp4"), "-an", "-c", "copy", str(www / "v.mp4")], check=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(www / "clip.mp4"), "-vn", "-c", "copy", str(www / "a.m4a")], check=True)
    return {"url": f"{server}/v.mp4", "audio_url": f"{server}/a.m4a", "height": 360}


def test_variants_download_merges_streams(client, split_streams):
    body = {"variants": [split_streams], "key": "test:variant-1", "platform": "Instagram", "title": "IG reel", "duration": 4}
    assert client.post("/detect", json=body, headers=H).json()["qualities"] == [360]
    j = wait(client, client.post("/download", json=body, headers=H).json())
    assert j["status"] == "done", j
    probe = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", j["result"]["path"]],
                           capture_output=True, text=True).stdout.split()
    assert sorted(probe) == ["audio", "video"]
    assert wait(client, client.post("/download", json=body, headers=H).json())["result"]["cached"] is True
    assert Path(j["result"]["path"]).name.startswith("Instagram - IG reel")


def test_variants_transcribe_from_audio_stream(client, split_streams):
    body = {"variants": [split_streams], "key": "test:variant-2", "platform": "LinkedIn", "duration": 4}
    j = wait(client, client.post("/transcribe", json=body, headers=H).json())
    assert j["status"] == "done", j
    item = client.get(f"/history/{j['result']['transcript_id']}").json()
    assert item["source_url"] == "test:variant-2" and item["platform"] == "LinkedIn"


def test_variants_reject_local_files(client):
    body = {"variants": [{"url": "file:///etc/passwd"}], "key": "x"}
    j = wait(client, client.post("/download", json=body, headers=H).json())
    assert j["status"] == "error"


def test_dash_manifest_with_iso_segment_mime(client, server):
    """LinkedIn-style manifest: no file extension, segments typed 'video/iso.segment'."""
    d = TMP / "www" / "dash"
    d.mkdir(exist_ok=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(TMP / "www" / "clip.mp4"), "-c", "copy", "-f", "dash",
                    "-use_template", "0", "-use_timeline", "0", "-seg_duration", "2", str(d / "m.mpd")], check=True)
    mpd = (d / "m.mpd").read_text().replace('mimeType="video/mp4"', 'mimeType="video/iso.segment"') \
        .replace('mimeType="audio/mp4"', 'mimeType="audio/iso.segment"')
    (d / "manifest").write_text(mpd)
    j = wait(client, client.post("/download", json={"media_url": f"{server}/dash/manifest", "key": "li:asset"}, headers=H).json())
    assert j["status"] == "done", j


def test_vp9_variant_is_converted_to_h264(client, split_streams):
    """Instagram DASH video is VP9 only; QuickTime/Photos cannot play VP9 in MP4."""
    www = TMP / "www"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(www / "v.mp4"), "-c:v", "libvpx-vp9", "-b:v", "300k",
                    "-deadline", "realtime", "-cpu-used", "8", "-movflags", "+faststart", str(www / "vp9.mp4")], check=True)
    body = {"variants": [{**split_streams, "url": split_streams["url"].replace("v.mp4", "vp9.mp4")}],
            "key": "test:vp9", "platform": "Instagram", "title": "VP9 reel", "duration": 4}
    j = wait(client, client.post("/download", json=body, headers=H).json())
    assert j["status"] == "done", j.get("error")
    codecs = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_name", "-of", "csv=p=0",
                             j["result"]["path"]], capture_output=True, text=True).stdout.split()
    assert sorted(codecs) == ["aac", "h264"], codecs


def test_browser_delivery_serves_file_without_writing_downloads(client, server):
    before = set((TMP / "downloads").glob("*"))
    body = {"page_url": f"{server}/clip.mp4", "platform": "Instagram", "deliver": "browser"}
    j = wait(client, client.post("/download", json=body, headers=H).json())
    assert j["status"] == "done", j.get("error")
    r = client.get(j["result"]["file_url"])
    assert r.status_code == 200 and len(r.content) == j["result"]["size"]
    assert "attachment" in r.headers["content-disposition"] and j["result"]["filename"].startswith("Instagram - ")
    assert set((TMP / "downloads").glob("*")) == before
    assert client.get("/files/nope").status_code == 404


def _codecs(path):
    return subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_name", "-of", "csv=p=0", str(path)],
                          capture_output=True, text=True).stdout.split()


def test_mp3_from_page_url(client, server):
    body = {"page_url": f"{server}/clip.mp4", "platform": "Instagram", "format": "mp3", "deliver": "browser"}
    j = wait(client, client.post("/download", json=body, headers=H).json())
    assert j["status"] == "done", j.get("error")
    assert j["result"]["filename"].endswith(".mp3") and j["result"]["filename"].startswith("Instagram - ")
    r = client.get(j["result"]["file_url"])
    assert r.headers["content-type"] == "audio/mpeg"
    out = TMP / "got.mp3"
    out.write_bytes(r.content)
    assert _codecs(out) == ["mp3"]


def test_mp3_from_variants_reads_audio_stream_only(client, split_streams):
    body = {"variants": [split_streams], "key": "test:mp3-variant", "platform": "Instagram", "title": "IG reel",
            "duration": 4, "format": "mp3"}
    j = wait(client, client.post("/download", json=body, headers=H).json())
    assert j["status"] == "done", j.get("error")
    assert Path(j["result"]["path"]).name == "Instagram - IG reel.mp3"
    assert _codecs(j["result"]["path"]) == ["mp3"]


def test_mp3_silent_video_errors(client, server):
    j = wait(client, client.post("/download", json={"page_url": f"{server}/silent.mp4", "format": "mp3"}, headers=H).json())
    assert j["status"] == "error" and "audio" in j["error"].lower()


@pytest.fixture()
def fake_gemini(monkeypatch):
    """A local stand-in for the Gemini API that records what the backend sends."""
    seen = {}
    mode = {"reply": "good"}

    class H(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a): pass

        def do_POST(self):
            import json as _j
            body = _j.loads(self.rfile.read(int(self.headers["Content-Length"])))
            seen["key"] = self.headers.get("x-goog-api-key")
            seen["path"] = self.path
            seen["has_audio"] = any("inline_data" in p for p in body["contents"][0]["parts"])
            seen["prompt"] = body["contents"][0]["parts"][-1]["text"]
            if mode["reply"] == "denied":
                self.send_response(403); self.end_headers(); self.wfile.write(b"{}"); return
            text = (_j.dumps({"segments": [{"start": 0, "end": 3, "text": "Hello world. This is a corrected transcription test, refined."}]})
                    if mode["reply"] == "good" else "not json")
            out = _j.dumps({"candidates": [{"content": {"parts": [{"text": text}]}}]}).encode()
            self.send_response(200); self.send_header("Content-Type", "application/json"); self.end_headers(); self.wfile.write(out)

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    monkeypatch.setenv("SF_GEMINI_BASE", f"http://127.0.0.1:{srv.server_address[1]}/v1beta")
    yield seen, mode
    srv.shutdown()


def test_gemini_refines_draft_with_audio(client, server, fake_gemini):
    seen, _ = fake_gemini
    body = {"page_url": f"{server}/clip.mp4", "key": "test:gem-1"}
    j = wait(client, client.post("/transcribe", json=body, headers={**H, "X-Gemini-Key": "AIza-test-key"}).json())
    assert j["status"] == "done", j.get("error")
    item = client.get(f"/history/{j['result']['transcript_id']}").json()
    assert item["engine"] == "whisper+gemini" and "refined" in item["text"]
    assert seen["key"] == "AIza-test-key" and seen["has_audio"] and "Draft language" in seen["prompt"]
    assert "AIza-test-key" not in str(j)  # the key never comes back in job data
    # a plain-Whisper transcript is not reused once a key exists; a refined one is
    again = wait(client, client.post("/transcribe", json=body, headers={**H, "X-Gemini-Key": "AIza-test-key"}).json())
    assert again["result"]["reused"] is True


def test_gemini_upgrades_existing_whisper_transcript(client, server, fake_gemini):
    body = {"page_url": f"{server}/clip.mp4", "key": "test:gem-2"}
    j1 = wait(client, client.post("/transcribe", json=body, headers=H).json())
    assert client.get(f"/history/{j1['result']['transcript_id']}").json()["engine"] == "whisper"
    j2 = wait(client, client.post("/transcribe", json=body, headers={**H, "X-Gemini-Key": "k"}).json())
    assert j2["result"]["reused"] is False
    assert client.get(f"/history/{j2['result']['transcript_id']}").json()["engine"] == "whisper+gemini"


def test_gemini_failure_keeps_whisper_draft(client, server, fake_gemini):
    _, mode = fake_gemini
    mode["reply"] = "denied"
    j = wait(client, client.post("/transcribe", json={"page_url": f"{server}/clip.mp4", "key": "test:gem-3"},
                                 headers={**H, "X-Gemini-Key": "bad"}).json())
    assert j["status"] == "done" and "rejected the key" in j["result"]["note"]
    assert client.get(f"/history/{j['result']['transcript_id']}").json()["engine"] == "whisper"
    mode["reply"] = "garbage"
    j = wait(client, client.post("/transcribe", json={"page_url": f"{server}/clip.mp4", "key": "test:gem-4"},
                                 headers={**H, "X-Gemini-Key": "k"}).json())
    assert j["status"] == "done" and "unusable" in j["result"]["note"]


@pytest.fixture(scope="session")
def thumbs(server):
    www = TMP / "www"
    for name in ("thumb.png", "thumb.webp"):
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=1280x720", "-frames:v", "1",
                        str(www / name)], check=True)
    return server


def test_thumbnail_from_page_resolved_url(client, thumbs):
    body = {"variants": [{"url": f"{thumbs}/v.mp4"}], "key": "test:thumb-1", "platform": "Instagram", "title": "IG reel",
            "format": "thumbnail", "thumbnail_url": f"{thumbs}/thumb.png", "deliver": "browser"}
    j = wait(client, client.post("/download", json=body, headers=H).json())
    assert j["status"] == "done", j.get("error")
    assert j["result"]["filename"] == "Instagram - IG reel (thumbnail).png"
    r = client.get(j["result"]["file_url"])
    assert r.headers["content-type"] == "image/png" and r.content[:4] == b"\x89PNG"


def test_thumbnail_webp_becomes_jpeg_and_bad_urls_are_skipped(client, thumbs):
    body = {"page_url": f"{thumbs}/clip.mp4", "platform": "YouTube", "title": "clip", "format": "thumbnail",
            "thumbnail_url": f"{thumbs}/missing.jpg", "thumbnail": f"{thumbs}/thumb.webp", "deliver": "browser"}
    j = wait(client, client.post("/download", json=body, headers=H).json())
    assert j["status"] == "done", j.get("error")
    assert j["result"]["filename"].endswith("(thumbnail).jpg")
    out = TMP / "t.jpg"
    out.write_bytes(client.get(j["result"]["file_url"]).content)
    assert _codecs(out) == ["mjpeg"]


def test_thumbnail_missing_reports_error(client, server):
    j = wait(client, client.post("/download", json={"page_url": f"{server}/clip.mp4", "format": "thumbnail"}, headers=H).json())
    assert j["status"] == "error" and "thumbnail" in j["error"].lower()


def test_safe_name_is_accepted_by_chrome():
    assert media.safe_name("~a​b‍⁦c\x07d e~.") == "a b c d e"
    assert media.safe_name("‏~.") == "video"
