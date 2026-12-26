/* Leaf Video 3.4 — direct, downloadable video files only.
   No player interception, login bypass, DRM decryption or stream reconstruction. */
(function () {
  'use strict';
  const VERSION = '3.4';
  const SCRIPT = 'https://alex00pirotskyi.github.io/leaf-ranobelib/leaf-video.js';
  const MAX_VIDEO = 256 * 1024 * 1024;
  const MAX_HTML = 3 * 1024 * 1024;
  const types = {
    mp4: 'video/mp4', m4v: 'video/x-m4v', webm: 'video/webm',
    mov: 'video/quicktime', ogv: 'video/ogg', mkv: 'video/x-matroska',
    avi: 'video/x-msvideo'
  };
  const allowed = new Set(Object.values(types));
  const mime = value => String(value || '').split(';')[0].trim().toLowerCase();
  function urlFor(value, base) {
    if (typeof value !== 'string' || !value.trim()) return null;
    try {
      const u = new URL(value.trim(), base);
      const local = u.protocol === 'http:' &&
        /^(?:localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname);
      if ((u.protocol !== 'https:' && !local) || u.username || u.password) return null;
      u.hash = '';
      return u;
    } catch (_) { return null; }
  }
  function extFor(u) {
    const e = u.pathname.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
    return e && Object.prototype.hasOwnProperty.call(types, e) ? e : '';
  }
  function isStream(u) {
    return /\.(?:m3u8|mpd|m3u|m4s|ts)(?:\/|$)/i.test(u.pathname) ||
      /^(?:hls|dash|m3u8|mpd)$/i.test(u.searchParams.get('format') || '') ||
      /^(?:hls|dash|m3u8|mpd)$/i.test(u.searchParams.get('type') || '');
  }
  function candidateFor(raw, base, hint = '') {
    const u = urlFor(raw, base);
    if (!u || isStream(u)) return null;
    const ext = extFor(u);
    const t = mime(hint);
    if (t && !allowed.has(t) && t !== 'application/octet-stream') return null;
    if (!ext && !allowed.has(t)) return null;
    let name = u.pathname.split('/').pop() || 'video';
    try { name = decodeURIComponent(name); } catch (_) {}
    name = name.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_').slice(0, 140) || 'video';
    if (!ext || !name.toLowerCase().endsWith('.' + ext)) {
      const suffix = ext || Object.keys(types).find(k => types[k] === t) || 'mp4';
      name += '.' + suffix;
    }
    return {url: u.href, name, type: allowed.has(t) ? t : types[ext]};
  }
  function scan(doc, base) {
    const result = new Map();
    const add = (raw, type) => {
      const c = candidateFor(raw, base, type);
      if (c && !result.has(c.url) && result.size < 100) result.set(c.url, c);
    };
    const attr = (el, name) => el.getAttribute(name) || '';
    for (const v of doc.querySelectorAll('video')) {
      // Only ordinary clear file sources exposed by the page. Do not use
      // MediaSource blobs or inspect a protected player's internal state.
      if (v.mediaKeys || v.srcObject || /^blob:/i.test(v.currentSrc || '') ||
          v.hasAttribute('data-drm') || v.hasAttribute('data-encrypted')) continue;
      const sources = [...v.querySelectorAll('source[src]')];
      const current = v.currentSrc || '';
      const match = sources.find(s => urlFor(attr(s, 'src'), base)?.href === urlFor(current, base)?.href);
      add(current, match ? attr(match, 'type') : attr(v, 'type'));
      add(attr(v, 'src'), attr(v, 'type'));
      for (const s of sources) add(attr(s, 'src'), attr(s, 'type'));
    }
    // Explicit video file links are also supported; no iframes, script parsing
    // or guessing private media endpoints.
    for (const a of doc.querySelectorAll('a[href]')) add(attr(a, 'href'), attr(a, 'type'));
    return [...result.values()];
  }
  async function readBytes(response, limit, onProgress = () => {}) {
    const header = response.headers.get('content-length');
    const total = header !== null ? Number(header) : 0;
    if (total > limit) {
      await response.body?.cancel().catch(() => {});
      throw Error('File exceeds the browser download size limit.');
    }
    if (!response.body?.getReader) {
      if (!(total > 0 && total <= limit)) throw Error('Cannot safely buffer this response.');
      const buf = await response.arrayBuffer();
      if (buf.byteLength > limit) throw Error('File exceeds the browser download size limit.');
      return [new Uint8Array(buf)];
    }
    const reader = response.body.getReader();
    const parts = [];
    let received = 0;
    try {
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > limit) throw Error('File exceeds the browser download size limit.');
        parts.push(value);
        onProgress(received, total);
      }
      return parts;
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
  }
  function videoResponse(response, candidate) {
    const final = urlFor(response.url || candidate.url);
    const t = mime(response.headers.get('content-type'));
    if (!response.ok || response.status === 206 || !final || isStream(final)) return false;
    return allowed.has(t) ||
      (t === 'application/octet-stream' && !!extFor(final));
  }
  async function findPage(raw, fetcher = fetch) {
    const url = urlFor(raw);
    if (!url) throw Error('Enter a valid HTTPS video or web page URL.');
    if (isStream(url)) throw Error('Streaming playlists are not downloadable files.');
    const direct = candidateFor(url.href);
    if (direct) return [direct];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetcher(url.href, {
        credentials: 'same-origin', redirect: 'follow',
        signal: controller.signal
      });
      const final = urlFor(response.url || url.href);
      if (!response.ok || !final) {
        await response.body?.cancel().catch(() => {});
        throw Error('Source returned HTTP ' + response.status + '.');
      }
      const type = mime(response.headers.get('content-type'));
      if (allowed.has(type) && !isStream(final)) {
        await response.body?.cancel().catch(() => {});
        return [candidateFor(final.href, undefined, type)].filter(Boolean);
      }
      if (type !== 'text/html' && type !== 'application/xhtml+xml') {
        await response.body?.cancel().catch(() => {});
        throw Error('This address is not an HTML page or a supported video file.');
      }
      // Template content is inert: scripts are not executed and embedded
      // resources are not inserted into the live page.
      const bytes = await readBytes(response, MAX_HTML);
      const html = await new Blob(bytes).text();
      const template = document.createElement('template');
      template.innerHTML = html;
      const declaredBase = template.content.querySelector('base[href]');
      const base = urlFor(declaredBase?.getAttribute('href'), final.href) || final;
      return scan(template.content, base.href);
    } finally { clearTimeout(timer); }
  }
  async function getVideo(candidate, progress = () => {}, fetcher = fetch) {
    const validated = candidateFor(candidate.url, undefined, candidate.type);
    if (!validated) throw Error('This is not a supported direct video file.');
    const controller = new AbortController();
    let timer;
    // Reset an inactivity deadline on every chunk rather than limiting the
    // entire duration of a large, continuously progressing download.
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), 30000);
    };
    reset();
    try {
      const response = await fetcher(validated.url, {
        credentials: 'same-origin', redirect: 'follow', signal: controller.signal
      });
      if (!videoResponse(response, validated)) {
        await response.body?.cancel().catch(() => {});
        throw Error('Source did not return a supported downloadable video (HTTP ' + response.status + ').');
      }
      const parts = await readBytes(response, MAX_VIDEO, (received, total) => {
        reset();
        progress(received, total);
      });
      const length = parts.reduce((n, p) => n + p.byteLength, 0);
      if (!length) throw Error('Source returned an empty file.');
      const type = mime(response.headers.get('content-type'));
      return new Blob(parts, {type: allowed.has(type) ? type : validated.type});
    } finally { clearTimeout(timer); }
  }
  function element(tag, value, className) {
    const e = document.createElement(tag);
    if (value) e.textContent = value;
    if (className) e.className = className;
    return e;
  }
  function link(label, href, cls) {
    const a = element('a', label, cls);
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    return a;
  }
  function saveLink(href, name, label = 'Save file') {
    const a = link(label, href, 'leaf-button');
    a.download = name;
    return a;
  }
  function render(list, status, candidates) {
    for (const a of list.querySelectorAll('[data-leaf-object-url]')) URL.revokeObjectURL(a.href);
    list.replaceChildren();
    status.textContent = candidates.length
      ? candidates.length + ' direct video file(s) found. Choose one to save.'
      : 'No direct video files found. Play the video and try Scan again on the source page. Protected streams and embedded players are not supported.';
    for (const c of candidates) {
      const row = element('div', '', 'leaf-row');
      const name = element('strong', c.name);
      const site = element('small', new URL(c.url).hostname + ' · ' + c.type);
      const actions = element('div', '', 'leaf-actions');
      const notice = element('small', '', 'leaf-notice');
      const open = link('Open file', c.url, 'leaf-secondary');
      // Same-origin named files can be saved natively without buffering,
      // which is useful for very large videos.
      if (new URL(c.url).origin === location.origin && extFor(new URL(c.url))) {
        actions.append(saveLink(c.url, c.name, 'Download'), open);
      } else {
        const download = element('button', 'Download', 'leaf-button');
        download.type = 'button';
        download.addEventListener('click', async () => {
          download.disabled = true;
          notice.textContent = 'Downloading…';
          try {
            const blob = await getVideo(c, (received, total) => {
              notice.textContent = 'Received ' + (received / 1048576).toFixed(1) + ' MB' +
                (total > 0 ? ' / ' + (total / 1048576).toFixed(1) + ' MB' : '');
            });
            if (!row.isConnected) return;
            const href = URL.createObjectURL(blob);
            const save = saveLink(href, c.name);
            save.setAttribute('data-leaf-object-url', '');
            download.replaceWith(save);
            // A deliberate save tap is needed by some mobile browsers.
            notice.textContent = 'File ready. Tap Save file if the download does not start.';
            if (!/iPhone|iPad|iPod|Android/i.test(navigator.userAgent) &&
                !(navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent))) save.click();
          } catch (error) {
            notice.textContent = 'Could not save directly: ' +
              (error.message || error) + ' Use Open file if the source permits saving.';
          } finally { download.disabled = false; }
        });
        actions.append(download, open);
      }
      row.append(name, site, actions, notice);
      list.append(row);
    }
  }
  function bookmarklet() {
    return 'javascript:(function(){if(window.__leafVideoV34){window.__leafVideoV34.show();return;}var s=document.createElement("script");s.src="' +
      SCRIPT + '?rev=3.4&t="+Date.now();(document.head||document.documentElement).appendChild(s);})()';
  }
  const styles = '.leaf-row{padding:13px 0;border-top:1px solid #dce5da;overflow-wrap:anywhere}.leaf-row strong,.leaf-row small{display:block}.leaf-row small{color:#526458;margin:3px 0}.leaf-actions{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0}.leaf-button,.leaf-secondary{display:inline-flex;align-items:center;justify-content:center;border-radius:9px;padding:9px 13px;font:inherit;font-size:13px;text-decoration:none;cursor:pointer}.leaf-button{background:#28382f;color:white;border:1px solid #28382f}.leaf-secondary{background:#f4f8f2;color:#3c5f4a;border:1px solid #afc0ae}.leaf-button:disabled{opacity:.5;cursor:wait}';
  function show() {
    const prior = document.getElementById('leaf-video-overlay');
    if (prior) {
      prior.shadowRoot.querySelector('[data-leaf-rescan]').click();
      return;
    }
    const host = element('div');
    host.id = 'leaf-video-overlay';
    host.style.cssText = 'position:fixed!important;top:16px!important;right:16px!important;z-index:2147483647!important;width:370px!important;max-width:calc(100vw - 32px)!important;';
    const shadow = host.attachShadow({mode: 'open'});
    const style = element('style', styles +
      '.leaf-panel{box-sizing:border-box;background:#faf9f4;color:#28382f;border:1px solid #bdc6b8;border-radius:14px;padding:16px;max-height:85vh;overflow:auto;font:14px/1.5 Arial,sans-serif;box-shadow:0 10px 40px #0005}.leaf-head{display:flex;align-items:center;justify-content:space-between;gap:8px}.leaf-status{margin:12px 0;color:#526458}');
    const panel = element('div', '', 'leaf-panel');
    const head = element('div', '', 'leaf-head');
    const title = element('strong', 'Leaf Video v' + VERSION);
    const close = element('button', 'Close', 'leaf-secondary');
    const rescan = element('button', 'Scan again', 'leaf-secondary');
    const status = element('div', '', 'leaf-status');
    status.setAttribute('role', 'status');
    const list = element('div');
    rescan.setAttribute('data-leaf-rescan', '');
    rescan.type = close.type = 'button';
    const refresh = () => render(list, status, scan(document, document.baseURI));
    rescan.addEventListener('click', refresh);
    close.addEventListener('click', () => {
      for (const a of list.querySelectorAll('[data-leaf-object-url]')) URL.revokeObjectURL(a.href);
      host.remove();
    });
    head.append(title, close);
    panel.append(head, status, rescan, list,
      element('small', 'Save only videos you have permission to download.'));
    shadow.append(style, panel);
    (document.body || document.documentElement).append(host);
    refresh();
  }
  function mount(root, scriptUrl) {
    const input = root.querySelector('#video-url');
    const form = root.querySelector('#video-form');
    const find = root.querySelector('#video-find');
    const open = root.querySelector('#video-open');
    const status = root.querySelector('#video-status');
    const list = root.querySelector('#video-results');
    const code = root.querySelector('#video-code');
    const bookmark = root.querySelector('#video-bookmark');
    bookmark.href = bookmarklet();
    bookmark.addEventListener('click', e => e.preventDefault());
    const syncOpen = () => {
      const u = urlFor(input.value);
      if (u) open.href = u.href; else open.removeAttribute('href');
    };
    input.addEventListener('input', syncOpen);
    syncOpen();
    form.addEventListener('submit', async event => {
      event.preventDefault();
      find.disabled = true;
      syncOpen();
      for (const a of list.querySelectorAll('[data-leaf-object-url]')) URL.revokeObjectURL(a.href);
      list.replaceChildren();
      status.textContent = 'Looking for direct video files…';
      try {
        const candidates = await findPage(input.value);
        render(list, status, candidates);
      } catch (error) {
        status.textContent = 'Could not inspect this page: ' +
          (error.message || error) +
          ' If the browser blocks cross-site access, open the page and use the Leaf Video bookmark there.';
      } finally { find.disabled = false; }
    });
    const copy = async value => {
      try {
        await navigator.clipboard.writeText(value);
        status.textContent = 'Bookmarklet copied. Paste it into a bookmark’s URL field.';
      } catch (_) {
        code.hidden = false;
        code.value = value;
        code.focus();
        code.select();
        status.textContent = 'Copy the selected bookmarklet code into a bookmark’s URL field.';
      }
    };
    root.querySelector('#video-copy').addEventListener('click', () => copy(bookmarklet()));
    root.querySelector('#video-copy-full').addEventListener('click', async () => {
      try {
        const response = await fetch(scriptUrl, {cache: 'no-cache'});
        if (!response.ok) throw Error('Cannot load the self-contained helper.');
        const source = await response.text();
        if (source.length > 100000 || !source.includes('Leaf Video 3.4')) throw Error('Unexpected helper source.');
        await copy('javascript:' + encodeURIComponent(source));
      } catch (error) { status.textContent = error.message || String(error); }
    });
  }
  const api = {VERSION, urlFor, candidateFor, scan, readBytes, videoResponse, findPage, getVideo, bookmarklet, show};
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined' && window.document) {
    if (window.__leafVideoV34) { window.__leafVideoV34.show(); return; }
    window.__leafVideoV34 = api;
    const root = document.getElementById('leaf-video-app');
    if (root) mount(root, document.currentScript?.src || SCRIPT);
    else show();
  }
})();
