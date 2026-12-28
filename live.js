'use strict';
// Free-to-air channels, each streamed from the broadcaster's own service.
const CHANNELS = [
  ['الجزيرة', 'أخبار', 'https://live-hls-apps-aja-fa.getaj.net/AJA/01.m3u8'],
  ['الجزيرة مباشر', 'أخبار', 'https://live-hls-apps-ajm-fa.getaj.net/AJM/index.m3u8'],
  ['Al Jazeera English', 'أخبار', 'https://live-hls-apps-aje-fa.getaj.net/AJE/index.m3u8'],
  ['العربية', 'أخبار', 'https://live.alarabiya.net/alarabiapublish/alarabiya.smil/playlist.m3u8'],
  ['الشرق للأخبار', 'أخبار', 'https://live-news.asharq.com/asharq.m3u8'],
  ['سكاي نيوز عربية', 'أخبار', 'https://live-stream.skynewsarabia.com/c-horizontal-channel/horizontal-stream/index.m3u8'],
  ['فرانس 24', 'أخبار', 'https://live.france24.com/hls/live/2037222-b/F24_AR_HI_HLS/master_5000.m3u8'],
  ['DW عربية', 'أخبار', 'https://dwamdstream103.akamaized.net/hls/live/2015526/dwstream103/master.m3u8'],
  ['TRT عربي', 'أخبار', 'https://tv-trtarabi.medya.trt.com.tr/master.m3u8'],
  ['CGTN العربية', 'أخبار', 'https://arabic-liveali.cgtn.com/hls/LSveq57bErWLinBnxosqjisZ220802LSTefTAS9zc9mpU08y3np9TH220802cd/playlist.m3u8'],
  ['تلفزيون فلسطين', 'فلسطين', 'https://pbc.furrera.ps/palestinehd/index.m3u8'],
  ['فلسطين مباشر', 'فلسطين', 'https://pbc.furrera.ps/palestinelivehd/index.m3u8'],
  ['فلسطين التعليمية', 'فلسطين', 'https://pbc.furrera.ps/PalestineEDU/index.m3u8'],
  ['القرآن الكريم - تلفزيون قطر', 'قرآن', 'https://qatartv.akamaized.net/hls/live/20000612/qtvquran/master.m3u8']
];
function live() {
  const own = load('m3u', []);
  view.innerHTML = `<h1>Live TV</h1><p>Free channels from the broadcasters' own streams.</p><input id="lq" type="search" placeholder="Search channels" aria-label="Search channels"><div id="ll" dir="auto"></div>
   <div class="box"><p>Shows which channels answer right now.</p><button id="lc">Check channels</button></div>
   <h2>Your IPTV playlist</h2><div class="box"><label>Playlist link (https) from a provider you subscribe to<input id="lu" type="url" autocapitalize="off" placeholder="https://"></label><button class="hot" id="lg">Load playlist</button><p id="lm" role="status"></p><p>If the link is refused, download the .m3u file and add it in My media.</p></div>`;
  const all = [...own.map(c => ({ title: c.title, sub: c.sub || 'IPTV', url: c.url })), ...CHANNELS.map(c => ({ title: c[0], sub: c[1], url: c[2] }))];
  const state = new Map();
  const draw = () => {
    const w = $('#lq').value.toLowerCase(), l = all.filter(c => (c.title + ' ' + c.sub).toLowerCase().includes(w)).slice(0, 80);
    $('#ll').innerHTML = l.map((c, i) => `<button class="row" data-t="${i}"><div>${esc(c.title)}<small>${esc(c.sub)}${httpsOnly(c.url) ? '' : ' · insecure http link, cannot play'}${state.has(c.url) ? ' · ' + state.get(c.url) : ''}</small></div></button>`).join('') || '<p>No channel found.</p>';
    bindTiles($('#ll'), l, c => { if (!httpsOnly(c.url)) return; openSheet(`<h1>${esc(c.title)}</h1><div id="player"></div>`); playVideo(c.url, { title: c.title, hls: !/\.(mp4|m4v|mov)(\?|$)/i.test(c.url) }); });
  };
  $('#lq').oninput = draw; draw();
  $('#lc').onclick = async () => {
    const box = $('#ll');
    await Promise.all(CHANNELS.map(async c => { let s = 'not confirmed'; try { const r = await fetch(c[2], { credentials: 'omit', signal: AbortSignal.timeout(15000) }); if (r.ok && (await r.text()).startsWith('#EXTM3U')) s = 'online'; } catch {} state.set(c[2], s); }));
    if (box.isConnected) draw();
  };
  $('#lg').onclick = async () => {
    const u = $('#lu').value.trim(), m = $('#lm'); if (!httpsOnly(u)) { m.textContent = 'Enter a full link that starts with https://'; return; }
    m.textContent = 'Loading…';
    try { const r = await fetch(u, { credentials: 'omit' }); const l = r.ok ? parseM3U(await r.text()).slice(0, 5000) : []; if (!l.length) m.textContent = 'No channels found at this link.'; else if (!save('m3u', l)) m.textContent = 'This playlist is too large to save.'; else live(); }
    catch { m.textContent = 'The provider refused the link. Add the .m3u file in My media instead.'; }
  };
}
{
  const last = TABS.mine;
  delete TABS.mine; TABS.live = ['Live TV', '<path d="M3 7h18v12H3zM8 3l4 4 4-4"/>', live]; TABS.mine = last;
  $('#nav').innerHTML = Object.entries(TABS).map(([k, t]) => `<button data-k="${k}"><svg viewBox="0 0 24 24" aria-hidden="true">${t[1]}</svg>${t[0]}</button>`).join('');
  if (location.hash === '#live') show(); else { const k = TABS[location.hash.slice(1)] ? location.hash.slice(1) : 'films'; $(`#nav [data-k=${k}]`).setAttribute('aria-current', 'page'); }
}
