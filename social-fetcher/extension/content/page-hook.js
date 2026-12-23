// Runs in the page's own JavaScript world on LinkedIn (manifest "world": "MAIN").
// LinkedIn loads posts added by scrolling through fetch/XHR; this copies the progressive
// MP4 links (dms.licdn.com/.../mp4-...) out of those responses for the content script.
// It only reads responses; it never changes them.
(() => {
  if (window.__sfHook) return;
  window.__sfHook = true;
  const BS = String.fromCharCode(92);
  const RE = /https:[^"'\s<>]*?dms\.licdn\.com[^"'\s<>]*?playlist[^"'\s<>]*?vid[^"'\s<>]*?mp4-\d+p[^"'\s<>]*/g;

  function scan(text) {
    if (typeof text !== 'string' || !text.includes('mp4-')) return;
    const clean = text.split(BS + '/').join('/').split(BS + 'u002F').join('/').split(BS + 'u0026').join('&').split('&amp;').join('&');
    const urls = [...new Set(clean.match(RE) || [])].map((u) => u.replace(/[\\,]+$/, ''));
    if (urls.length) window.postMessage({ source: 'sf-hook', urls }, location.origin);
  }

  const textual = (type) => !type || /json|text|javascript|x-component/.test(type);

  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    const res = await origFetch.apply(this, args);
    try {
      if (textual(res.headers.get('content-type'))) res.clone().text().then(scan, () => {});
    } catch {}
    return res;
  };

  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener('load', () => {
      try {
        if (this.responseType === '' || this.responseType === 'text') scan(this.responseText);
      } catch {}
    });
    return origSend.apply(this, args);
  };
})();
