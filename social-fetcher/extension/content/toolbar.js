// Two-icon floating toolbar (Download, Transcribe) at the top-right corner of each video.
// Lives in a closed shadow root on <body> so site CSS and the site's own controls are untouched.
(() => {
  const SF = window.__SF;
  if (!SF || SF.toolbarStarted) return;
  SF.toolbarStarted = true;
  // A reloaded extension re-injects into open tabs; drop the orphaned toolbar of the old copy.
  document.querySelectorAll('#sf-toolbar-host').forEach((el) => el.remove());
  const host = document.createElement('div');
  host.id = 'sf-toolbar-host';
  host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>
    .bar{position:fixed;display:none;gap:4px;padding:4px;border-radius:12px;pointer-events:auto;
      background:rgba(17,17,27,.72);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);
      box-shadow:0 4px 16px rgba(0,0,0,.25);font:500 12px/1.2 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
      opacity:0;transition:opacity .15s}
    .bar.show{display:flex;opacity:1}
    button{all:unset;box-sizing:border-box;width:32px;height:32px;border-radius:9px;display:grid;place-items:center;
      cursor:pointer;color:#fff;position:relative;transition:background .15s,transform .1s}
    button:hover{background:rgba(255,255,255,.16)} button:active{transform:scale(.94)}
    button[disabled]{opacity:.4;cursor:not-allowed}
    button.dl:hover{background:#2563eb} button.mp:hover{background:#db2777} button.th:hover{background:#0d9488} button.tr:hover{background:#7c3aed}
    button.done,button.done:hover{background:#16a34a} button.err,button.err:hover{background:#dc2626}
    svg{width:18px;height:18px}
    .ring{position:absolute;inset:3px;width:26px;height:26px;transform:rotate(-90deg)}
    .ring circle{fill:none;stroke-width:3}
    .ring .bg{stroke:rgba(255,255,255,.2)} .ring .fg{stroke:#fff;stroke-linecap:round;transition:stroke-dashoffset .3s}
    .spin{animation:spin 1s linear infinite} @keyframes spin{to{transform:rotate(270deg)}}
    .pct{font-size:9px;font-weight:700}
    .tip{position:absolute;top:calc(100% + 6px);right:0;max-width:260px;width:max-content;padding:6px 9px;border-radius:8px;
      background:#11111b;color:#fff;white-space:normal;display:none;box-shadow:0 4px 12px rgba(0,0,0,.3)}
    .tip.show{display:block} .tip.err{background:#7f1d1d}
    .menu{position:absolute;top:calc(100% + 6px);right:0;min-width:120px;padding:4px;border-radius:10px;background:#11111b;display:none}
    .menu.show{display:block}
    .menu div{padding:7px 10px;border-radius:7px;color:#fff;cursor:pointer} .menu div:hover{background:#2563eb}
    .bulk{position:fixed;top:12px;left:50%;transform:translateX(-50%);display:none;align-items:center;gap:10px;
      padding:6px 12px 6px 6px;border-radius:12px;pointer-events:auto;color:#fff;background:rgba(17,17,27,.85);
      backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);box-shadow:0 4px 16px rgba(0,0,0,.25);
      font:500 13px/1.2 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
    .bulk.show{display:flex}
    .bulk button{width:auto;padding:0 14px;background:#2563eb;font-weight:600}
    .bulk button:hover{background:#1d4ed8} .bulk.running button{background:#d97706} .bulk.running button:hover{background:#b45309}
    .bulk.paused .st{color:#fbbf24;font-weight:700}
  </style>`;
  document.body.appendChild(host);

  const ICON = {
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/></svg>',
    thumbnail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="m21 16-5-5-9 9"/></svg>',
    mp3: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/></svg>',
    transcribe: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/><path d="M8.5 10.5h7M8.5 13.5h4.5"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5 9-10"/></svg>',
    error: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M12 7v6M12 17h.01"/></svg>',
  };
  const C = 2 * Math.PI * 10;
  const ring = (p) => p == null
    ? `<svg class="ring spin" viewBox="0 0 26 26"><circle class="bg" cx="13" cy="13" r="10"/><circle class="fg" cx="13" cy="13" r="10" stroke-dasharray="${C}" stroke-dashoffset="${C * 0.7}"/></svg>`
    : `<svg class="ring" viewBox="0 0 26 26"><circle class="bg" cx="13" cy="13" r="10"/><circle class="fg" cx="13" cy="13" r="10" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - p)}"/></svg><span class="pct">${Math.round(p * 100)}</span>`;

  const bars = new Map();  // videoId -> {el, btn:{download,transcribe}, tip, menu, busy}
  const tiles = new Map();  // 'reel:CODE' -> grid link on a profile's Reels page (thumbnail only)
  let hovered = null;

  function makeBar(id) {
    const el = document.createElement('div');
    el.className = 'bar';
    el.innerHTML = `<button class="dl" data-a="download" title="Download video" aria-label="Download video">${ICON.download}</button>
      <button class="mp" data-a="mp3" title="Download audio as MP3" aria-label="Download audio as MP3">${ICON.mp3}</button>
      <button class="tr" data-a="transcribe" title="Transcribe with local Whisper" aria-label="Transcribe video">${ICON.transcribe}</button>
      <div class="tip" role="status"></div><div class="menu" role="menu"></div>`;
    if (id.startsWith('reel:')) {
      el.querySelectorAll('button').forEach((b) => b.remove());
      el.insertAdjacentHTML('afterbegin', `<button class="dl" data-a="download" title="Download reel" aria-label="Download reel">${ICON.download}</button><button class="th" data-a="thumbnail" title="Download thumbnail (highest resolution)" aria-label="Download thumbnail">${ICON.thumbnail}</button>`);
    }
    const bar = {
      el, tip: el.querySelector('.tip'), menu: el.querySelector('.menu'), busy: new Set(),
      btn: { download: el.querySelector('.dl'), thumbnail: el.querySelector('.th'), mp3: el.querySelector('.mp'), transcribe: el.querySelector('.tr') },
    };
    // Keep clicks away from the site's own handlers (play/pause, open post, etc.).
    for (const t of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick']) {
      el.addEventListener(t, (e) => e.stopPropagation());
    }
    el.addEventListener('click', (e) => {
      e.preventDefault();
      const b = e.target.closest('button');
      const q = e.target.closest('.menu div');
      if (q) return startDownload(id, q.dataset.q ? Number(q.dataset.q) : null);
      if (b && !b.disabled) ({ download: id.startsWith('reel:') ? onReelDownload : onDownload, mp3: onQuick('mp3'), thumbnail: onThumbnail, transcribe: onTranscribe })[b.dataset.a](id);
    });
    root.appendChild(el);
    bars.set(id, bar);
    return bar;
  }

  function tip(bar, text, isErr = false, ms = 0) {
    bar.tip.textContent = text;
    bar.tip.className = `tip ${text ? 'show' : ''} ${isErr ? 'err' : ''}`;
    clearTimeout(bar.tipTimer);
    if (ms) bar.tipTimer = setTimeout(() => tip(bar, ''), ms);
  }

  function setBtn(bar, action, state, progress) {
    const b = bar.btn[action];
    b.classList.remove('done', 'err');
    if (state === 'busy') { bar.busy.add(action); b.innerHTML = ring(progress); return; }
    bar.busy.delete(action);
    if (state === 'done' || state === 'err') {
      b.classList.add(state);
      b.innerHTML = ICON[state === 'done' ? 'check' : 'error'];
      setTimeout(() => { b.classList.remove(state); b.innerHTML = ICON[action]; }, state === 'done' ? 2500 : 6000);
    } else b.innerHTML = ICON[action];
  }

  const send = (msg) => chrome.runtime.sendMessage(msg).catch((e) => ({ ok: false, error: e.message }));
  const describe = (id) => SF.tracked.get(id) && SF.describe(SF.tracked.get(id));

  async function onDownload(id) {
    const bar = bars.get(id);
    if (bar.menu.classList.contains('show')) return bar.menu.classList.remove('show');
    setBtn(bar, 'download', 'busy', null);
    tip(bar, 'Checking available qualities…');
    const r = await send({ type: 'probe', video: describe(id) });
    if (!r.ok) { setBtn(bar, 'download', 'err'); return tip(bar, r.error, true, 8000); }
    setBtn(bar, 'download', 'idle');
    tip(bar, '');
    const qs = r.info.qualities || [];
    if (qs.length < 2) return startDownload(id, null);
    bar.menu.innerHTML = `<div data-q="">Best (${qs[0]}p)</div>` + qs.slice(1).map((h) => `<div data-q="${h}">${h}p</div>`).join('');
    bar.menu.classList.add('show');
  }

  async function startDownload(id, quality) {
    const bar = bars.get(id);
    bar.menu.classList.remove('show');
    setBtn(bar, 'download', 'busy', 0);
    const r = await send({ type: 'start', action: 'download', video: describe(id), quality });
    if (!r.ok) { setBtn(bar, 'download', 'err'); tip(bar, r.error, true, 8000); }
  }

  async function onThumbnail(id) {
    const bar = bars.get(id) || makeBar(id);
    setBtn(bar, 'thumbnail', 'busy', 0);
    const code = id.slice('reel:'.length);
    const url = `https://www.instagram.com/reel/${code}/`;
    const r = await SF.reelCover(code).then(
      (c) => send({ type: 'start', action: 'thumbnail',
        video: { id, platform: SF.platform, pageUrl: url, key: url, title: c.title || `Reel ${code}`, thumbnailUrl: c.url } }),
      (e) => ({ ok: false, error: e.message }),
    );
    if (!r.ok) { setBtn(bar, 'thumbnail', 'err'); tip(bar, r.error, true, 8000); }
    return r;
  }

  // Reels grid: resolve the stream from the shortcode, then download the best quality.
  // saveAs (optional) names the saved file, without extension.
  function startReelDownload(code, saveAs) {
    const url = `https://www.instagram.com/reel/${code}/`;
    return SF.reelResolve(code).then(
      (v) => send({ type: 'start', action: 'download', quality: null,
        video: { id: `reel:${code}`, platform: SF.platform, pageUrl: url, ...v, title: v.title || `Reel ${code}`, saveAs } }),
      (e) => ({ ok: false, error: e.message }),
    );
  }

  async function onReelDownload(id) {
    const bar = bars.get(id);
    setBtn(bar, 'download', 'busy', null);
    const r = await startReelDownload(id.slice('reel:'.length));
    if (!r.ok) { setBtn(bar, 'download', 'err'); tip(bar, r.error, true, 8000); }
  }

  // One-click action without a quality menu.
  const onQuick = (action) => async (id) => {
    const bar = bars.get(id);
    bar.menu.classList.remove('show');
    setBtn(bar, action, 'busy', 0);
    const r = await send({ type: 'start', action, video: describe(id) });
    if (!r.ok) { setBtn(bar, action, 'err'); tip(bar, r.error, true, 8000); }
  };

  async function onTranscribe(id) {
    const bar = bars.get(id);
    setBtn(bar, 'transcribe', 'busy', 0);
    const r = await send({ type: 'start', action: 'transcribe', video: describe(id) });
    if (!r.ok) { setBtn(bar, 'transcribe', 'err'); tip(bar, r.error, true, 8000); }
  }

  // Side panel list: titles and downloads for reels on the grid.
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg.type === 'reelThumb') { onThumbnail(`reel:${msg.code}`).then(reply); return true; }
    if (msg.type === 'reelInfo' && SF.reelCover) {
      SF.reelCover(msg.code).then((c) => reply({ ok: true, title: c.title }), (e) => reply({ ok: false, error: e.message }));
      return true;
    }
  });

  // Progress pushed by the service worker (also for jobs started from the side panel).
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type !== 'job') return;
    const bar = bars.get(msg.videoId) || (SF.tracked.has(msg.videoId) && makeBar(msg.videoId));
    if (!bar) return;
    const { job, action } = msg;
    if (job.status === 'done') {
      setBtn(bar, action, 'done');
      tip(bar, action === 'transcribe' ? 'Transcript ready in the side panel' : `Downloaded: ${job.result.filename}`, false, 4000);
    } else if (job.status === 'error') {
      setBtn(bar, action, 'err');
      tip(bar, job.error, true, 8000);
    } else {
      setBtn(bar, action, 'busy', job.progress);
      tip(bar, job.stage);
    }
    layout();
  });

  // Show the bar for the hovered video, for any video with a running job, and always for Reels grid tiles.
  function layout() {
    bulkEl.classList.toggle('show', !!SF.isReelsGrid?.());
    if (SF.reelCode) {
      for (const a of document.querySelectorAll('a[href*="/reel/"]')) {
        const code = SF.reelCode(a);
        if (code) tiles.set(`reel:${code}`, a);
      }
    }
    // Instagram is a single-page app: drop tiles that left the page.
    for (const [id, a] of tiles) if (!a.isConnected || !SF.reelCode(a)) tiles.delete(id);
    for (const [id, v] of [...SF.tracked, ...tiles]) {
      const bar = bars.get(id) || makeBar(id);
      const r = v.getBoundingClientRect();
      const onScreen = r.bottom > 0 && r.top < innerHeight && r.width > 0;
      const show = onScreen && (tiles.has(id) || hovered === id || bar.busy.size > 0 || bar.menu.classList.contains('show') ||
        bar.tip.classList.contains('show'));
      bar.el.classList.toggle('show', show);
      if (!show) continue;
      const info = tiles.has(id) ? { usable: true } : SF.describe(v);
      for (const b of Object.values(bar.btn).filter(Boolean)) {  // reel tiles have one button
        b.disabled = !info.usable && !bar.busy.size;
        if (!info.usable) b.title = info.drm ? 'DRM-protected video: cannot be processed' : 'No post link found (sponsored posts have none). Open the post itself and try again.';
      }
      bar.el.style.top = `${Math.max(r.top, 0) + 10}px`;
      bar.el.style.left = `${Math.min(r.right, innerWidth) - bar.el.offsetWidth - 10}px`;
    }
    for (const [id, bar] of bars) if (!SF.tracked.has(id) && !tiles.has(id)) { bar.el.remove(); bars.delete(id); }
  }

  // ---------- Download All (profile Reels grid) ----------
  // Scrolls to the bottom to collect every reel, then downloads them one by one, newest first,
  // as <username>-reels/001.mp4, 002.mp4, ... with 15 s between downloads. Pause stops it; Resume skips finished reels.
  const DELAY_S = 15;
  const bulkEl = document.createElement('div');
  bulkEl.className = 'bulk';
  bulkEl.innerHTML = '<button type="button"></button><span class="st" role="status" aria-live="polite"></span>';
  root.appendChild(bulkEl);
  const bulk = { state: 'idle', order: [], done: new Set(), path: '', token: 0, current: 0, next: 0, found: 0, error: '', inflight: null };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const bulkKey = (path) => `bulk:${path.replace(/\/$/, '')}`;
  const saveBulk = () => chrome.storage.local.set({ [bulkKey(bulk.path)]: { order: bulk.order, done: [...bulk.done] } });
  // False once paused, superseded by a newer run, or the user left this Reels page.
  const active = (token) => {
    if (token !== bulk.token) return false;
    if (location.pathname !== bulk.path && bulk.state !== 'paused') { bulk.state = 'paused'; renderBulk(); }
    return bulk.state === 'scanning' || bulk.state === 'running';
  };

  function renderBulk() {
    const total = bulk.order.length, done = bulk.done.size, left = total - done;
    const counts = `${done} done · ${left} left`;
    bulkEl.className = `bulk ${bulkEl.classList.contains('show') ? 'show' : ''} ${['scanning', 'running'].includes(bulk.state) ? 'running' : bulk.state}`;
    const btn = bulkEl.querySelector('button');
    btn.textContent = { idle: 'Download All', scanning: 'Pause', running: 'Pause', paused: 'Resume', finished: 'Download All' }[bulk.state];
    btn.setAttribute('aria-label', `${btn.textContent} reels`);
    bulkEl.querySelector('.st').textContent = {
      idle: '',
      scanning: `Loading all reels… ${bulk.found} found`,
      running: `Downloading ${bulk.current} of ${total} · ${counts}${bulk.next ? ` · next in ${bulk.next}s` : ''}`,
      paused: `Paused · ${counts}`,
      finished: left ? `Stopped · ${counts} (${left} failed: click to retry)${bulk.error ? ` · ${bulk.error}` : ''}` : `All ${total} reels downloaded`,
    }[bulk.state];
  }

  // Instagram loads the grid as you scroll; stop when neither the page height nor the reel count grows.
  async function loadAllReels(token) {
    let still = 0, lastH = 0, lastN = -1;
    while (still < 4) {
      if (!active(token)) return false;
      scrollTo(0, document.documentElement.scrollHeight);
      await sleep(1500);
      const h = document.documentElement.scrollHeight;
      bulk.found = SF.reels().length;
      still = h === lastH && bulk.found === lastN ? still + 1 : 0;
      lastH = h; lastN = bulk.found;
      renderBulk();
    }
    return true;
  }

  // Resolves with the finished job (status done or error), pushed by the service worker.
  const waiters = new Map();
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'job' && ['done', 'error'].includes(msg.job?.status)) waiters.get(msg.jobId)?.(msg.job);
  });

  async function downloadOne(code, n) {
    const user = bulk.path.split('/')[1];
    const r = await startReelDownload(code, `${user}-reels/${String(n).padStart(3, '0')}`);
    if (!r.ok) { bulk.error = r.error; return false; }
    const job = await new Promise((res) => waiters.set(r.job.id, res));
    waiters.delete(r.job.id);
    if (job.status !== 'done') { bulk.error = job.error; return false; }
    bulk.done.add(code);
    await saveBulk();
    return true;
  }

  async function bulkStart() {
    const token = ++bulk.token;
    if (bulk.path !== location.pathname) {
      bulk.path = location.pathname;
      const saved = (await chrome.storage.local.get(bulkKey(bulk.path)))[bulkKey(bulk.path)] || { order: [], done: [] };
      bulk.order = saved.order;
      bulk.done = new Set(saved.done);
    }
    bulk.error = '';
    bulk.state = 'scanning';
    renderBulk();
    scrollTo(0, 0);
    await sleep(800);
    if (!(await loadAllReels(token))) return;
    // shortcut: numbers stay fixed across runs, so reels posted after the first run are appended at the end.
    for (const { code } of SF.reels()) if (!bulk.order.includes(code)) bulk.order.push(code);
    await saveBulk();
    scrollTo({ top: 0, behavior: 'smooth' });
    await bulk.inflight;  // a download still finishing from before the pause must not be started twice
    if (!active(token)) return;
    bulk.state = 'running';
    let first = true;
    for (let i = 0; i < bulk.order.length; i++) {
      const code = bulk.order[i];
      if (bulk.done.has(code)) continue;
      if (!first) {
        for (bulk.next = DELAY_S; bulk.next > 0; bulk.next--) {
          if (!active(token)) { bulk.next = 0; return; }
          renderBulk();
          await sleep(1000);
        }
      }
      if (!active(token)) return;
      first = false;
      bulk.current = i + 1;
      renderBulk();
      bulk.inflight = downloadOne(code, i + 1);
      await bulk.inflight;
      bulk.inflight = null;
      renderBulk();
    }
    if (active(token)) { bulk.state = 'finished'; renderBulk(); }
  }

  for (const t of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick']) {
    bulkEl.addEventListener(t, (e) => e.stopPropagation());
  }
  bulkEl.querySelector('button').addEventListener('click', () => {
    if (bulk.state === 'scanning' || bulk.state === 'running') { bulk.state = 'paused'; bulk.next = 0; renderBulk(); }
    else bulkStart();
  });
  renderBulk();

  let raf = 0;
  const queue = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; layout(); }); };

  document.addEventListener('mousemove', (e) => {
    let hit = null;
    for (const [id, v] of [...SF.tracked, ...tiles]) {
      const r = v.getBoundingClientRect();
      if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) { hit = id; break; }
    }
    if (hit !== hovered) { hovered = hit; queue(); }
  }, { passive: true });
  addEventListener('scroll', queue, { passive: true, capture: true });
  addEventListener('resize', queue, { passive: true });
  SF.listeners.push(queue);
})();
