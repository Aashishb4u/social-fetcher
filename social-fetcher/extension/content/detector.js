// Finds <video> elements, including ones added later by infinite scroll, SPA navigation or
// lazy players, and reports them to the service worker.
(() => {
  const SF = window.__SF;
  if (!SF || SF.tracked) return;
  const MIN_SIZE = 120;              // ignore avatars and tiny previews
  const tracked = new Map();         // id -> HTMLVideoElement
  const thumbs = new Map();          // id -> data: URL frame capture
  SF.tracked = tracked;
  SF.listeners = [];                 // toolbar.js subscribes here

  const idOf = (v) => v.dataset.sfId || (v.dataset.sfId = Math.random().toString(36).slice(2, 10));
  const httpUrl = (u) => (u && /^https?:/.test(u) ? u : null);

  // live=true grabs the frame on screen right now (hover preview); otherwise a poster is preferred.
  function captureFrame(v, width = 192, live = false) {
    if (v.poster && !live) return v.poster;
    if (v.readyState < 2 || !v.videoWidth) return v.poster || null;
    try {
      const c = document.createElement('canvas');
      c.width = width;
      c.height = Math.round((width * v.videoHeight) / v.videoWidth);
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', 0.7);
    } catch {
      return null;  // cross-origin video taints the canvas; the backend thumbnail is used instead
    }
  }

  SF.describe = (v) => {
    const id = idOf(v);
    if (!thumbs.get(id)) thumbs.set(id, captureFrame(v));
    const src = httpUrl(v.currentSrc) || httpUrl(v.src) || httpUrl(v.querySelector('source')?.src);
    const pageUrl = SF.permalink(v);
    return {
      id,
      platform: SF.platform,
      pageUrl,
      mediaUrl: src,
      thumbnail: thumbs.get(id),
      duration: Number.isFinite(v.duration) ? Math.round(v.duration) : null,
      drm: !!v.mediaKeys,
      title: document.title,
      // Instagram/LinkedIn: stream URLs are resolved in the page at click time (see platforms.js).
      resolvable: !!SF.resolve,
      usable: !v.mediaKeys && !!(pageUrl || src || SF.hasSource?.(v)),
    };
  };

  const visible = (v) => {
    const r = v.getBoundingClientRect();
    return r.width >= MIN_SIZE && r.height >= MIN_SIZE * 0.6;
  };

  let lastReport = '';
  function scan() {
    for (const [id, v] of tracked) if (!v.isConnected) { tracked.delete(id); thumbs.delete(id); }
    for (const v of document.querySelectorAll('video')) {
      if (!tracked.has(idOf(v)) && visible(v)) tracked.set(idOf(v), v);
    }
    const videos = [...tracked.values()].map(SF.describe);
    const reels = SF.reels();
    const key = JSON.stringify([videos, reels]);
    if (key !== lastReport) {
      lastReport = key;
      chrome.runtime.sendMessage({ type: 'videos', url: location.href, videos, reels }).catch(() => {});
    }
    SF.listeners.forEach((fn) => fn());
  }

  let timer = null;
  // Throttle, not debounce: busy feeds mutate non-stop and a debounce would never fire.
  const schedule = (delay = 400) => {
    if (!timer) timer = setTimeout(() => { timer = null; scan(); }, delay);
  };
  SF.rescan = schedule;

  new MutationObserver((muts) => {
    if (muts.some((m) => m.addedNodes.length || m.removedNodes.length)) schedule();
  }).observe(document.documentElement, { childList: true, subtree: true });

  // Lazy players only get a source / size after interaction.
  for (const ev of ['loadedmetadata', 'play', 'loadeddata']) {
    document.addEventListener(ev, (e) => e.target instanceof HTMLVideoElement && schedule(100), true);
  }

  // SPA navigation: history.pushState is not observable from the isolated world, so poll the URL.
  let lastUrl = location.href;
  setInterval(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      lastReport = '';
      schedule(600);
    }
  }, 1000);

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg.type === 'resolve') {
      const v = tracked.get(msg.videoId);
      if (!v || !SF.resolve) { reply({ ok: false, error: 'Video is no longer on the page. Scroll back to it.' }); return; }
      Promise.resolve().then(() => SF.resolve(v)).then(
        (r) => reply({ ok: true, ...r }),
        (e) => reply({ ok: false, error: e.message }),
      );
      return true;  // async reply
    }
    if (msg.type === 'frame') {
      const v = tracked.get(msg.videoId);
      reply({ ok: !!v, frame: v ? captureFrame(v, 360, true) : null });
    }
    if (msg.type === 'rescan') { lastReport = ''; scan(); reply({ ok: true }); }
    if (msg.type === 'highlight') {
      const v = tracked.get(msg.videoId);
      if (v) {
        v.scrollIntoView({ behavior: 'smooth', block: 'center' });
        v.animate([{ outline: '3px solid #6366f1' }, { outline: '3px solid transparent' }], { duration: 1600 });
      }
    }
  });

  schedule(800);
})();
