"""Local Whisper speech-to-text via faster-whisper (CTranslate2 build of OpenAI's Whisper weights).

faster-whisper runs the same models as openai-whisper, roughly 4x faster with lower memory.
GPU: CUDA when available. CPU fallback uses int8 quantisation.
"""
import threading
import wave
from pathlib import Path

import numpy as np

from . import config
from .jobs import Job

_model = None
_model_lock = threading.Lock()


def _device() -> tuple[str, str]:
    if config.DEVICE != "auto":
        # mps = Apple GPU: experimental in ctranslate2, ~1.5x faster than CPU on an M2 Pro. Opt-in only.
        return config.DEVICE, "float16" if config.DEVICE in ("cuda", "mps") else "int8"
    try:
        import ctranslate2
        if ctranslate2.get_cuda_device_count() > 0:
            return "cuda", "float16"
    except Exception:
        pass
    return "cpu", "int8"


def device_info() -> dict:
    device, compute = _device()
    return {"model": config.WHISPER_MODEL, "device": device, "compute_type": compute, "loaded": _model is not None}


def get_model():
    global _model
    with _model_lock:
        if _model is None:
            from faster_whisper import WhisperModel
            device, compute = _device()
            _model = WhisperModel(config.WHISPER_MODEL, device=device, compute_type=compute)
    return _model


def _load_wav(path: Path) -> np.ndarray:
    # FFmpeg already produced 16 kHz mono PCM; reading it here skips faster-whisper's PyAV decoder,
    # whose API changes between PyAV releases.
    with wave.open(str(path), "rb") as w:
        pcm = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16)
    return pcm.astype(np.float32) / 32768.0


def transcribe(audio: Path, job: Job, duration: float | None, progress_span=(0.0, 1.0)) -> dict:
    lo, hi = progress_span
    job.update(f"Loading Whisper '{config.WHISPER_MODEL}' model", lo)
    model = get_model()
    job.update("Transcribing", lo)
    # One transcription at a time: parallel runs on one model just thrash the CPU/GPU.
    with _model_lock:
        # No conditioning on earlier text: stops Whisper repeating one phrase over and over.
        segments, info = model.transcribe(_load_wav(audio), vad_filter=True, beam_size=5,
                                          condition_on_previous_text=False)
        total = duration or info.duration or 0
        out = []
        for s in segments:  # generator: decoding happens while iterating
            # replace(): drop half-cut multibyte characters at segment edges
            out.append({"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.replace("\ufffd", "").strip()})
            if total:
                job.update(f"Transcribing {int(min(s.end / total, 1) * 100)}%", lo + (hi - lo) * s.end / total)
    return {
        "text": " ".join(s["text"] for s in out).strip(),
        "segments": out,
        "language": info.language,
        "duration": info.duration,
    }
