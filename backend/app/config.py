"""Runtime settings, read once from environment variables."""
import os
import shutil
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("SF_DATA_DIR", BASE_DIR / "data"))
CACHE_DIR = DATA_DIR / "cache"      # downloaded media, reused across requests
TMP_DIR = DATA_DIR / "tmp"          # per-job scratch, deleted after each job
DB_PATH = DATA_DIR / "history.sqlite3"
DOWNLOAD_DIR = Path(os.environ.get("SF_DOWNLOAD_DIR", Path.home() / "Downloads"))

WHISPER_MODEL = os.environ.get("SF_WHISPER_MODEL", "large-v3-turbo")  # far better than small on Hindi/Hinglish and accents
DEVICE = os.environ.get("SF_DEVICE", "auto")
COOKIES_BROWSER = os.environ.get("SF_COOKIES_BROWSER") or None
CACHE_MAX_BYTES = int(os.environ.get("SF_CACHE_MAX_MB", "4096")) * 1024 * 1024
MAX_UPLOAD_BYTES = int(os.environ.get("SF_MAX_UPLOAD_MB", "2048")) * 1024 * 1024

FFMPEG = shutil.which("ffmpeg")

for d in (CACHE_DIR, TMP_DIR):
    d.mkdir(parents=True, exist_ok=True)
