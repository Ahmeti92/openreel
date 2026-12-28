'use strict';
const $ = s => document.querySelector(s), view = $('#view'), sheet = $('#sheet'), audio = $('#audio');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const load = (k, d) => { try { return JSON.parse(localStorage.getItem('or.' + k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem('or.' + k, JSON.stringify(v)); return true; } catch { return false; } };
const httpsOnly = u => { try { return new URL(u).protocol === 'https:'; } catch { return false; } };
const one = v => Array.isArray(v) ? v[0] : v;

async function getJSON(url, opt = {}) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), 20000);
  try {
    const r = await fetch(url, { ...opt, signal: c.signal, credentials: 'omit' });
    if (!r.ok) throw new Error('The service answered with error ' + r.status + '.');
    return await r.json();
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('The service took too long to answer.');
    if (e instanceof TypeError) throw new Error('Could not reach the service. Check your connection, or it may block web apps.');
    throw e;
  } finally { clearTimeout(t); }
}

/* ---------- Internet Archive ---------- */
// Uploads vary in rights, so film lists keep only pre-1931 titles or items marked public domain, and only playable formats.
const PLAY = ' AND format:(h.264 OR MPEG4 OR "512Kb MPEG4")', PD = ' AND licenseurl:*publicdomain*' + PLAY;
const FILMS = [['Silent films','collection:silent_films AND year:[1890 TO 1930]' + PLAY],['Sci-fi and horror','collection:SciFi_Horror' + PD],['Comedy','collection:Comedy_Films' + PD],['Cartoons','collection:classic_cartoons' + PD],['Archive footage','collection:prelinger' + PLAY]];
const BOOKS = [['Popular','collection:librivoxaudio'],['Fiction','collection:librivoxaudio AND subject:fiction'],['Mystery','collection:librivoxaudio AND subject:mystery'],['Poetry','collection:librivoxaudio AND subject:poetry'],['Arabic','collection:librivoxaudio AND language:ara']];
function searchURL(base, text, page) {
  const words = text.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim();
  const u = new URL('https://archive.org/advancedsearch.php');
  u.searchParams.set('q', base + (words ? ` AND title:(${words})` : ''));
  for (const f of ['identifier','title','creator','year']) u.searchParams.append('fl[]', f);
  u.searchParams.append('sort[]', 'downloads desc');
  u.searchParams.set('rows', '24'); u.searchParams.set('page', page); u.searchParams.set('output', 'json');
  return u.href;
}
const thumb = id => 'https://archive.org/services/img/' + encodeURIComponent(id);
const fileURL = (id, n) => `https://archive.org/download/${encodeURIComponent(id)}/${n.split('/').map(encodeURIComponent).join('/')}`;
function pickFiles(files, ext) {
  const all = files.filter(f => f.name.toLowerCase().endsWith(ext) && f.private !== 'true');
  const best = new Map(); // one entry per work: the smaller derivative streams better on mobile data
  for (const f of all) {
    const key = (f.original && f.source === 'derivative' ? f.original : f.name).replace(/(_512kb|_64kb|_128kb)?\.[^.]+$/i, '').replace(/\.ia$/i, '');
    const old = best.get(key);
    if (!old || (+f.size || Infinity) < (+old.size || Infinity)) best.set(key, f);
  }
  return [...best.values()].sort((a, b) => (parseInt(a.track) || 0) - (parseInt(b.track) || 0) || a.name.localeCompare(b.name, undefined, { numeric: true }));
}
const mb = s => +s ? Math.round(s / 1048576) + ' MB' : '';

/* ---------- saved items and progress ---------- */
const isFav = id => load('fav', []).some(x => x.id === id);
function toggleFav(it) { const f = load('fav', []); save('fav', isFav(it.id) ? f.filter(x => x.id !== it.id) : [it, ...f].slice(0, 200)); }
function remember(p) {
  let l = load('recent', []).filter(x => x.key !== p.key);
  if (p.t > 15 && !(p.d && p.t > p.d * 0.95)) l.unshift(p);
  save('recent', l.slice(0, 30));
}
const resumeAt = key => load('recent', []).find(x => x.key === key)?.t || 0;

/* ---------- video ---------- */
let stopVideo = null;
function closeSheet() { stopVideo?.(); stopVideo = null; sheet.hidden = true; sheet.innerHTML = ''; document.body.style.overflow = ''; }
function openSheet(html) { stopVideo?.(); stopVideo = null; sheet.innerHTML = `<div><button id="close">Close</button>${html}</div>`; sheet.hidden = false; sheet.scrollTop = 0; document.body.style.overflow = 'hidden'; $('#close').onclick = closeSheet; $('#close').focus(); }
addEventListener('keydown', e => { if (e.key === 'Escape' && !sheet.hidden) closeSheet(); });
let hlsLib;
const loadHls = () => hlsLib ??= new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'https://cdn.jsdelivr.net/npm/hls.js@1.5.20/dist/hls.light.min.js'; s.integrity = 'sha384-GMRZjjumhWPywgLYrubnh5qVhHY0BpD+pxIL57uwAenrOEYDLZ/z+8s/rFIjS+yO'; s.crossOrigin = 'anonymous'; s.onload = () => ok(window.Hls); s.onerror = no; document.head.append(s); });
const srt2vtt = t => 'WEBVTT\n\n' + t.replace(/^\uFEFF/, '').replace(/^WEBVTT.*\n+/, '').replace(/\r/g, '').replace(/(\d\d:\d\d:\d\d),(\d{3})/g, '$1.$2');

/* src: https or blob URL. meta: {key,title,hls,item} */
async function playVideo(src, meta) {
  audio.pause();
  const host = $('#player'); if (!host) return;
  stopVideo?.();
  host.innerHTML = `<video controls playsinline preload="metadata"></video><p id="vmsg" role="status"></p><label>Subtitles from your phone (.srt or .vtt)<input id="sub" type="file" accept=".srt,.vtt,text/vtt,text/plain"></label>`;
  const v = host.querySelector('video'), msg = $('#vmsg'); let hls, urls = [], last = 0;
  const keep = () => { if (meta.key && isFinite(v.duration) && v.currentTime) remember({ key: meta.key, title: meta.title, t: v.currentTime, d: v.duration, item: meta.item }); };
  v.addEventListener('loadedmetadata', () => { const t = meta.key && resumeAt(meta.key); if (t && t < v.duration) { v.currentTime = t; msg.textContent = 'Resumed where you stopped.'; } }, { once: true });
  v.addEventListener('timeupdate', () => { if (Math.abs(v.currentTime - last) > 5) { last = v.currentTime; keep(); } });
  v.addEventListener('pause', keep);
  v.addEventListener('error', () => { msg.className = 'err'; msg.textContent = 'This video cannot play here. The format may be unsupported, or the source is offline.'; });
  $('#sub').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    v.querySelectorAll('track').forEach(t => t.remove());
    const u = URL.createObjectURL(new Blob([srt2vtt(await f.text())], { type: 'text/vtt' })); urls.push(u);
    const tr = document.createElement('track'); tr.kind = 'subtitles'; tr.label = f.name; tr.src = u; tr.default = true; v.append(tr); tr.track.mode = 'showing';
    msg.className = ''; msg.textContent = 'Subtitles loaded.';
  };
  stopVideo = () => { keep(); v.pause(); hls?.destroy(); v.removeAttribute('src'); v.load(); urls.forEach(URL.revokeObjectURL); };
  if (meta.hls && !v.canPlayType('application/vnd.apple.mpegurl')) {
    const Hls = await loadHls().catch(() => null);
    if (!Hls?.isSupported()) { msg.textContent = 'This browser cannot play live streams.'; return; }
    hls = new Hls({ enableWorker: false }); hls.on(Hls.Events.ERROR, (_, d) => { if (d.fatal) { msg.className = 'err'; msg.textContent = 'The stream is offline or blocks web apps.'; } });
    hls.loadSource(src); hls.attachMedia(v);
  } else v.src = src;
  v.play().catch(() => {});
  v.scrollIntoView({ block: 'nearest' });
}

/* ---------- audio ---------- */
let queue = [], qi = 0;
function playAudio(list, i) {
  queue = list; qi = i; const t = list[i]; if (!t) return;
  $('#mini').hidden = false; $('#aname').textContent = t.title; $('#anext').hidden = list.length < 2;
  audio.src = t.url;
  if (t.key) { const at = resumeAt(t.key); if (at) audio.addEventListener('loadedmetadata', () => { audio.currentTime = at; }, { once: true }); }
  audio.play().catch(() => {});
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist || 'OpenReel', artwork: t.art ? [{ src: t.art }] : [] });
    navigator.mediaSession.setActionHandler('nexttrack', qi + 1 < queue.length ? () => playAudio(queue, qi + 1) : null);
    navigator.mediaSession.setActionHandler('previoustrack', qi ? () => playAudio(queue, qi - 1) : null);
  }
}
const keepAudio = () => { const t = queue[qi]; if (t?.key && isFinite(audio.duration)) remember({ key: t.key, title: t.title, t: audio.currentTime, d: audio.duration, item: t.item }); };
audio.addEventListener('pause', keepAudio);
audio.addEventListener('ended', () => playAudio(queue, qi + 1));
audio.addEventListener('error', () => { if (audio.getAttribute('src')) $('#aname').textContent = 'Could not play: ' + (queue[qi]?.title || ''); });
$('#anext').onclick = () => playAudio(queue, (qi + 1) % queue.length);
$('#astop').onclick = () => { keepAudio(); queue = []; audio.pause(); audio.removeAttribute('src'); audio.load(); $('#mini').hidden = true; };

/* ---------- archive item page ---------- */
async function openItem(it) {
  openSheet(`<h1>${esc(it.title)}</h1><p id="im">Loading…</p>`);
  try {
    const m = await getJSON('https://archive.org/metadata/' + encodeURIComponent(it.id));
    if (sheet.hidden) return;
    if (!m.files) throw new Error('This item is no longer available.');
    const md = m.metadata || {}, sound = it.kind === 'book', files = pickFiles(m.files, sound ? '.mp3' : '.mp4');
    const text = new DOMParser().parseFromString([].concat(md.description || '').join(' '), 'text/html').body.textContent.trim();
    const lic = httpsOnly(String(md.licenseurl).replace(/^http:/, 'https:')) ? `<a style="color:inherit" target="_blank" rel="noopener" href="${esc(md.licenseurl)}">License</a> · ` : '';
    $('#im').outerHTML = `<p>${esc([one(md.creator), md.year || md.date].filter(Boolean).join(' · '))}</p><div id="player"></div>
      <div class="bar"><button id="fav" aria-pressed="${isFav(it.id)}">${isFav(it.id) ? 'Saved' : 'Save'}</button></div>
      <h2>${sound ? 'Chapters' : files.length > 1 ? 'Videos' : 'Watch'}</h2><div>${files.map((f, i) => `<button class="row" data-i="${i}"><div>${esc(f.title || f.name)}<small>${esc([f.length && !/:/.test(f.length) ? Math.round(f.length / 60) + ' min' : f.length, mb(f.size)].filter(Boolean).join(' · '))}</small></div>Play</button>`).join('') || '<p>No file here can play on an iPhone.</p>'}</div>
      ${text ? `<h2>About</h2><p>${esc(text.slice(0, 900))}</p>` : ''}<p><small>${lic}<a style="color:inherit" target="_blank" rel="noopener" href="https://archive.org/details/${encodeURIComponent(it.id)}">View on Internet Archive</a></small></p>`;
    $('#fav').onclick = e => { toggleFav(it); const on = isFav(it.id); e.target.textContent = on ? 'Saved' : 'Save'; e.target.setAttribute('aria-pressed', on); };
    const list = files.map(f => ({ url: fileURL(it.id, f.name), title: f.title || f.name, artist: it.title, art: thumb(it.id), key: it.id + '/' + f.name, item: it }));
    sheet.querySelectorAll('[data-i]').forEach(b => b.onclick = () => { const i = +b.dataset.i; sound ? playAudio(list, i) : playVideo(list[i].url, { key: list[i].key, title: it.title, item: it }); });
  } catch (e) { const p = $('#im'); if (p) { p.className = 'err'; p.textContent = e.message; } }
}
const tiles = l => `<div class="grid">${l.map((x, i) => `<button class="tile" data-t="${i}"><span style="background-image:url('${esc(x.img || thumb(x.id))}')"></span><b>${esc(x.title)}</b><small>${esc(x.sub || '')}</small></button>`).join('')}</div>`;
const bindTiles = (root, l, fn) => root.querySelectorAll('[data-t]').forEach(b => b.onclick = () => fn(l[+b.dataset.t]));

/* ---------- screens ---------- */
function catalogue(title, note, cats, kind) {
  let cat = 0, page = 1, items = [], run = 0;
  view.innerHTML = `<h1>${title}</h1><p>${note}</p><input id="q" type="search" enterkeyhint="search" placeholder="Search by title" aria-label="Search by title"><div class="chips">${cats.map((c, i) => `<button data-c="${i}" aria-pressed="${!i}">${c[0]}</button>`).join('')}</div><div id="out" aria-live="polite"></div>`;
  const out = $('#out'), q = $('#q');
  const go = async more => {
    const me = ++run; if (!more) { page = 1; items = []; out.innerHTML = '<p>Loading…</p>'; }
    try {
      const j = await getJSON(searchURL(cats[cat][1], q.value, page)); if (me !== run || !out.isConnected) return;
      const docs = j.response?.docs || [];
      items.push(...docs.map(d => ({ id: d.identifier, title: one(d.title) || d.identifier, sub: [one(d.creator), one(d.year)].filter(Boolean).join(' · ').slice(0, 60), kind })));
      out.innerHTML = items.length ? tiles(items) + (items.length < (j.response.numFound || 0) ? '<p><button id="more">Load more</button></p>' : '') : '<p>Nothing found. Try another word or category.</p>';
      bindTiles(out, items, openItem); const m = $('#more'); if (m) m.onclick = () => { m.disabled = true; m.textContent = 'Loading…'; page++; go(true); };
    } catch (e) { if (me === run && out.isConnected) { out.innerHTML = `<p class="err">${esc(e.message)}</p><button id="retry">Try again</button>`; $('#retry').onclick = () => go(); } }
  };
  let t; q.oninput = () => { clearTimeout(t); t = setTimeout(go, 500); };
  view.querySelectorAll('[data-c]').forEach(b => b.onclick = () => { cat = +b.dataset.c; view.querySelectorAll('[data-c]').forEach(x => x.setAttribute('aria-pressed', x === b)); go(); });
  go();
}
async function radio() {
  view.innerHTML = '<h1>Radio</h1><p>Listener-supported, ad-free stations from <a style="color:inherit" href="https://somafm.com" target="_blank" rel="noopener">SomaFM</a>.</p><div id="out">Loading…</div>';
  const out = $('#out');
  try {
    const { channels } = await getJSON('https://api.somafm.com/channels.json'); if (!out.isConnected) return;
    const https = u => String(u || '').replace(/^http:/, 'https:');
    const l = channels.map(c => ({ title: c.title, artist: 'SomaFM', art: https(c.largeimage || c.image), sub: c.description, url: `https://ice1.somafm.com/${encodeURIComponent(c.id)}-128-mp3` }));
    out.innerHTML = l.map((s, i) => `<button class="row" data-t="${i}"><img loading="lazy" alt="" src="${esc(s.art)}"><div>${esc(s.title)}<small>${esc(s.sub)}</small></div></button>`).join('');
    out.querySelectorAll('[data-t]').forEach(b => b.onclick = () => playAudio([l[+b.dataset.t]], 0));
  } catch (e) { if (out.isConnected) out.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
function parseM3U(t) {
  const l = []; let name = '', group = '';
  for (const raw of t.split(/\r?\n/)) {
    const s = raw.trim();
    if (s.startsWith('#EXTINF')) { name = s.slice(s.lastIndexOf(',') + 1).trim(); group = /group-title="([^"]*)"/.exec(s)?.[1] || ''; }
    else if (/^https?:\/\//i.test(s)) { l.push({ title: name || s, sub: group, url: s }); name = group = ''; }
  }
  return l;
}
function mine() {
  const recent = load('recent', []), fav = load('fav', []), jf = load('jf', null), ch = load('m3u', []);
  view.innerHTML = `<h1>My media</h1><p>Your files, server and playlists. Everything here stays on this phone.</p>
   ${recent.length ? `<h2>Continue</h2>${tiles(recent.map(r => ({ id: r.item.id, img: r.item.img, title: r.title, sub: Math.round(100 * r.t / r.d) + '% done' })))}` : ''}
   ${fav.length ? `<h2>Saved</h2><div id="favs">${tiles(fav)}</div>` : ''}
   <h2>Play a file or link</h2><div class="box"><label>Video or audio from your phone<input id="file" type="file" accept="video/*,audio/*,.mp4,.m4v,.mov,.mp3,.m4a"></label>
   <label>Direct link (https, .mp4 or .m3u8)<input id="link" type="url" inputmode="url" autocapitalize="off" placeholder="https://"></label><button class="hot" id="golink">Play link</button><p id="lmsg" class="err"></p></div>
   <h2>Jellyfin server</h2><div class="box" id="jf">${jf ? `<p>Connected to ${esc(jf.url)} as ${esc(jf.user)}.</p><div class="bar"><button class="hot" id="jopen">Open library</button><button id="jout">Disconnect</button></div>` : `<label>Server address (must be https)<input id="ju" type="url" autocapitalize="off" placeholder="https://"></label><label>User name<input id="jn" autocapitalize="off" autocomplete="username"></label><label>Password<input id="jp" type="password" autocomplete="current-password"></label><button class="hot" id="jgo">Connect</button><p>The password goes only to your server and is never saved.</p>`}<p id="jmsg" class="err"></p></div>
   <h2>Live TV playlist</h2><div class="box"><label>Load an .m3u file from a provider you are entitled to use<input id="m3" type="file" accept=".m3u,.m3u8,audio/x-mpegurl,application/vnd.apple.mpegurl,text/plain"></label><p id="mmsg"></p>${ch.length ? `<input id="mq" type="search" placeholder="Search ${ch.length} channels" aria-label="Search channels"><div id="ml"></div><button id="mclr">Remove playlist</button>` : ''}</div>
   <h2>Connection check</h2><div class="box"><p>Tests each online source from this phone.</p><button id="diag">Run check</button><div id="dout" aria-live="polite"></div></div>`;
  const first = view.querySelector('.grid');
  if (recent.length) bindTiles(first, recent, r => r.item.kind === 'jf' ? jfOpen(r.item) : openItem(r.item));
  if (fav.length) bindTiles($('#favs'), fav, openItem);
  $('#file').onchange = e => {
    const f = e.target.files[0]; if (!f) return; const u = URL.createObjectURL(f);
    if (f.type.startsWith('audio')) playAudio([{ title: f.name, url: u }], 0); else { openSheet(`<h1>${esc(f.name)}</h1><div id="player"></div>`); playVideo(u, { title: f.name }); }
  };
  $('#golink').onclick = () => { const u = $('#link').value.trim(); if (!httpsOnly(u)) { $('#lmsg').textContent = 'Enter a full link that starts with https://'; return; } openSheet('<h1>Your link</h1><div id="player"></div>'); playVideo(u, { title: 'Your link', hls: /\.m3u8(\?|$)/i.test(u) }); };
  if (jf) { $('#jopen').onclick = () => jfBrowse(); $('#jout').onclick = () => { fetch(jf.url + '/Sessions/Logout', { method: 'POST', headers: jfHead(jf) }).catch(() => {}); save('jf', null); save('recent', load('recent', []).filter(r => r.item.kind !== 'jf')); mine(); }; }
  else $('#jgo').onclick = jfLogin;
  $('#m3').onchange = async e => { const f = e.target.files[0]; if (!f) return; const l = parseM3U(await f.text()).slice(0, 5000); if (!l.length) { $('#mmsg').textContent = 'No channels found in this file.'; return; } if (!save('m3u', l)) { $('#mmsg').textContent = 'This playlist is too large to save.'; return; } mine(); };
  if (ch.length) {
    const draw = () => { const w = $('#mq').value.toLowerCase(), l = ch.filter(c => (c.title + c.sub).toLowerCase().includes(w)).slice(0, 60);
      $('#ml').innerHTML = l.map((c, i) => `<button class="row" style="background:var(--deep)" data-t="${i}"><div>${esc(c.title)}<small>${esc(c.sub)}${httpsOnly(c.url) ? '' : ' Not playable: insecure http link'}</small></div></button>`).join('');
      $('#ml').querySelectorAll('[data-t]').forEach(b => b.onclick = () => { const c = l[+b.dataset.t]; if (!httpsOnly(c.url)) return; openSheet(`<h1>${esc(c.title)}</h1><div id="player"></div>`); playVideo(c.url, { title: c.title, hls: !/\.(mp4|m4v|mov)(\?|$)/i.test(c.url) }); }); };
    $('#mq').oninput = draw; draw(); $('#mclr').onclick = () => { save('m3u', []); mine(); };
  }
  $('#diag').onclick = async () => {
    const o = $('#dout'); o.innerHTML = '<p>Checking…</p>';
    const tests = [['Internet Archive search', searchURL(FILMS[0][1], '', 1), j => j.response.docs.length], ['Internet Archive details', 'https://archive.org/metadata/20000LeaguesUndertheSea', j => j.files.length], ['SomaFM', 'https://api.somafm.com/channels.json', j => j.channels.length]];
    const r = await Promise.all(tests.map(async ([n, u, ok]) => { try { return `<p>${n}: ${ok(await getJSON(u)) ? 'working' : 'no results'}</p>`; } catch (e) { return `<p class="err">${n}: failed. ${esc(e.message)}</p>`; } }));
    if (o.isConnected) o.innerHTML = r.join('');
  };
}

/* ---------- Jellyfin ---------- */
const devId = () => { let d = load('dev', null); if (!d) { d = [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join(''); save('dev', d); } return d; };
const jfHead = j => ({ Authorization: `MediaBrowser Client="OpenReel", Device="iPhone", DeviceId="${devId()}", Version="1.0"` + (j?.token ? `, Token="${j.token}"` : '') });
async function jfLogin() {
  const url = $('#ju').value.trim().replace(/\/+$/, ''), user = $('#jn').value.trim(), msg = $('#jmsg');
  if (!httpsOnly(url)) { msg.textContent = 'The server address must start with https://'; return; }
  msg.textContent = 'Connecting…';
  try {
    const r = await getJSON(url + '/Users/AuthenticateByName', { method: 'POST', headers: { ...jfHead(), 'Content-Type': 'application/json' }, body: JSON.stringify({ Username: user, Pw: $('#jp').value }) });
    save('jf', { url, user, token: r.AccessToken, uid: r.User.Id }); mine(); jfBrowse();
  } catch (e) { msg.textContent = /401/.test(e.message) ? 'Wrong user name or password.' : e.message; }
}
async function jfBrowse(parent, title = 'Library') {
  const j = load('jf', null); openSheet(`<h1>${esc(title)}</h1><div id="jl"><p>Loading…</p></div>`);
  try {
    const q = parent ? `/Items?userId=${j.uid}&parentId=${encodeURIComponent(parent)}&sortBy=IsFolder,ParentIndexNumber,IndexNumber,SortName&limit=300` : `/UserViews?userId=${j.uid}`;
    const { Items } = await getJSON(j.url + q, { headers: jfHead(j) }); const box = $('#jl'); if (!box) return;
    const l = Items.map(x => ({ id: x.Id, title: x.Name, sub: [x.ProductionYear, x.Type].filter(Boolean).join(' · '), img: `${j.url}/Items/${x.Id}/Images/Primary?maxWidth=400`, folder: x.IsFolder || x.Type === 'CollectionFolder', type: x.MediaType, kind: 'jf' }));
    box.innerHTML = l.length ? tiles(l) : '<p>This folder is empty.</p>'; bindTiles(box, l, x => x.folder ? jfBrowse(x.id, x.title) : jfOpen(x));
  } catch (e) { const b = $('#jl'); if (b) b.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
async function jfOpen(x) {
  const j = load('jf', null); if (!j) return;
  if (x.type === 'Audio') return playAudio([{ title: x.title, url: `${j.url}/Audio/${x.id}/universal?userId=${j.uid}&deviceId=${devId()}&container=mp3,aac,m4a&audioCodec=aac&transcodingContainer=ts&transcodingProtocol=hls&api_key=${j.token}` }], 0);
  openSheet(`<h1>${esc(x.title)}</h1><div id="player"><p>Asking your server for a stream…</p></div>`);
  try {
    const profile = { MaxStreamingBitrate: 8000000, DirectPlayProfiles: [{ Container: 'mp4,m4v,mov', Type: 'Video', VideoCodec: 'h264', AudioCodec: 'aac,mp3' }], TranscodingProfiles: [{ Container: 'ts', Type: 'Video', VideoCodec: 'h264', AudioCodec: 'aac', Protocol: 'hls', Context: 'Streaming', MaxAudioChannels: '2' }] };
    const r = await getJSON(`${j.url}/Items/${x.id}/PlaybackInfo?userId=${j.uid}`, { method: 'POST', headers: { ...jfHead(j), 'Content-Type': 'application/json' }, body: JSON.stringify({ DeviceProfile: profile, MaxStreamingBitrate: 8000000 }) });
    const s = r.MediaSources?.[0]; if (!s) throw new Error('Your server did not offer a playable stream.');
    const tr = s.TranscodingUrl, url = tr ? j.url + tr : `${j.url}/Videos/${x.id}/stream?static=true&mediaSourceId=${s.Id}&api_key=${j.token}`;
    if ($('#player')) playVideo(url, { key: 'jf/' + x.id, title: x.title, hls: !!tr, item: x });
  } catch (e) { const p = $('#player'); if (p) p.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}

/* ---------- navigation ---------- */
const TABS = {
  films: ['Films', '<path d="M3 5h18v14H3zM8 5v14M16 5v14M3 12h18"/>', () => catalogue('Films', 'Classic films and footage from the Internet Archive.', FILMS, 'film')],
  books: ['Audiobooks', '<path d="M4 14v-2a8 8 0 0 1 16 0v2M4 14h3v6H4zM17 14h3v6h-3z"/>', () => catalogue('Audiobooks', 'Public-domain books read by LibriVox volunteers.', BOOKS, 'book')],
  radio: ['Radio', '<path d="M4 9h16v11H4zM7 9l9-5"/><circle cx="9" cy="14.5" r="2.5"/><path d="M15 13h2M15 16h2"/>', radio],
  mine: ['My media', '<path d="M3 6h6l2 3h10v10H3zM11 12l4 2-4 2z"/>', mine]
};
$('#nav').innerHTML = Object.entries(TABS).map(([k, t]) => `<button data-k="${k}"><svg viewBox="0 0 24 24" aria-hidden="true">${t[1]}</svg>${t[0]}</button>`).join('');
function show() { const k = TABS[location.hash.slice(1)] ? location.hash.slice(1) : 'films'; closeSheet(); $('#nav').querySelectorAll('button').forEach(b => b.dataset.k === k ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')); scrollTo(0, 0); TABS[k][2](); }
$('#nav').onclick = e => { const b = e.target.closest('[data-k]'); if (!b) return; if (location.hash === '#' + b.dataset.k) show(); else location.hash = b.dataset.k; };
addEventListener('hashchange', show); show();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
