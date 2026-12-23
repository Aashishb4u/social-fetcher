// Platform rules: how to name the site, find a video's post permalink, and (where the
// backend cannot fetch the post anonymously) resolve the stream URLs inside the page,
// using the session the user is already signed in with.
(() => {
  if (window.__SF) return;  // already injected into this page (manifest + programmatic injection)
  const abs = (href) => { try { return new URL(href, location.href).href.split('#')[0]; } catch { return null; } };
  const pageMatches = (re) => (re.test(location.pathname) ? location.href.split('#')[0] : null);

  // The video nearest the viewport centre: on full-screen feeds (Instagram /reels/, YouTube
  // Shorts) only that one belongs to the URL in the address bar; the others are preloaded.
  function isMainVideo(v) {
    const dist = (el) => {
      const r = el.getBoundingClientRect();
      return Math.abs(r.top + r.height / 2 - innerHeight / 2) + Math.abs(r.left + r.width / 2 - innerWidth / 2);
    };
    const visible = [...document.querySelectorAll('video')].filter((x) => x.getBoundingClientRect().width > 0);
    return visible.length > 0 && visible.reduce((a, b) => (dist(b) < dist(a) ? b : a)) === v;
  }

  // Walk up from the video looking for a matching link, but stop once the ancestor
  // holds more than one video: beyond that we are in the feed, not the post.
  function nearestLink(video, selector, test = () => true, maxDepth = 15) {
    let el = video.parentElement;
    for (let i = 0; el && i < maxDepth; i++, el = el.parentElement) {
      if (el.querySelectorAll('video').length > 1) return null;
      for (const a of el.querySelectorAll(selector)) {
        const url = abs(a.getAttribute('href'));
        if (url && test(url, a)) return url;
      }
    }
    return null;
  }

  // ---------- Instagram: same media API the website itself calls ----------
  const IG_APP_ID = '936619743392459';
  // A post shortcode is 10-12 chars. The length rule keeps /reels/audio/<id>/ (the sound's page) out.
  const IG_POST = /\/(?:reels?|p)\/([\w-]{10,12})(?:\/|$)/;
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const shortcodeToId = (code) => [...code.slice(0, 11)].reduce((n, c) => n * 64n + BigInt(B64.indexOf(c)), 0n).toString();

  function igVariants(item) {
    const out = [];
    if (item.video_dash_manifest) {
      const mpd = new DOMParser().parseFromString(item.video_dash_manifest, 'text/xml');
      const audio = mpd.querySelector('AdaptationSet[contentType="audio"] BaseURL')?.textContent;
      const best = new Map();  // label height -> {bw, url}
      for (const rep of mpd.querySelectorAll('AdaptationSet[contentType="video"] Representation')) {
        const url = rep.querySelector('BaseURL')?.textContent;
        const w = +rep.getAttribute('width'), h = +rep.getAttribute('height'), bw = +rep.getAttribute('bandwidth');
        const label = Math.min(w || h, h || w);  // 720x1280 portrait is "720p"
        if (url && (!best.has(label) || best.get(label).bw < bw)) best.set(label, { bw, url });
      }
      for (const [height, { url }] of best) out.push({ height, url, audio_url: audio || null });
    }
    if (!out.length && item.video_versions?.length) {  // progressive MP4, audio included
      const v = item.video_versions[0];
      out.push({ height: Math.min(v.width, v.height), url: v.url, audio_url: null });
    }
    return out.sort((a, b) => b.height - a.height);
  }

  async function igItem(code) {
    const res = await fetch(`/api/v1/media/${shortcodeToId(code)}/info/`, {
      credentials: 'include', headers: { 'x-ig-app-id': IG_APP_ID },
    });
    if (!res.ok) throw new Error(`Instagram refused the request (HTTP ${res.status}). Make sure you are signed in.`);
    return (await res.json()).items?.[0];
  }
  const igTitle = (item) => (item.caption?.text || '').split('\n')[0].slice(0, 80) || null;

  // Thumbnails are offered only on a profile's Reels grid (/username/reels/).
  const isReelsGrid = () => /^\/[\w.]+\/reels\/?$/.test(location.pathname);
  const reelCode = (a) => (isReelsGrid()
    && new URL(a.href, location.href).pathname.match(IG_POST)?.[1]) || null;
  // Reels seen on this grid. Instagram removes off-screen tiles, so keep them until the page changes.
  const seenReels = new Map();
  let seenPath = '';
  function reels() {
    if (seenPath !== location.pathname) { seenReels.clear(); seenPath = location.pathname; }
    for (const a of document.querySelectorAll('a[href*="/reel/"]')) {
      const code = reelCode(a);
      if (!code) continue;
      const bg = a.querySelector('[style*="background-image"]')?.style.backgroundImage.match(/url\("?([^")]+)/)?.[1];
      seenReels.set(code, { code, preview: bg || seenReels.get(code)?.preview || null });
    }
    return [...seenReels.values()];
  }
  async function reelCover(code) {
    const item = await igItem(code);
    // Several sizes are listed; take the largest (the cover in full resolution).
    const area = (c) => (c.width || 0) * (c.height || 0);
    const url = (item?.image_versions2?.candidates || []).reduce((a, c) => (!a || area(c) > area(a) ? c : a), null)?.url;
    if (!url) throw new Error('Instagram gave no thumbnail for this reel.');
    return { url, title: igTitle(item) };
  }

  async function igResolve(video) {
    const link = rules[0].permalink(video);
    const code = link && new URL(link).pathname.match(IG_POST)?.[1];
    if (!code) throw new Error('Could not find this post’s link. Open the post or reel itself and try again.');
    return igResolveCode(code);
  }

  // Also used by the Reels grid download button, which has a shortcode but no <video>.
  async function igResolveCode(code) {
    let item = await igItem(code);
    // shortcut: carousel posts use their first video slide; pick by visible slide if users need others.
    if (item?.carousel_media) item = item.carousel_media.find((m) => m.video_versions || m.video_dash_manifest) || item;
    const variants = item ? igVariants(item) : [];
    if (!variants.length) throw new Error('This Instagram post has no video.');
    return {
      variants,
      key: `https://www.instagram.com/reel/${code}/`,
      title: igTitle(item),
      duration: item.video_duration || null,
      thumbnail: item.image_versions2?.candidates?.[0]?.url || null,
    };
  }

  // ---------- LinkedIn: MP4 URLs from page data or from feed responses ----------
  const liUrls = new Set();  // filled by page-hook.js (network responses)
  window.addEventListener('message', (e) => {
    if (e.source === window && e.data?.source === 'sf-hook' && Array.isArray(e.data.urls)) e.data.urls.forEach((u) => liUrls.add(u));
  });
  const BS = String.fromCharCode(92);
  const unescape = (t) => t.split(BS + '/').join('/').split(BS + 'u002F').join('/').split(BS + 'u0026').join('&').split('&amp;').join('&');

  // The player loads a DASH manifest per video (/playlist/vid/dash/<asset>/...). Record those
  // URLs as they are requested; an observer still sees entries after the timing buffer fills up.
  const liManifests = new Map();  // asset -> manifest URL
  if (/(^|\.)linkedin\.com$/.test(location.hostname) && window.PerformanceObserver) {
    const note = (entries) => {
      for (const e of entries) {
        const m = e.name.match(/^https:\/\/dms\.licdn\.com\/playlist\/vid\/dash\/([\w-]+)\//);
        if (m) liManifests.set(m[1], e.name);
      }
    };
    try { new PerformanceObserver((list) => note(list.getEntries())).observe({ type: 'resource', buffered: true }); } catch {}
  }

  function liAsset(video) {
    const player = video.closest('[role="region"]') || video.parentElement;
    const bg = player?.querySelector('[data-testid="poster-background"]')?.style.backgroundImage || '';
    return (bg.match(/\/image\/v2\/([\w-]+)\//) || video.poster?.match(/\/image\/v2\/([\w-]+)\//) || [])[1] || null;
  }

  function liResolve(video) {
    const asset = liAsset(video);
    if (!asset) throw new Error('Could not identify this LinkedIn video. Play it once, then try again.');
    const re = new RegExp(`https://dms\\.licdn\\.com/playlist/vid/v2/${asset}/mp4-(\\d+)p[^"'\\s${BS}${BS}<]*`, 'g');
    const pool = [...liUrls, unescape([...document.scripts].map((s) => s.textContent).join('\n'))].join('\n');
    const byHeight = new Map();
    for (const m of pool.matchAll(re)) byHeight.set(+m[1], m[0]);
    if (!byHeight.size) {
      // No MP4 links for posts loaded while scrolling: use the player's DASH manifest (yt-dlp reads it).
      const manifest = liManifests.get(asset);
      if (manifest) return { mediaUrl: manifest, key: `https://www.linkedin.com/video/${asset}` };
      throw new Error('This LinkedIn video has not loaded yet. Play it for a second, then try again.');
    }
    return {
      variants: [...byHeight].sort((a, b) => b[0] - a[0]).map(([height, url]) => ({ height, url, audio_url: null })),
      key: `https://www.linkedin.com/video/${asset}`,
    };
  }

  const rules = [
    {
      name: 'Instagram',
      host: /(^|\.)instagram\.com$/,
      // Feed posts are <article>s whose header link sits far above the video, so look in the whole
      // article first. Post links are /p/CODE/, /reel/CODE/ or /reels/CODE/ (optionally after /username).
      permalink: (v) => {
        const isPost = (u) => IG_POST.test(new URL(u).pathname);
        const art = v.closest('article');
        const own = art && [...art.querySelectorAll('a[href]')].map((a) => abs(a.getAttribute('href'))).find((u) => u && isPost(u));
        return own ||
          nearestLink(v, 'a[href*="/reel/"], a[href*="/reels/"], a[href*="/p/"]', isPost) ||
          (isMainVideo(v) && IG_POST.test(location.pathname) ? location.href.split('#')[0] : null);
      },
      resolve: igResolve,
      reelCode,
      reelCover,
      reelResolve: igResolveCode,
      isReelsGrid,
      reels,
    },
    {
      name: 'X',
      host: /(^|\.)(x|twitter)\.com$/,
      permalink: (v) => {
        const art = v.closest('article');
        // The timestamp link is the tweet's own permalink (quoted tweets have their own <time>).
        const t = art && [...art.querySelectorAll('a[href*="/status/"] time')].map((x) => x.closest('a')).pop();
        return (t && abs(t.getAttribute('href'))) ||
          nearestLink(v, 'a[href*="/status/"]', (u) => /\/status\/\d+\/?$/.test(u)) ||
          pageMatches(/\/status\/\d+/);
      },
    },
    {
      name: 'Facebook',
      host: /(^|\.)facebook\.com$/,
      permalink: (v) =>
        nearestLink(v, 'a[href*="/videos/"], a[href*="/reel/"], a[href*="/watch/?v="], a[href*="/watch?v="]') ||
        pageMatches(/\/(reel|videos|watch)/) ||
        nearestLink(v, 'a[href*="/posts/"], a[href*="story_fbid"]'),
    },
    {
      name: 'LinkedIn',
      host: /(^|\.)linkedin\.com$/,
      // Only real post links: company pages also contain "/posts/" links.
      permalink: (v) => nearestLink(v, 'a[href*="/feed/update/urn:li:"], a[href*="/posts/"]',
        (u) => /\/feed\/update\/urn:li:|\/posts\/[^/]+-(activity|ugcPost)-\d+/.test(u)) ||
        pageMatches(/^\/(feed\/update\/urn:li:|posts\/)/),
      resolve: (v) => liResolve(v),
      hasSource: (v) => !!liAsset(v),
    },
    {
      name: 'Pinterest',
      host: /(^|\.)pinterest\.[a-z.]+$|^pin\.it$/,
      permalink: (v) => nearestLink(v, 'a[href*="/pin/"]', (u) => /\/pin\/[\w-]+/.test(u)) || pageMatches(/^\/pin\/[\w-]+/),
    },
    {
      name: 'YouTube',
      host: /(^|\.)youtube\.com$/,
      permalink: (v) => {
        if (v.closest('#movie_player') && pageMatches(/^\/watch/)) {
          return `https://www.youtube.com/watch?v=${new URLSearchParams(location.search).get('v')}`;
        }
        const shorts = location.pathname.match(/^\/shorts\/([\w-]+)/);
        if (shorts && isMainVideo(v)) return `https://www.youtube.com/shorts/${shorts[1]}`;
        // Hover previews play in one shared player that links to the previewed video.
        const preview = v.closest('ytd-video-preview')?.querySelector('a[href*="/watch?v="], a[href*="/shorts/"]');
        if (preview) return abs(preview.getAttribute('href')).replace(/&.*$/, '');
        // Inline previews on home/search: the thumbnail link of the same card.
        const card = v.closest('ytd-rich-item-renderer, ytd-video-renderer, ytd-compact-video-renderer, yt-lockup-view-model');
        const a = card?.querySelector('a[href*="/watch?v="], a[href*="/shorts/"]');
        return a ? abs(a.getAttribute('href')).replace(/&.*$/, '') : null;
      },
    },
  ];

  const rule = rules.find((r) => r.host.test(location.hostname)) || { name: 'Web', permalink: () => null };
  window.__SF = { platform: rule.name, permalink: rule.permalink, resolve: rule.resolve || null, hasSource: rule.hasSource || null,
    reelCode: rule.reelCode || null, reelCover: rule.reelCover || null, reelResolve: rule.reelResolve || null, isReelsGrid: rule.isReelsGrid || null,
    reels: rule.reels || (() => []) };
})();
