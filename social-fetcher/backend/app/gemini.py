"""Optional second pass: Gemini corrects the local Whisper draft, listening to the audio itself.

Only runs when the user supplied their own Gemini key (extension side panel, sent per request in the
X-Gemini-Key header, never stored or logged here). The audio of that one video is then sent to Google.
Any failure keeps the Whisper draft, so a bad key or no network never loses a transcript.
"""
import base64
import json
import os
import subprocess
import urllib.error
import urllib.request
from pathlib import Path

from . import config
from .jobs import Job

MAX_AUDIO = 14 * 1024 * 1024  # inline request limit is ~20 MB after base64; longer audio goes as text only

PROMPT = """You are a careful transcription editor. A speech model produced the draft transcript below
(JSON segments with start/end seconds). {audio_note}

Return the corrected transcript:
- fix misheard words, names, spelling, numbers and punctuation;
- add speech the draft missed (give it start/end seconds); remove words that are not really spoken;
- keep the language and script exactly as spoken (Hindi stays Devanagari, English words stay in Latin
  letters, code-mixed speech stays code-mixed). Never translate, summarise or add commentary;
- keep roughly the draft's segmentation and timestamps.

Draft language: {language}
Draft: {draft}"""

SCHEMA = {
    "type": "OBJECT",
    "properties": {"segments": {"type": "ARRAY", "items": {"type": "OBJECT", "properties": {
        "start": {"type": "NUMBER"}, "end": {"type": "NUMBER"}, "text": {"type": "STRING"}},
        "required": ["start", "end", "text"]}}},
    "required": ["segments"],
}


class GeminiError(Exception):
    pass


def _mp3(wav: Path) -> bytes:
    out = wav.with_suffix(".gem.mp3")
    try:
        subprocess.run([config.FFMPEG, "-nostdin", "-y", "-v", "error", "-i", str(wav), "-ac", "1", "-ar", "16000",
                        "-c:a", "libmp3lame", "-b:a", "48k", str(out)], check=True, capture_output=True)
        return out.read_bytes()
    finally:
        out.unlink(missing_ok=True)


def _call(key: str, parts: list[dict]) -> dict:
    base = os.environ.get("SF_GEMINI_BASE", "https://generativelanguage.googleapis.com/v1beta")
    model = os.environ.get("SF_GEMINI_MODEL", "gemini-2.5-flash")
    body = {"contents": [{"parts": parts}],
            "generationConfig": {"temperature": 0, "responseMimeType": "application/json", "responseSchema": SCHEMA}}
    req = urllib.request.Request(f"{base}/models/{model}:generateContent", data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json", "x-goog-api-key": key})
    try:
        with urllib.request.urlopen(req, timeout=300) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:  # status only: the response body is never copied into messages
        if e.code in (400, 401, 403):
            raise GeminiError("Gemini rejected the key or the request. Check the key in the side panel.") from None
        if e.code == 429:
            raise GeminiError("Gemini quota or rate limit reached. Try again later.") from None
        raise GeminiError(f"Gemini returned HTTP {e.code}.") from None
    except (urllib.error.URLError, TimeoutError):
        raise GeminiError("Could not reach Gemini (network or timeout).") from None


def refine(key: str, wav: Path, draft: dict, job: Job, span: tuple[float, float]) -> dict:
    """Return the draft result, improved when Gemini succeeds. Adds 'engine' and, on failure, 'note'."""
    lo, hi = span
    job.update("Refining with Gemini", lo)
    segs = [{"start": s["start"], "end": s["end"], "text": s["text"]} for s in draft["segments"]]
    parts = []
    audio_note = "The audio is not attached: correct the draft text only."
    try:
        if wav.stat().st_size and (data := _mp3(wav)) and len(data) <= MAX_AUDIO:
            parts.append({"inline_data": {"mime_type": "audio/mp3", "data": base64.b64encode(data).decode()}})
            audio_note = "The audio is attached: listen to it and correct the draft against what is actually said."
        parts.append({"text": PROMPT.format(audio_note=audio_note, language=draft.get("language"),
                                            draft=json.dumps(segs, ensure_ascii=False))})
        reply = _call(key, parts)
        text = reply["candidates"][0]["content"]["parts"][0]["text"]
        out = [{"start": round(float(s["start"]), 2), "end": round(float(s["end"]), 2), "text": str(s["text"]).strip()}
               for s in json.loads(text)["segments"] if str(s.get("text", "")).strip()]
    except GeminiError as e:
        return {**draft, "engine": "whisper", "note": f"{e} Kept the local transcript."}
    except (KeyError, IndexError, ValueError, TypeError, subprocess.CalledProcessError):
        return {**draft, "engine": "whisper", "note": "Gemini's answer was unusable. Kept the local transcript."}
    joined = " ".join(s["text"] for s in out)
    if not out or len(joined) < 0.4 * len(draft["text"]) or len(joined) > 3 * max(len(draft["text"]), 50):
        return {**draft, "engine": "whisper", "note": "Gemini's answer looked wrong. Kept the local transcript."}
    job.update("Refining with Gemini", hi)
    return {**draft, "text": joined, "segments": out, "engine": "whisper+gemini"}
