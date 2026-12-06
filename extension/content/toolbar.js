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
    button.dl:hover{background:#2563eb} button.mp:hover{background:#db2777} button.tr:hover{background:#7c3aed}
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
  </style>`;
  document.body.appendChild(host);

  const ICON = {
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/></svg>',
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
  let hovered = null;

  function makeBar(id) {
    const el = document.createElement('div');
    el.className = 'bar';
    el.innerHTML = `<button class="dl" data-a="download" title="Download video" aria-label="Download video">${ICON.download}</button>
      <button class="mp" data-a="mp3" title="Download audio as MP3" aria-label="Download audio as MP3">${ICON.mp3}</button>
      <button class="tr" data-a="transcribe" title="Transcribe with local Whisper" aria-label="Transcribe video">${ICON.transcribe}</button>
      <div class="tip" role="status"></div><div class="menu" role="menu"></div>`;
    const bar = {
      el, tip: el.querySelector('.tip'), menu: el.querySelector('.menu'), busy: new Set(),
      btn: { download: el.querySelector('.dl'), mp3: el.querySelector('.mp'), transcribe: el.querySelector('.tr') },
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
      if (b && !b.disabled) ({ download: onDownload, mp3: onMp3, transcribe: onTranscribe })[b.dataset.a](id);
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

  async function onMp3(id) {
    const bar = bars.get(id);
    bar.menu.classList.remove('show');
    setBtn(bar, 'mp3', 'busy', 0);
    const r = await send({ type: 'start', action: 'mp3', video: describe(id) });
    if (!r.ok) { setBtn(bar, 'mp3', 'err'); tip(bar, r.error, true, 8000); }
  }

  async function onTranscribe(id) {
    const bar = bars.get(id);
    setBtn(bar, 'transcribe', 'busy', 0);
    const r = await send({ type: 'start', action: 'transcribe', video: describe(id) });
    if (!r.ok) { setBtn(bar, 'transcribe', 'err'); tip(bar, r.error, true, 8000); }
  }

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

  // Show the bar for the hovered video, and for any video with a running job.
  function layout() {
    for (const [id, v] of SF.tracked) {
      const bar = bars.get(id) || makeBar(id);
      const r = v.getBoundingClientRect();
      const onScreen = r.bottom > 0 && r.top < innerHeight && r.width > 0;
      const show = onScreen && (hovered === id || bar.busy.size > 0 || bar.menu.classList.contains('show') ||
        bar.tip.classList.contains('show'));
      bar.el.classList.toggle('show', show);
      if (!show) continue;
      const info = SF.describe(v);
      for (const b of Object.values(bar.btn)) {
        b.disabled = !info.usable && !bar.busy.size;
        if (!info.usable) b.title = info.drm ? 'DRM-protected video: cannot be processed' : 'No post link found (sponsored posts have none). Open the post itself and try again.';
      }
      bar.el.style.top = `${Math.max(r.top, 0) + 10}px`;
      bar.el.style.left = `${Math.min(r.right, innerWidth) - bar.el.offsetWidth - 10}px`;
    }
    for (const [id, bar] of bars) if (!SF.tracked.has(id)) { bar.el.remove(); bars.delete(id); }
  }

  let raf = 0;
  const queue = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; layout(); }); };

  document.addEventListener('mousemove', (e) => {
    let hit = null;
    for (const [id, v] of SF.tracked) {
      const r = v.getBoundingClientRect();
      if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) { hit = id; break; }
    }
    if (hit !== hovered) { hovered = hit; queue(); }
  }, { passive: true });
  addEventListener('scroll', queue, { passive: true, capture: true });
  addEventListener('resize', queue, { passive: true });
  SF.listeners.push(queue);
})();
