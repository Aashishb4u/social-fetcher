"""In-memory background jobs with progress, polled by the extension via GET /jobs/{id}."""
import threading
import time
import traceback
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import Any, Callable


class UserError(Exception):
    """An error whose message is safe and useful to show to the user."""


@dataclass
class Job:
    id: str
    kind: str
    status: str = "queued"          # queued | running | done | error
    stage: str = "Queued"
    progress: float = 0.0           # 0..1
    result: Any = None
    error: str | None = None
    created_at: float = field(default_factory=time.time)

    def update(self, stage: str | None = None, progress: float | None = None):
        if stage is not None:
            self.stage = stage
        if progress is not None:
            self.progress = max(0.0, min(1.0, progress))

    def public(self) -> dict:
        return {k: getattr(self, k) for k in ("id", "kind", "status", "stage", "progress", "result", "error")}


_jobs: dict[str, Job] = {}
_lock = threading.Lock()
# Two workers: one long transcription does not block a download.
_pool = ThreadPoolExecutor(max_workers=2)
_KEEP_SECONDS = 3600


def submit(kind: str, fn: Callable[[Job], Any]) -> Job:
    job = Job(id=uuid.uuid4().hex, kind=kind)
    with _lock:
        _prune()
        _jobs[job.id] = job

    def run():
        job.status = "running"
        try:
            job.result = fn(job)
            job.update("Done", 1.0)
            job.status = "done"
        except UserError as e:
            job.error, job.status = str(e), "error"
        except Exception as e:  # unexpected: keep the server alive, log the trace
            traceback.print_exc()
            job.error, job.status = f"Unexpected error: {e}", "error"

    _pool.submit(run)
    return job


def get(job_id: str) -> Job | None:
    return _jobs.get(job_id)


def active_count() -> int:
    return sum(j.status in ("queued", "running") for j in list(_jobs.values()))


def _prune():
    cutoff = time.time() - _KEEP_SECONDS
    for jid in [j.id for j in _jobs.values() if j.created_at < cutoff and j.status in ("done", "error")]:
        del _jobs[jid]
