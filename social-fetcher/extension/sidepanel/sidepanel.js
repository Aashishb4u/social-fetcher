// Side panel: backend status, videos on the active tab, transcription history, transcript viewer.
const API = 'http://127.0.0.1:8765';
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const fmtDur = (s) => (s == null ? '' : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`);
const fmtDate = (t) => new Date(t * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const send = (msg) => chrome.runtime.sendMessage(msg).catch((e) => ({ ok: false, error: e.message }));

const state = { tabId: null, tabUrl: '', videos: [], reels: [], titles: {}, jobs: {}, online: null, qualities: {}, chosen: {}, viewer: null };

async function api(path, opts = {}) {
  const res = await fetch(API + path, { ...opts, headers: { 'X-SF-Client': 'sidepanel', ...(opts.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof data.detail === 'string' ? data.detail : `Backend error ${res.status}`);
  return data;
}

function toast(text, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = text;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), kind === 'err' ? 7000 : 3500);
}

// ---------- backend status ----------
const running = () => Object.values(state.jobs).some((j) => ['queued', 'running'].includes(j.job?.status));

async function checkHealth() {
  const before = state.online;
  try {
    const h = await api('/health');
    state.online = true;
    state.health = h;
  } catch {
    state.online = false;
  }
  renderStatus();
  if (before !== state.online) { renderVideos(); renderReels(); }  // buttons depend on the connection
}

function renderStatus() {
  const pill = $('#status');
  const busy = state.online && (running() || state.health?.active_jobs > 0);
  pill.className = `pill ${state.online === false ? 'off' : busy ? 'busy' : state.online ? 'ok' : ''}`;
  pill.textContent = state.online === false ? 'Disconnected' : busy ? 'Processing' : state.online ? 'Connected' : 'Checking…';
  if (state.health) pill.title = `Whisper ${state.health.whisper.model} on ${state.health.whisper.device}`;
  $('#offline').hidden = state.online !== false;
}

// ---------- detected videos ----------
async function loadTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  state.tabId = tab.id;
  state.tabUrl = tab.url || '';
  await refreshState();
}

async function refreshState() {
  const r = await send({ type: 'state', tabId: state.tabId });
  if (!r.ok) return;
  state.videos = r.page.videos || [];
  state.reels = r.page.reels || [];
  state.jobs = r.jobs || {};
  renderVideos();
  renderReels();
  loadTitles();
  renderStatus();
}

const latestJob = (videoId, action) =>
  Object.values(state.jobs)
    .filter((j) => j.videoId === videoId && j.action === action)
    .sort((a, b) => b.startedAt - a.startedAt)[0];

function jobBlock(entry, action) {
  if (!entry) return '';
  const { job } = entry;
  if (job.status === 'done') {
    return action !== 'transcribe'
      ? `<div class="result ok">✓ Downloaded: ${esc(job.result.filename)}${job.result.cached ? ' (from cache)' : ''}${
          entry.downloadId != null ? ` · <a data-reveal="${entry.downloadId}">Show in folder</a>` : ''}</div>`
      : `<div class="result ok">✓ Transcript ready · <a data-open="${esc(job.result.transcript_id)}">Open</a></div>`;
  }
  if (job.status === 'error') return `<div class="result err">✕ ${esc(job.error)}</div>`;
  const indet = !job.progress;
  return `<div class="progress"><div class="muted small">${{ download: 'Download', mp3: 'MP3' }[action] || 'Transcription'}: ${esc(job.stage)}</div>
    <div class="bar ${indet ? 'indet' : ''}"><i style="width:${Math.round((job.progress || 0) * 100)}%"></i></div></div>`;
}

const qualityOptions = (qs, chosen) => (qs?.length
  ? `<option value="">Best (${qs[0]}p)</option>` + qs.slice(1).map((h) => `<option value="${h}" ${String(h) === chosen ? 'selected' : ''}>${h}p</option>`).join('')
  : '<option value="">Best</option>');

let renderPending = false;
function renderVideos() {
  // Re-rendering would close an open quality dropdown; wait until it loses focus.
  if (document.activeElement?.tagName === 'SELECT') { renderPending = true; return; }
  renderPending = false;
  const supported = /instagram|facebook|linkedin|(^|\/\/|\.)x\.com|twitter|pinterest|youtube/.test(state.tabUrl);
  $('#count').textContent = state.videos.length + state.reels.length;
  $('#empty').hidden = state.videos.length + state.reels.length > 0;
  $('#emptyText').textContent = supported
    ? 'No videos detected on this page yet.'
    : 'Open Instagram, Facebook, LinkedIn, X, Pinterest or YouTube to detect videos.';
  $('#rescan').hidden = !supported;
  $('#emptyHint').hidden = !supported;
  $('#videos').innerHTML = state.videos.map((v) => {
    const dl = latestJob(v.id, 'download');
    const mp = latestJob(v.id, 'mp3');
    const tr = latestJob(v.id, 'transcribe');
    const busy = (e) => e && ['queued', 'running'].includes(e.job.status);
    const opts = qualityOptions(state.qualities[v.id], state.chosen[v.id]);
    const link = v.pageUrl || v.mediaUrl || '';
    const off = !v.usable || !state.online;
    return `<article class="card" data-id="${esc(v.id)}">
      <div class="card-top">
          <button class="thumb" data-highlight="${esc(v.id)}" title="Show on page" style="${v.thumbnail ? `background-image:url('${esc(v.thumbnail)}')` : ''}">
          ${v.duration ? `<span class="dur">${fmtDur(v.duration)}</span>` : ''}</button>
        <div class="meta grow">
          <span class="chip">${esc(v.platform)}</span>
          <span class="link" title="${esc(link)}">${esc(link.replace(/^https?:\/\/(www\.)?/, '') || 'No source link')}</span>
          ${v.drm ? '<span class="warn">DRM-protected: cannot be processed</span>'
            : !v.usable ? '<span class="warn">No post link found. Sponsored posts have none: open the post itself.</span>' : ''}
        </div>
      </div>
      <div class="actions">
        <select data-q="${esc(v.id)}" aria-label="Video quality" ${off ? 'disabled' : ''}>${opts}</select>
        <button class="btn dl" data-act="download" ${off || busy(dl) ? 'disabled' : ''}>Download</button>
        <button class="btn mp" data-act="mp3" title="Download the audio as an MP3" ${off || busy(mp) ? 'disabled' : ''}>MP3</button>
        <button class="btn tr" data-act="transcribe" ${off || busy(tr) ? 'disabled' : ''}>Transcribe</button>
      </div>
      ${jobBlock(dl, 'download')}${jobBlock(mp, 'mp3')}${jobBlock(tr, 'transcribe')}
    </article>`;
  }).join('');
}

async function loadQualities(videoId) {
  if (state.qualities[videoId]) return;
  const v = state.videos.find((x) => x.id === videoId);
  state.qualities[videoId] = [];  // avoid duplicate probes
  const r = await send({ type: 'probe', video: v, tabId: state.tabId });
  if (!r.ok) { delete state.qualities[videoId]; return toast(r.error, 'err'); }
  state.qualities[videoId] = r.info.qualities || [];
  const sel = document.querySelector(`select[data-q="${CSS.escape(videoId)}"]`);
  if (sel) sel.innerHTML = qualityOptions(state.qualities[videoId], state.chosen[videoId]);
}

$('#videos').addEventListener('change', (e) => {
  if (e.target.dataset.q) state.chosen[e.target.dataset.q] = e.target.value;
});
$('#videos').addEventListener('focusout', () => setTimeout(() => renderPending && renderVideos()));

$('#videos').addEventListener('mousedown', (e) => {
  const sel = e.target.closest('select[data-q]');
  if (sel) loadQualities(sel.dataset.q);
});
$('#videos').addEventListener('focusin', (e) => {
  const sel = e.target.closest('select[data-q]');
  if (sel) loadQualities(sel.dataset.q);
});

// Hover preview: a larger, live frame of the video, refreshed while the pointer stays on the thumbnail.
const peek = Object.assign(document.createElement('div'), { id: 'peek', hidden: true });
document.body.appendChild(peek);
let peekTimer = null;
function hidePeek() { clearInterval(peekTimer); peekTimer = null; peek.hidden = true; }
$('#videos').addEventListener('mouseover', (e) => {
  const th = e.target.closest('.thumb[data-highlight]');
  if (!th || (e.relatedTarget && th.contains(e.relatedTarget))) return;
  const v = state.videos.find((x) => x.id === th.dataset.highlight);
  const show = (src) => {
    if (!src) return;
    peek.style.backgroundImage = `url('${src}')`;
    const r = th.getBoundingClientRect();
    peek.style.left = `${Math.min(r.right + 10, innerWidth - 158)}px`;
    peek.style.top = `${Math.min(Math.max(r.top, 8), innerHeight - 8 - 200)}px`;
    peek.hidden = false;
  };
  show(v?.thumbnail);
  const tick = async () => {
    const r = await chrome.tabs.sendMessage(state.tabId, { type: 'frame', videoId: th.dataset.highlight }).catch(() => null);
    if (r?.frame && peekTimer) show(r.frame);
  };
  clearInterval(peekTimer);
  peekTimer = setInterval(tick, 600);
  tick();
});
$('#videos').addEventListener('mouseout', (e) => {
  const th = e.target.closest('.thumb[data-highlight]');
  if (th && !th.contains(e.relatedTarget)) hidePeek();
});
$('#videos').addEventListener('scroll', hidePeek, true);

$('#videos').addEventListener('click', async (e) => {
  const open = e.target.closest('[data-open]');
  if (open) return openTranscript(open.dataset.open);
  const reveal = e.target.closest('[data-reveal]');
  if (reveal) return chrome.downloads.show(Number(reveal.dataset.reveal));
  const hl = e.target.closest('[data-highlight]');
  if (hl) return send({ type: 'tab', tabId: state.tabId, payload: { type: 'highlight', videoId: hl.dataset.highlight } });
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const card = btn.closest('.card');
  const video = state.videos.find((v) => v.id === card.dataset.id);
  const q = card.querySelector('select').value;
  btn.disabled = true;
  const r = await send({ type: 'start', action: btn.dataset.act, video, quality: q ? Number(q) : null, tabId: state.tabId });
  if (!r.ok) { toast(r.error, 'err'); btn.disabled = false; }
});

// ---------- reel thumbnails (profile Reels page) ----------
const reelTitle = (code) => state.titles[code] || `Reel ${code}`;

function renderReels() {
  $('#reelsBox').hidden = !state.reels.length;
  $('#reels').innerHTML = state.reels.map(({ code, preview }) => {
    const e = latestJob(`reel:${code}`, 'thumbnail');
    const status = e?.job.status;
    const busy = status === 'queued' || status === 'running';
    const note = status === 'done' ? '<span class="ok">✓ Downloaded</span>'
      : status === 'error' ? `<span class="err">${esc(e.job.error)}</span>` : '';
    return `<li class="reel">
      <span class="reel-img" style="${preview ? `background-image:url('${esc(preview)}')` : ''}"></span>
      <span class="grow"><span class="reel-title" title="${esc(reelTitle(code))}">${esc(reelTitle(code))}</span>${note}</span>
      <button class="btn ghost" data-reel="${esc(code)}" aria-label="Download thumbnail: ${esc(reelTitle(code))}" ${!state.online || busy ? 'disabled' : ''}>${busy ? '…' : 'Download'}</button>
    </li>`;
  }).join('');
}

// Instagram has no reel titles: use the caption's first line. One request at a time, only while the panel is open.
let titlesLoading = false, titlesPausedUntil = 0;
async function loadTitles() {
  if (titlesLoading || Date.now() < titlesPausedUntil) return;
  titlesLoading = true;
  const tabId = state.tabId;
  let next;
  while (tabId === state.tabId && (next = state.reels.find((x) => !(x.code in state.titles)))) {
    const r = await chrome.tabs.sendMessage(tabId, { type: 'reelInfo', code: next.code }).catch(() => null);
    if (!r?.ok) { titlesPausedUntil = Date.now() + 60000; break; }  // refused: do not hammer Instagram
    state.titles[next.code] = r.title || 'Untitled reel';
    renderReels();
    await new Promise((done) => setTimeout(done, 300));
  }
  titlesLoading = false;
}

$('#reels').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-reel]');
  if (!btn) return;
  btn.disabled = true;
  const r = await chrome.tabs.sendMessage(state.tabId, { type: 'reelThumb', code: btn.dataset.reel }).catch(() => null);
  if (!r?.ok) { toast(r?.error || 'Reload the Instagram page and try again.', 'err'); btn.disabled = false; }
});

$('#rescan').addEventListener('click', () => send({ type: 'tab', tabId: state.tabId, payload: { type: 'rescan' } }));

// ---------- local file ----------
$('#file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  toast(`Uploading ${file.name}…`);
  try {
    const fd = new FormData();
    fd.append('file', file);
    const { geminiKey } = await chrome.storage.local.get('geminiKey');
    const job = await api('/upload', { method: 'POST', body: fd, headers: geminiKey ? { 'X-Gemini-Key': geminiKey } : {} });
    await send({ type: 'track', job, action: 'transcribe', video: { id: `file-${job.id}`, platform: 'Local file', title: file.name } });
    toast('Transcribing… the result opens here when ready.');
  } catch (err) {
    toast(err.message, 'err');
  }
});

// ---------- history ----------
let historyCache = [];
async function loadHistory() {
  try {
    historyCache = await api('/history');
  } catch (e) {
    historyCache = [];
  }
  $('#historyEmpty').hidden = historyCache.length > 0;
  $('#history').innerHTML = historyCache.map((h) => `
    <article class="card hist" data-open="${esc(h.id)}" tabindex="0">
      <div class="thumb" style="${h.thumbnail ? `background-image:url('${esc(h.thumbnail)}')` : ''}">
        ${h.duration ? `<span class="dur">${fmtDur(h.duration)}</span>` : ''}</div>
      <div class="meta grow">
        <span class="chip">${esc(h.platform || 'Web')}</span>
        <span class="preview">${esc(h.preview || '(no speech found)')}</span>
        <span class="muted small">${fmtDate(h.created_at)}</span>
      </div>
      <div class="actions" style="flex-direction:column">
        <button class="icon-btn" data-copy="${esc(h.id)}" title="Copy transcript" aria-label="Copy transcript">⧉</button>
        <button class="icon-btn" data-dl="${esc(h.id)}" title="Download .txt" aria-label="Download transcript">⤓</button>
        <button class="icon-btn" data-del="${esc(h.id)}" title="Delete" aria-label="Delete transcript">🗑</button>
      </div>
    </article>`).join('');
}

const fetchTranscript = (id) => api(`/history/${id}`);

$('#history').addEventListener('click', async (e) => {
  const t = e.target.closest('[data-copy],[data-dl],[data-del]');
  try {
    if (t?.dataset.copy) return copyText((await fetchTranscript(t.dataset.copy)).text);
    if (t?.dataset.dl) return downloadTxt(await fetchTranscript(t.dataset.dl));
    if (t?.dataset.del) {
      await api(`/history/${t.dataset.del}`, { method: 'DELETE' });
      toast('Transcript deleted');
      return loadHistory();
    }
    const card = e.target.closest('[data-open]');
    if (card) openTranscript(card.dataset.open);
  } catch (err) {
    toast(err.message, 'err');
  }
});
$('#history').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.dataset.open) openTranscript(e.target.dataset.open);
});

// ---------- transcript viewer ----------
const stamp = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function transcriptText(t, withStamps) {
  return withStamps ? t.segments.map((s) => `[${stamp(s.start)}] ${s.text}`).join('\n') : t.text;
}

async function openTranscript(id) {
  try {
    state.viewer = await fetchTranscript(id);
  } catch (e) {
    return toast(e.message, 'err');
  }
  const t = state.viewer;
  $('#vTitle').textContent = t.title || 'Transcript';
  $('#vMeta').textContent = [t.platform, fmtDate(t.created_at), t.duration && fmtDur(t.duration), t.language?.toUpperCase(), t.engine === 'whisper+gemini' && 'Refined with Gemini']
    .filter(Boolean).join(' · ');
  renderViewerText();
  $('#viewer').hidden = false;
  $('#vBack').focus();
}

function renderViewerText() {
  const t = state.viewer;
  if (!t.text) { $('#vText').textContent = 'No speech was detected in this video.'; return; }
  $('#vText').innerHTML = $('#vStamps').checked
    ? t.segments.map((s) => `<div><span class="ts">${stamp(s.start)}</span>${esc(s.text)}</div>`).join('')
    : esc(t.text);
}

async function copyText(text) {
  await navigator.clipboard.writeText(text);
  toast('Transcript copied', 'ok');
}

function downloadTxt(t, withStamps = false) {
  const header = [t.title, t.source_url, `${t.platform || ''} · ${fmtDate(t.created_at)}`].filter(Boolean).join('\n');
  const blob = new Blob([`${header}\n\n${transcriptText(t, withStamps)}\n`], { type: 'text/plain' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `transcript-${(t.title || t.id).replace(/[^\w\- ]+/g, '').trim().slice(0, 60) || t.id}.txt`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

$('#vBack').addEventListener('click', () => { $('#viewer').hidden = true; state.viewer = null; });
$('#vCopy').addEventListener('click', () => copyText(transcriptText(state.viewer, $('#vStamps').checked)));
$('#vDownload').addEventListener('click', () => downloadTxt(state.viewer, $('#vStamps').checked));
$('#vStamps').addEventListener('change', renderViewerText);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#viewer').hidden) $('#vBack').click(); });

// ---------- tabs & wiring ----------
function showView(name) {
  document.querySelectorAll('.tab').forEach((t) => {
    t.classList.toggle('active', t.dataset.view === name);
    t.setAttribute('aria-selected', t.dataset.view === name);
  });
  $('#view-page').hidden = name !== 'page';
  $('#view-history').hidden = name !== 'history';
  if (name === 'history') loadHistory();
}
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => showView(t.dataset.view)));

$('#copyCmd').addEventListener('click', () => navigator.clipboard.writeText($('#startCmd').textContent).then(() => toast('Command copied', 'ok')));

// Gemini key (optional): chrome.storage.local, so it survives restarts but never leaves this browser except
// as a header to the local backend when a transcription starts.
async function renderGem() {
  const { geminiKey } = await chrome.storage.local.get('geminiKey');
  $('#gemState').textContent = geminiKey ? `on · …${geminiKey.slice(-4)}` : 'off';
  $('#gemState').classList.toggle('on', !!geminiKey);
  $('#gemRemove').hidden = !geminiKey;
  $('#gemKey').value = '';
  $('#gemKey').placeholder = geminiKey ? 'Paste a new key to replace it' : 'Gemini API key';
}
$('#gemSave').addEventListener('click', async () => {
  const key = $('#gemKey').value.trim();
  if (!key) return toast('Paste your Gemini key first.', 'err');
  await chrome.storage.local.set({ geminiKey: key });
  await renderGem();
  toast('Saved. New transcripts will be checked by Gemini.', 'ok');
});
$('#gemRemove').addEventListener('click', async () => {
  await chrome.storage.local.remove('geminiKey');
  await renderGem();
  toast('Gemini key removed.', 'ok');
});
renderGem();

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'videos' && msg.tabId === state.tabId) refreshState();
  if (msg.type === 'job') {
    state.jobs[msg.jobId] = msg;
    renderVideos();
    renderStatus();
    if (msg.job.status === 'done' && msg.action === 'transcribe' && msg.job.result?.note) toast(msg.job.result.note, 'err');
    if (msg.job.status === 'done' && msg.action !== 'transcribe') toast(`Downloaded: ${msg.job.result.filename}`, 'ok');
    if (msg.job.status === 'error' && !state.videos.some((v) => v.id === msg.videoId)) toast(msg.job.error, 'err');
  }
  if (msg.type === 'transcript') {
    toast('Transcript ready', 'ok');
    openTranscript(msg.id);
    if (!$('#view-history').hidden) loadHistory();
  }
});

chrome.tabs.onActivated.addListener(loadTab);
chrome.tabs.onUpdated.addListener((tabId, info) => { if (tabId === state.tabId && info.url) loadTab(); });

loadTab();
checkHealth();
setInterval(checkHealth, 4000);
