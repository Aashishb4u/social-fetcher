// Service worker: the only component that talks to the local backend.
// Keeps the per-tab list of detected videos and polls job progress, pushing it to the
// toolbar (tab) and the side panel.
const API = 'http://127.0.0.1:8765';
const START_HINT = 'Backend is not running. Start it with: cd backend && ./run.sh';

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

// ---------- backend calls ----------
async function api(path, { method = 'GET', body, headers = {} } = {}) {
  let res;
  try {
    res = await fetch(API + path, {
      method,
      headers: { 'X-SF-Client': 'extension', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error(START_HINT);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof data.detail === 'string' ? data.detail : `Backend error ${res.status}`);
  return data;
}

const source = (v) => ({
  page_url: v.pageUrl, media_url: v.mediaUrl, title: v.title, thumbnail: v.thumbnail, platform: v.platform,
  variants: v.variants || null, key: v.key || null, duration: v.duration ?? null,
});

// Instagram/LinkedIn: the content script fetches the stream URLs with the user's session.
async function resolve(video, tabId) {
  if (!video.resolvable || video.variants) return video;
  const r = await chrome.tabs.sendMessage(tabId, { type: 'resolve', videoId: video.id })
    .catch(() => ({ ok: false, error: 'The page is not reachable. Reload it and try again.' }));
  if (!r?.ok) throw new Error(r?.error || 'Could not read this video from the page.');
  return {
    ...video, variants: r.variants || null, mediaUrl: r.mediaUrl || video.mediaUrl, key: r.key,
    title: r.title || video.title, duration: r.duration ?? video.duration, thumbnail: video.thumbnail || r.thumbnail,
  };
}

// ---------- state (storage.session survives service-worker restarts) ----------
const get = async (key, dflt) => (await chrome.storage.session.get(key))[key] ?? dflt;
const set = (key, val) => chrome.storage.session.set({ [key]: val });

// Serialised: several jobs poll at once, and parallel read-modify-write would drop updates.
let jobLock = Promise.resolve();
function updateJob(jobId, patch) {
  const run = jobLock.then(() => writeJob(jobId, patch));
  jobLock = run.catch(() => {});
  return run;
}

async function writeJob(jobId, patch) {
  const jobs = await get('jobs', {});
  jobs[jobId] = { ...jobs[jobId], ...patch };
  // keep the last 30 jobs only
  const ids = Object.keys(jobs).sort((a, b) => jobs[b].startedAt - jobs[a].startedAt);
  for (const id of ids.slice(30)) delete jobs[id];
  await set('jobs', jobs);
  return jobs[jobId];
}

function broadcast(msg, tabId) {
  chrome.runtime.sendMessage(msg).catch(() => {});             // side panel, if open
  if (tabId != null) chrome.tabs.sendMessage(tabId, msg).catch(() => {});  // toolbar
}

// ---------- jobs ----------
async function startJob({ action, video, quality, tabId }) {
  if (action === 'thumbnail') return startThumbnail(video, tabId);
  if (video.drm) throw new Error('This video is DRM-protected and cannot be processed.');
  video = await resolve(video, tabId);
  if (!video.pageUrl && !video.mediaUrl && !video.variants) throw new Error('No source found for this video. Open the post itself and try again.');
  const body = action === 'download' ? { ...source(video), quality, deliver: 'browser' }
    : action === 'mp3' ? { ...source(video), format: 'mp3', deliver: 'browser' } : source(video);
  // The optional Gemini key lives in this browser only; it is sent for transcription and nothing else.
  const gem = action === 'transcribe' ? (await chrome.storage.local.get('geminiKey')).geminiKey : null;
  const job = await api(`/${action === 'mp3' ? 'download' : action}`, {
    method: 'POST', body, headers: gem ? { 'X-Gemini-Key': gem } : {},
  });
  await track({ job, action, video, tabId });
  return job;
}

// Reel cover only: the content script already looked up the image URL, so no video source is sent.
async function startThumbnail(video, tabId) {
  const job = await api('/download', {
    method: 'POST', body: { ...source(video), format: 'thumbnail', deliver: 'browser', thumbnail_url: video.thumbnailUrl },
  });
  await track({ job, action: 'thumbnail', video, tabId });
  return job;
}

async function track({ job, action, video, tabId }) {
  const entry = await updateJob(job.id, { jobId: job.id, action, video, tabId, videoId: video.id, job, startedAt: Date.now() });
  broadcast({ type: 'job', ...entry }, tabId);
  poll(job.id);
}

// ---------- toolbar icon: the logo animates while a job runs ----------
const FRAMES = 24, FRAME_MS = 250;
let frameCache = null, iconTimer = null, frameNo = 0;
async function loadFrames() {
  frameCache ??= await Promise.all(Array.from({ length: FRAMES }, async (_, i) => {
    const imageData = {};
    for (const size of [16, 32]) {
      const blob = await (await fetch(chrome.runtime.getURL(`icons/anim/${String(i).padStart(2, '0')}-${size}.png`))).blob();
      const bmp = await createImageBitmap(blob);
      const ctx = new OffscreenCanvas(size, size).getContext('2d');
      ctx.drawImage(bmp, 0, 0, size, size);
      imageData[size] = ctx.getImageData(0, 0, size, size);
    }
    return imageData;
  }));
  return frameCache;
}
async function animateIcon(on) {
  if (!on) {
    clearInterval(iconTimer); iconTimer = null;
    chrome.action.setIcon({ path: { 16: 'icons/16.png', 32: 'icons/32.png', 48: 'icons/48.png', 128: 'icons/128.png' } }).catch(() => {});
    return;
  }
  if (iconTimer) return;
  const frames = await loadFrames().catch(() => null);
  if (!frames || iconTimer) return;
  iconTimer = setInterval(() => chrome.action.setIcon({ imageData: frames[frameNo++ % FRAMES] }).catch(() => {}), FRAME_MS);
}

const polling = new Set();
async function poll(jobId) {
  if (polling.has(jobId)) return;
  polling.add(jobId);
  animateIcon(true);
  let failures = 0;
  try {
    for (;;) {
      await new Promise((r) => setTimeout(r, 800));
      let job;
      try {
        job = await api(`/jobs/${jobId}`);
        failures = 0;
      } catch (e) {
        if (++failures < 4) continue;
        job = { ...(await get('jobs', {}))[jobId]?.job, status: 'error', error: e.message };
      }
      // A backend started before thumbnails existed ignores `format` and returns the video.
      if (job.status === 'done' && !/\.(jpe?g|png)$/i.test(job.result?.filename || '')
          && (await get('jobs', {}))[jobId]?.action === 'thumbnail') {
        job = { ...job, status: 'error', error: 'The backend is out of date. Run ./install.sh, then try again.' };
      }
      let downloadId;
      if (job.status === 'done' && job.result?.file_url) {
        // Chrome saves the file itself: its toolbar download bubble appears and "Show in folder" works.
        try {
          // Download All names files itself (folder/001); keep the backend's extension.
          const saveAs = (await get('jobs', {}))[jobId]?.video?.saveAs;
          const filename = saveAs ? saveAs + (job.result.filename.match(/\.\w+$/)?.[0] || '') : job.result.filename;
          downloadId = await chrome.downloads.download({
            url: API + job.result.file_url, filename, conflictAction: 'uniquify',
          });
        } catch (e) {
          job = { ...job, status: 'error', error: `Chrome could not save the file: ${e.message}` };
        }
      }
      const entry = await updateJob(jobId, downloadId != null ? { job, downloadId } : { job });
      broadcast({ type: 'job', ...entry }, entry.tabId);
      if (job.status === 'done' || job.status === 'error') {
        if (job.status === 'done' && entry.action === 'transcribe') {
          broadcast({ type: 'transcript', id: job.result.transcript_id, videoId: entry.videoId });
        }
        return;
      }
    }
  } finally {
    polling.delete(jobId);
    if (!polling.size) animateIcon(false);
  }
}

// Resume polling after a service-worker restart.
get('jobs', {}).then((jobs) => {
  for (const e of Object.values(jobs)) if (['queued', 'running'].includes(e.job?.status)) poll(e.jobId);
});

// ---------- messages ----------
const handlers = {
  async videos(msg, sender) {
    const tabId = sender.tab.id;
    await set(`videos:${tabId}`, { url: msg.url, videos: msg.videos, reels: msg.reels });
    broadcast({ type: 'videos', tabId });
  },
  async probe(msg, sender) {
    const video = await resolve(msg.video, msg.tabId ?? sender.tab?.id);
    return { info: await api('/detect', { method: 'POST', body: source(video) }) };
  },
  async start(msg, sender) {
    const tabId = msg.tabId ?? sender.tab?.id;
    return { job: await startJob({ ...msg, tabId }) };
  },
  async track(msg) {
    await track(msg);
  },
  async state(msg) {
    return {
      page: await get(`videos:${msg.tabId}`, { videos: [] }),
      jobs: await get('jobs', {}),
    };
  },
  async tab(msg) {
    await chrome.tabs.sendMessage(msg.tabId, msg.payload).catch(() => {});
  },
};

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const fn = handlers[msg.type];
  if (!fn || (msg.type === 'job' || msg.type === 'transcript')) return false;
  // Side panel must be opened synchronously inside the user's click, before any await.
  if (msg.type === 'start' && msg.action === 'transcribe' && sender.tab) {
    chrome.sidePanel.open({ tabId: sender.tab.id }).catch(() => {});
  }
  fn(msg, sender).then(
    (r) => reply({ ok: true, ...r }),
    (e) => reply({ ok: false, error: e.message }),
  );
  return true;  // async reply
});

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'loading' && info.url) {  // full navigation: the content script re-reports
    chrome.storage.session.remove(`videos:${tabId}`).then(() => broadcast({ type: 'videos', tabId }));
  }
});
chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove(`videos:${tabId}`));

// ---------- pages that were already open ----------
// Content scripts only load on navigation, so tabs open before the extension was installed,
// updated or reloaded stay blank until refreshed. Inject into them now.
const SITES = chrome.runtime.getManifest().host_permissions.filter((h) => !h.includes('127.0.0.1'));
async function injectOpenTabs() {
  for (const tab of await chrome.tabs.query({ url: SITES })) {
    if (tab.discarded || tab.id == null) continue;
    const target = { tabId: tab.id };
    try {
      if (/linkedin\.com/.test(tab.url)) {
        await chrome.scripting.executeScript({ target, files: ['content/page-hook.js'], world: 'MAIN' });
      }
      await chrome.scripting.executeScript({ target, files: ['content/platforms.js', 'content/detector.js', 'content/toolbar.js'] });
    } catch { /* restricted or closed tab: it picks the scripts up on its next load */ }
  }
}
chrome.runtime.onInstalled.addListener(injectOpenTabs);
