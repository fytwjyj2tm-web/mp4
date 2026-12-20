import { db, getSetting, setSetting } from './db.js';
import { syncSource, fetchManifest, loadDetails, pickStream, downloadUrl, searchSource, SourceError } from './sources.js';
import { recommend, topTastes, normTitle } from './recs.js';
import * as tmdb from './tmdb.js';
import { importFiles, importTrakt } from './importers.js';

/* ---------- helpers ---------- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const fmtSize = b => b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : (b / 1e6).toFixed(0) + ' MB';
// "In progress" = past the first few seconds and not yet finished.
const inProgress = p => p && !p.finished && p.duration && p.position > Math.min(20, p.duration * 0.05) && p.position / p.duration < 0.95;
const fmtTime = s => { s = Math.round(s); if (s < 60) return '<1m'; const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return h ? `${h}h ${m}m` : `${m}m`; };
const icon = {
  play: '<svg viewBox="0 0 24 24"><path d="M7 4l13 8-13 8z" fill="currentColor"/></svg>',
  down: '<svg viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
  refresh: '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5"/></svg>',
};

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

function hue(str) { let h = 0; for (const c of String(str)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 360; }
function fallbackArt(title) {
  const h = hue(title);
  return `<div class="fallback" style="background:linear-gradient(160deg,hsl(${h} 55% 32%),hsl(${(h + 40) % 360} 60% 12%))">${esc(title)}</div>`;
}
function posterHTML(t) {
  return `<div class="poster">${t.poster ? `<img loading="lazy" alt="" src="${esc(t.poster)}" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'fallback',textContent:this.closest('[data-title]')?.dataset.title||''}))">` : fallbackArt(t.title)}</div>`;
}
function thumbHTML(img, title, pct) {
  return `<div class="thumb">${img ? `<img loading="lazy" alt="" src="${esc(img)}">` : fallbackArt(title)}
    <span class="play-badge">${icon.play}</span>${pct != null ? `<span class="bar"><i style="width:${Math.min(100, pct * 100).toFixed(1)}%"></i></span>` : ''}</div>`;
}

/* ---------- state ---------- */
const objectUrls = [];
async function loadState() {
  const [titles, files, progress, ratings, history, sources] = await Promise.all(
    ['titles', 'files', 'progress', 'ratings', 'history', 'sources'].map(s => db.all(s)));
  return {
    titles: new Map(titles), files: new Map(files.map(([k, v]) => [k, { ...v, blob: undefined, hasBlob: true }])),
    progress: new Map(progress), ratings: new Map(ratings), history: new Map(history), sources: new Map(sources),
  };
}

const DEFAULT_APPS = [
  { name: 'Netflix', url: 'https://www.netflix.com/browse', color: '#e50914' },
  { name: 'YouTube', url: 'https://m.youtube.com', color: '#ff0033' },
  { name: 'Disney+', url: 'https://www.disneyplus.com', color: '#113ccf' },
  { name: 'Max', url: 'https://play.max.com', color: '#002be7' },
  { name: 'Prime Video', url: 'https://www.primevideo.com', color: '#00a8e1' },
  { name: 'Apple TV', url: 'https://tv.apple.com', color: '#333' },
  { name: 'Hulu', url: 'https://www.hulu.com', color: '#1ce783', text: '#000' },
];

/* ---------- router ---------- */
const views = { home: renderHome, library: renderLibrary, sources: renderSources, settings: renderSettings, search: renderSearch, source: renderSourcePage };
async function route() {
  const [name, arg] = (location.hash.slice(1) || 'home').split('/');
  const fn = views[name] || renderHome;
  $$('.tabs a').forEach(a => a.classList.toggle('on', a.dataset.tab === (name === 'source' ? 'sources' : name)));
  const main = $('#view');
  main.innerHTML = await fn(decodeURIComponent(arg || ''));
  bindView(main);
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);
$('#searchBtn').addEventListener('click', () => { location.hash = 'search'; });

/* ---------- recommendations glue ---------- */
async function signalsAndMeta(s) {
  // Metadata for a normalised title, from anything we know about it.
  const metaByNorm = new Map();
  for (const t of s.titles.values()) metaByNorm.set(normTitle(t.title, t.year), t);
  for (const c of (await db.get('meta', 'tmdbCandidates')) || []) if (!metaByNorm.has(normTitle(c.title, c.year))) metaByNorm.set(normTitle(c.title, c.year), c);
  const signals = [];
  const norms = new Set([...s.history.keys(), ...s.ratings.keys()]);
  for (const n of norms) {
    const h = s.history.get(n), r = s.ratings.get(n);
    const meta = (r && r.meta) || (h && h.meta) || metaByNorm.get(n) || null;
    signals.push({ norm: n, meta, rating: r ? r.rating : null, finished: !!(h && h.finished), at: (r && r.at) || (h && h.at) || null });
  }
  return { signals, metaByNorm };
}

async function computeRecs(s) {
  const { signals } = await signalsAndMeta(s);
  const candidates = [...s.titles.values()].filter(t => t.kind === 'source' || t.kind === 'local');
  for (const c of (await db.get('meta', 'tmdbCandidates')) || []) candidates.push(c);
  return recommend(candidates, signals, { limit: 24 });
}

/* ---------- Home ---------- */
async function renderHome() {
  const s = await loadState();
  const cont = [...s.progress.entries()]
    .filter(([, p]) => inProgress(p))
    .sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, 15);
  const { results: recs } = await computeRecs(s);
  const goodRecs = recs.filter(r => r.score > 0);
  const apps = await getSetting('apps', DEFAULT_APPS);

  const heroItem = cont.length ? s.titles.get(cont[0][1].parentKey || cont[0][0]) : (goodRecs[0] && goodRecs[0].item) || [...s.titles.values()].find(t => t.kind !== 'tmdb');
  let html = '';
  if (heroItem) {
    const p = cont.length ? cont[0][1] : null;
    html += `<section class="hero" style="background-image:${heroItem.backdrop || heroItem.poster ? `url('${esc(heroItem.backdrop || heroItem.poster)}')` : `linear-gradient(160deg,hsl(${hue(heroItem.title)} 55% 30%),#111)`}">
      <div class="hero-body">
        <div class="hero-kicker">${p ? 'Continue watching' : (goodRecs[0] && goodRecs[0].item === heroItem ? 'Picked for you' : 'Featured')}</div>
        <h2>${esc(heroItem.title)}</h2>
        ${heroItem.overview ? `<p>${esc(heroItem.overview)}</p>` : ''}
        <div class="btn-row">
          ${heroItem.kind !== 'tmdb' ? `<button class="btn primary" data-play="${esc(p ? cont[0][0] : heroItem.key)}" data-parent="${esc(heroItem.key)}">${icon.play}${p ? 'Resume' : 'Play'}</button>` : ''}
          <button class="btn ghost" data-open="${esc(heroItem.key)}">Details</button>
        </div>
      </div></section>`;
  }

  if (cont.length) {
    html += row('Continue Watching', `<div class="scroller wide">${cont.map(([k, p]) => {
      const t = s.titles.get(p.parentKey || k) || { title: p.label || 'Video' };
      return `<button class="card" data-play="${esc(k)}" data-parent="${esc(p.parentKey || k)}" data-title="${esc(t.title)}">
        ${thumbHTML(p.still || t.backdrop || t.poster, t.title, p.position / p.duration)}
        <div class="card-title">${esc(p.label || t.title)}</div>
        <div class="card-cap">${fmtTime(p.duration - p.position)} left</div></button>`;
    }).join('')}</div>`);
  }

  if (goodRecs.length) {
    html += row('Recommended for you', `<div class="scroller posters">${goodRecs.map(r => card(r.item, r.reason)).join('')}</div>`);
  } else {
    html += `<section class="row"><div class="row-head"><h2>Recommended for you</h2></div><div class="page"><div class="panel small muted">Rate a few things you've watched, or import your history in <a href="#settings">Settings</a>, and picks will show up here.</div></div></section>`;
  }

  // One row per source, plus its curated rows.
  for (const src of s.sources.values()) {
    const items = [...s.titles.values()].filter(t => t.sourceId === src.id);
    if (!items.length) continue;
    const byId = new Map(items.map(i => [i.sourceItemId, i]));
    for (const r of src.rows || []) {
      const its = r.items.map(id => byId.get(id)).filter(Boolean);
      if (its.length) html += row(`${esc(r.title)} <span class="muted small">· ${esc(src.manifest.name)}</span>`, `<div class="scroller posters">${its.map(i => card(i)).join('')}</div>`, `#source/${encodeURIComponent(src.id)}`, true);
    }
    html += row(esc(src.manifest.name), `<div class="scroller posters">${items.slice(0, 30).map(i => card(i)).join('')}</div>`, `#source/${encodeURIComponent(src.id)}`, true);
  }

  const lib = [...s.titles.values()].filter(t => t.kind === 'local');
  if (lib.length) html += row('Your Library', `<div class="scroller posters">${lib.map(i => card(i)).join('')}</div>`, '#library');

  html += row('Apps', `<div class="scroller apps">${apps.map(a => `<a class="app-tile" href="${esc(a.url)}" target="_blank" rel="noopener" style="background:${esc(a.color || '#333')};color:${esc(a.text || '#fff')}">${esc(a.name)}</a>`).join('')}</div>`, '#settings');

  if (!heroItem && !lib.length && !s.sources.size) {
    html = `<div class="empty"><h2>Welcome to MP4</h2><p>Add your own videos in <a href="#library">Library</a>, connect your site in <a href="#sources">Sources</a>, or import your watch history in <a href="#settings">Settings</a>.</p></div>` + html;
  }
  return html;
}

function row(title, inner, more, rawTitle) {
  return `<section class="row"><div class="row-head"><h2>${rawTitle ? title : esc(title)}</h2>${more ? `<a href="${more}">See all</a>` : ''}</div>${inner}</section>`;
}
function card(t, caption) {
  const cap = caption || (t.year ? String(t.year) : '');
  return `<button class="card" data-open="${esc(t.key)}" data-title="${esc(t.title)}">${posterHTML(t)}${t.downloaded ? '<span class="badge ok">Saved</span>' : ''}
    <div class="card-title">${esc(t.title)}</div>${cap ? `<div class="card-cap">${esc(cap)}</div>` : ''}</button>`;
}

/* ---------- Library ---------- */
async function renderLibrary() {
  const s = await loadState();
  const local = [...s.titles.values()].filter(t => t.kind === 'local');
  const saved = [...s.files.entries()].filter(([k]) => !k.startsWith('local:'));
  let used = '';
  if (navigator.storage && navigator.storage.estimate) {
    const e = await navigator.storage.estimate();
    used = `${fmtSize(e.usage || 0)} used${e.quota ? ` of ${fmtSize(e.quota)} available` : ''}`;
  }
  return `<div class="page">
    <h1>Library</h1>
    <div class="panel">
      <h3>Add your videos</h3>
      <p class="small muted">Videos are copied into the app so they play offline. Name files like <b>Title (2024).mp4</b> to help matching. ${esc(used)}</p>
      <label class="btn accent">${icon.plus}Choose videos<input type="file" id="addFiles" accept="video/*,.mp4,.m4v,.mov" multiple hidden></label>
      <div class="progress-line" id="addProg" hidden><i></i></div>
    </div>
    ${local.length ? `<div class="grid">${local.map(t => card(t, t.size ? fmtSize(t.size) : '')).join('')}</div>` : '<div class="empty small">No videos yet.</div>'}
    ${saved.length ? `<hr class="sep"><h3>Saved from sources</h3><div class="list">${saved.map(([k, f]) => `
      <div class="list-item"><div class="grow"><b>${esc(f.label || f.name)}</b><span class="small muted">${f.size ? fmtSize(f.size) : ''}</span></div>
      <button class="btn small" data-play="${esc(k)}" data-parent="${esc(f.parentKey || k)}">${icon.play}Play</button>
      <button class="icon-btn" data-delfile="${esc(k)}" aria-label="Delete download">${icon.trash}</button></div>`).join('')}</div>` : ''}
  </div>`;
}

function parseName(filename) {
  let base = filename.replace(/\.[^.]+$/, '').replace(/[._]+/g, ' ').trim();
  let year = null;
  const m = base.match(/^(.*?)[\s(\[]*((?:19|20)\d{2})[)\]]?(?:\s.*)?$/);
  if (m && m[1].trim()) { base = m[1].trim(); year = Number(m[2]); }
  return { title: base.replace(/\s+/g, ' '), year };
}

async function addFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  const bar = $('#addProg'); bar.hidden = false;
  let done = 0;
  for (const f of files) {
    const key = 'local:' + uid();
    const { title, year } = parseName(f.name);
    try {
      await db.put('files', key, { blob: f, name: f.name, size: f.size, type: f.type, addedAt: Date.now() });
      let t = { key, kind: 'local', type: 'movie', title, year, size: f.size, addedAt: Date.now(), genres: [], cast: [], directors: [], keywords: [] };
      await db.put('titles', key, t);
      if (await tmdb.hasTmdb()) { try { const m = await tmdb.match(title, year); if (m) await db.put('titles', key, { ...t, ...m, key, kind: 'local', title: m.title }); } catch { /* offline is fine */ } }
    } catch (e) {
      toast(`Couldn't save ${f.name}: ${e.message || 'storage full?'}`);
    }
    done++; $('i', bar).style.width = (done / files.length * 100) + '%';
  }
  toast(`Added ${done} video${done === 1 ? '' : 's'}`);
  route();
}

/* ---------- Sources ---------- */
async function renderSources() {
  const s = await loadState();
  return `<div class="page">
    <h1>Sources</h1>
    <div class="panel">
      <h3>Connect a site</h3>
      <p class="small muted">Paste the address of a site that follows the MP4 Source API (see <b>docs/SOURCE_API.md</b>). Its films show up on Home and play here.</p>
      <form id="addSource">
        <label class="field"><span>Site address</span><input type="url" name="url" placeholder="https://films.example.com" required inputmode="url" autocapitalize="off" autocorrect="off"></label>
        <label class="field" id="tokenField" hidden><span id="tokenHint">Access token</span><input type="password" name="token" autocomplete="off"></label>
        <button class="btn accent" type="submit">Connect</button>
        <span class="small muted" id="addMsg"></span>
      </form>
    </div>
    <div class="list">${[...s.sources.values()].map(src => {
      const n = [...s.titles.values()].filter(t => t.sourceId === src.id).length;
      return `<div class="list-item">
        <div class="logo" style="${src.manifest.accent ? `background:${esc(src.manifest.accent)}` : ''}">${src.manifest.logo ? `<img alt="" src="${esc(src.manifest.logo)}">` : esc(src.manifest.name[0])}</div>
        <a class="grow" href="#source/${encodeURIComponent(src.id)}" style="text-decoration:none"><b>${esc(src.manifest.name)}</b>
          <span class="small muted"><span class="dot ${src.offline ? 'off' : ''}"></span>${src.offline ? 'Offline, showing saved catalog' : `${n} title${n === 1 ? '' : 's'}`} · ${esc(new URL(src.url.startsWith('http') ? src.url : 'https://' + src.url).host)}</span></a>
        <button class="icon-btn" data-refresh="${esc(src.id)}" aria-label="Refresh">${icon.refresh}</button>
        <button class="icon-btn" data-delsource="${esc(src.id)}" aria-label="Remove">${icon.trash}</button>
      </div>`;
    }).join('') || '<div class="empty small">No sources yet.</div>'}</div>
  </div>`;
}

async function renderSourcePage(id) {
  const s = await loadState();
  const src = s.sources.get(id);
  if (!src) return '<div class="empty">Source not found.</div>';
  const items = [...s.titles.values()].filter(t => t.sourceId === id);
  return `<div class="page">
    <h1>${esc(src.manifest.name)}</h1>
    ${src.manifest.description ? `<p class="muted">${esc(src.manifest.description)}</p>` : ''}
    <div class="grid">${items.map(i => card(i)).join('')}</div>
  </div>`;
}

async function connectSource(form) {
  const msg = $('#addMsg');
  const url = form.url.value.trim();
  const token = form.token.value.trim() || null;
  msg.textContent = 'Connecting…';
  try {
    const m = await fetchManifest(url, token);
    if (m.auth.type === 'token' && !token) {
      $('#tokenField').hidden = false;
      $('#tokenHint').textContent = m.auth.hint || 'This site needs an access token';
      msg.textContent = 'Enter the token, then tap Connect again.';
      form.token.focus();
      return;
    }
    const existing = [...(await db.values('sources'))].find(x => x.manifest && x.manifest.url === m.url);
    const src = { id: existing ? existing.id : uid().slice(0, 12), url, token };
    const saved = await syncSource(src);
    toast(`Connected ${saved.manifest.name}`);
    route();
  } catch (e) {
    if (e instanceof SourceError && e.code === 'auth') {
      $('#tokenField').hidden = false;
      msg.textContent = token ? 'That token was refused.' : 'This site needs a token.';
    } else msg.textContent = e.message;
  }
}

async function refreshSource(id, quiet) {
  const src = await db.get('sources', id);
  if (!src) return;
  try { await syncSource(src); if (!quiet) toast('Up to date'); }
  catch (e) {
    await db.put('sources', id, { ...src, offline: e.code === 'network', error: e.message });
    if (!quiet) toast(e.message);
  }
}

/* ---------- Search ---------- */
async function renderSearch(q) {
  return `<div class="page"><h1>Search</h1>
    <form id="searchForm"><input type="search" name="q" placeholder="Films, people, genres" value="${esc(q)}" autofocus></form>
    <div id="searchResults" style="margin-top:16px"></div></div>`;
}
async function runSearch(q) {
  const out = $('#searchResults');
  if (!q.trim()) { out.innerHTML = ''; return; }
  const s = await loadState();
  const needle = q.toLowerCase();
  const hits = [...s.titles.values()].filter(t => t.kind !== 'tmdb' && [t.title, ...(t.genres || []), ...(t.cast || []), ...(t.directors || [])].some(x => String(x).toLowerCase().includes(needle)));
  for (const src of s.sources.values()) {
    if (!src.manifest.search) continue;
    try { for (const r of await searchSource(src, q) || []) if (!hits.some(h => h.key === r.key)) { await db.put('titles', r.key, { ...(s.titles.get(r.key) || {}), ...r }); hits.push(r); } } catch { /* offline */ }
  }
  out.innerHTML = hits.length ? `<div class="grid">${hits.map(h => card(h)).join('')}</div>` : '<div class="empty small">Nothing found.</div>';
}

/* ---------- Settings ---------- */
async function renderSettings() {
  const s = await loadState();
  const key = await getSetting('tmdbKey', '');
  const trakt = await getSetting('trakt', { user: '', clientId: '' });
  const apps = await getSetting('apps', DEFAULT_APPS);
  const { results, profile } = await computeRecs(s);
  const tastes = topTastes(profile);
  const kindName = { g: 'Genre', d: 'Director', c: 'Actor', k: 'Theme', y: 'Era' };
  return `<div class="page">
    <h1>Settings</h1>

    <div class="panel">
      <h3>Your taste</h3>
      <p class="small muted">${s.ratings.size} rated · ${s.history.size} watched. Recommendations come from simple scoring of genres, directors, cast, themes and era, weighted by your ratings.</p>
      ${tastes.length ? `<div class="taste">${tastes.map(t => `<div>${esc(t.name.replace(/\b\w/g, c => c.toUpperCase()))} <span class="k">${kindName[t.kind]}</span></div><div class="muted">${t.value.toFixed(1)}</div>`).join('')}</div>` : '<p class="small muted">Not enough rated titles with details yet.</p>'}
    </div>

    <div class="panel">
      <h3>TMDB metadata</h3>
      <p class="small muted">A free key from themoviedb.org (Settings → API) fills in cast, director and genres, and finds new films to recommend.</p>
      <form id="tmdbForm" class="inline"><input type="password" name="key" placeholder="API key or read access token" value="${esc(key)}" autocomplete="off"><button class="btn" type="submit">Save</button></form>
      <div class="btn-row" style="margin-top:10px">
        <button class="btn small" id="enrichBtn" ${key ? '' : 'disabled'}>Match my history</button>
        <button class="btn small" id="candBtn" ${key ? '' : 'disabled'}>Find new recommendations</button>
      </div>
      <div class="small muted" id="tmdbMsg" style="margin-top:8px"></div>
    </div>

    <div class="panel">
      <h3>Import watch history</h3>
      <p class="small muted"><b>Trakt:</b> your username plus a Client ID from trakt.tv/oauth/applications (profile must be public).</p>
      <form id="traktForm">
        <div class="inline" style="margin-bottom:8px"><input type="text" name="user" placeholder="Trakt username" value="${esc(trakt.user)}" autocapitalize="off"><input type="password" name="clientId" placeholder="Client ID" value="${esc(trakt.clientId)}"></div>
        <button class="btn small" type="submit">Import from Trakt</button>
      </form>
      <hr class="sep">
      <p class="small muted"><b>Files:</b> Letterboxd export (ratings.csv, watched.csv, diary.csv), Netflix (NetflixViewingHistory.csv or ViewingActivity.csv), or any CSV with title, year, rating and date columns.</p>
      <label class="btn small">Choose CSV files<input type="file" id="csvFiles" accept=".csv,text/csv" multiple hidden></label>
      <div class="small muted" id="importMsg" style="margin-top:8px"></div>
    </div>

    <div class="panel">
      <h3>App shortcuts</h3>
      <p class="small muted">Tiles on Home that open your other streaming apps. One per line: <b>Name | link | colour</b>.</p>
      <textarea id="appsText" rows="7" style="width:100%;border-radius:10px;background:var(--bg);border:1px solid var(--line);padding:10px;font:13px ui-monospace,monospace">${esc(apps.map(a => [a.name, a.url, a.color].filter(Boolean).join(' | ')).join('\n'))}</textarea>
      <div class="btn-row" style="margin-top:8px"><button class="btn small" id="saveApps">Save shortcuts</button><button class="btn small ghost" id="resetApps">Reset</button></div>
    </div>

    <div class="panel">
      <h3>Backup</h3>
      <p class="small muted">Ratings, history, sources and settings as a file. Videos aren't included.</p>
      <div class="btn-row"><button class="btn small" id="exportBtn">Export backup</button>
      <label class="btn small ghost">Restore<input type="file" id="restoreFile" accept=".json,application/json" hidden></label></div>
    </div>
    <p class="small muted" style="text-align:center">MP4 · ${results.length} candidates scored</p>
  </div>`;
}

/* ---------- details sheet ---------- */
async function openDetails(key) {
  let t = await db.get('titles', key);
  if (!t) { const c = ((await db.get('meta', 'tmdbCandidates')) || []).find(x => x.key === key); t = c; }
  if (!t) return;
  let full = t;
  const sheet = $('#sheet');
  const draw = async () => {
    const progress = new Map(await db.all('progress'));
    const fileKeys = new Set((await db.all('files')).map(([k]) => k));
    const norm = normTitle(full.title, full.year);
    const rating = await db.get('ratings', norm);
    const p = progress.get(full.key);
    const resumable = inProgress(p);
    const isSeries = full.type === 'series' && full.seasons && full.seasons.length;
    const meta = [full.year, full.contentRating, full.runtime ? fmtTime(full.runtime * 60) : null, (full.genres || []).slice(0, 3).join(', ')].filter(Boolean).join(' · ');
    const canDownload = full.kind === 'source' && !isSeries && downloadUrl(full);
    sheet.innerHTML = `<div class="sheet-card" role="dialog" aria-label="${esc(full.title)}">
      <div class="sheet-hero" style="background-image:${full.backdrop || full.poster ? `url('${esc(full.backdrop || full.poster)}')` : `linear-gradient(160deg,hsl(${hue(full.title)} 55% 30%),#111)`}">
        <button class="icon-btn close" data-close>${icon.close}</button></div>
      <div class="sheet-body">
        <h2>${esc(full.title)}</h2>
        <div class="meta">${esc(meta)}${full.kind === 'tmdb' ? ' · Not in your library' : ''}</div>
        <div class="btn-row">
          ${full.kind !== 'tmdb' && !isSeries ? `<button class="btn primary" data-play="${esc(full.key)}" data-parent="${esc(full.key)}">${icon.play}${resumable ? `Resume · ${fmtTime(p.duration - p.position)} left` : 'Play'}</button>` : ''}
          ${canDownload ? (fileKeys.has(full.key) ? `<button class="btn ghost" data-delfile="${esc(full.key)}">${icon.trash}Remove download</button>` : `<button class="btn ghost" data-download="${esc(full.key)}">${icon.down}Save offline</button>`) : ''}
          ${full.kind === 'local' ? `<button class="btn ghost" data-dellocal="${esc(full.key)}">${icon.trash}Delete</button>` : ''}
        </div>
        <div class="progress-line" id="dlProg" hidden><i></i></div>
        ${full.overview ? `<p class="overview">${esc(full.overview)}</p>` : ''}
        ${(full.directors || []).length ? `<div class="small muted">Director: ${esc(full.directors.join(', '))}</div>` : ''}
        ${(full.cast || []).length ? `<div class="small muted">Cast: ${esc(full.cast.slice(0, 6).join(', '))}</div>` : ''}
        <div style="margin-top:14px"><div class="small muted">${rating ? 'Your rating' : 'Rate it'}</div>${starsHTML(rating ? rating.rating : 0)}</div>
        ${full.kind === 'local' ? `<details style="margin-top:12px"><summary class="small muted">Edit details</summary>
          <form id="editLocal" style="margin-top:10px"><div class="inline"><input type="text" name="title" value="${esc(full.title)}"><input type="number" name="year" value="${esc(full.year || '')}" placeholder="Year" style="max-width:100px"></div>
          <button class="btn small" style="margin-top:8px" type="submit">Save${await tmdb.hasTmdb() ? ' and match on TMDB' : ''}</button></form></details>` : ''}
        ${isSeries ? `<div class="episodes">${full.seasons.map(se => `<h3 style="margin-top:14px">${esc(se.title)}</h3>${se.episodes.map(ep => {
          const ep_p = progress.get(ep.key);
          return `<div class="ep" data-play="${esc(ep.key)}" data-parent="${esc(full.key)}" data-ep='${esc(JSON.stringify({ s: se.number, id: ep.id }))}'>
            ${thumbHTML(ep.still || full.backdrop, ep.title, ep_p ? (ep_p.finished ? 1 : ep_p.position / ep_p.duration) : null)}
            <div class="grow"><b>${ep.number ? ep.number + '. ' : ''}${esc(ep.title)}</b><div class="small muted">${ep.runtime ? fmtTime(ep.runtime * 60) : ''}${fileKeys.has(ep.key) ? ' · Saved' : ''}</div></div>
            ${downloadUrl(ep) ? (fileKeys.has(ep.key) ? `<button class="icon-btn" data-delfile="${esc(ep.key)}" aria-label="Remove download">${icon.trash}</button>` : `<button class="icon-btn" data-download="${esc(ep.key)}" aria-label="Save offline">${icon.down}</button>`) : ''}
          </div>`;
        }).join('')}`).join('')}</div>` : ''}
      </div></div>`;
    bindView(sheet);
    $$('.stars button', sheet).forEach(b => b.addEventListener('click', async () => {
      await rate(full, Number(b.dataset.v));
      draw();
    }));
    const ef = $('#editLocal', sheet);
    if (ef) ef.addEventListener('submit', async e => {
      e.preventDefault();
      let upd = { ...full, title: ef.title.value.trim() || full.title, year: Number(ef.year.value) || null };
      if (await tmdb.hasTmdb()) { try { const m = await tmdb.match(upd.title, upd.year); if (m) upd = { ...upd, ...m, key: full.key, kind: 'local' }; else toast('No TMDB match'); } catch (err) { toast(err.message); } }
      await db.put('titles', full.key, upd); full = upd; draw(); route();
    });
  };
  sheet.hidden = false;
  sheet.onclick = e => { if (e.target === sheet || e.target.closest('[data-close]')) { closeSheet(); route(); } };
  await draw();
  if (t.kind === 'source') {
    try { full = await loadDetails(t); currentDetails.set(full.key, full); await draw(); }
    catch (e) { toast(e.message); }
  }
}
const currentDetails = new Map(); // key -> full details (with streams)
function closeSheet() { const sh = $('#sheet'); sh.hidden = true; sh.innerHTML = ''; }

function starsHTML(v) {
  return `<div class="stars" role="radiogroup" aria-label="Rating">${[1, 2, 3, 4, 5].map(i => `<button type="button" data-v="${i}" class="${i <= v ? 'on' : ''}" aria-label="${i} star${i > 1 ? 's' : ''}">${icon.star}</button>`).join('')}</div>`;
}

async function rate(t, v) {
  const norm = normTitle(t.title, t.year);
  const { streams, subtitles, download, seasons, ...meta } = t;
  await db.put('ratings', norm, { norm, title: t.title, year: t.year, rating: v, at: Date.now(), source: 'app', meta });
  const h = await db.get('history', norm);
  if (!h) await db.put('history', norm, { norm, title: t.title, year: t.year, at: Date.now(), source: 'app', meta });
  toast(`Rated ${v} star${v > 1 ? 's' : ''}`);
}

/* ---------- playback ---------- */
let playing = null; // { key, parentKey, url, label }
async function findPlayable(key, parentKey) {
  const parent = (await db.get('titles', parentKey)) || (await db.get('titles', key));
  const file = await db.get('files', key);
  const playable = { key, parentKey, parent, label: parent ? parent.title : 'Video', still: null };
  if (file && file.blob) {
    playable.url = URL.createObjectURL(file.blob); objectUrls.push(playable.url);
    if (file.label) playable.label = file.label;
    return playable;
  }
  if (!parent || parent.kind !== 'source') return null;
  let full = currentDetails.get(parent.key);
  if (!full) { full = await loadDetails(parent); currentDetails.set(parent.key, full); }
  let target = full;
  if (key !== parent.key) {
    for (const se of full.seasons || []) for (const ep of se.episodes) if (ep.key === key) { target = ep; playable.label = `${full.title} · S${se.number}${ep.number ? ' E' + ep.number : ''} ${ep.title}`; playable.still = ep.still; }
  }
  const st = pickStream(target.streams || []);
  if (!st) throw new Error('This device can\'t play any of this title\'s streams. Add an MP4 stream on your site.');
  playable.url = st.url;
  playable.subtitles = target.subtitles || [];
  return playable;
}

async function play(key, parentKey) {
  let p;
  try { p = await findPlayable(key, parentKey || key); } catch (e) { toast(e.message); return; }
  if (!p) { toast('This video isn\'t available on this device.'); return; }
  closeSheet();
  const video = $('#video');
  video.innerHTML = '';
  for (const s of p.subtitles || []) {
    const tr = document.createElement('track');
    Object.assign(tr, { kind: 'subtitles', src: s.url, srclang: s.lang, label: s.label });
    video.appendChild(tr);
  }
  video.src = p.url;
  const prog = await db.get('progress', key);
  $('#playerTitle').textContent = p.label;
  $('#player').hidden = false;
  playing = { ...p, lastSave: 0 };
  video.onloadedmetadata = () => { if (prog && !prog.finished && prog.position > 5 && prog.position < video.duration - 10) video.currentTime = prog.position; };
  video.play().catch(() => {});
}

async function saveProgress(final) {
  if (!playing) return;
  const v = $('#video');
  if (!v.duration || !isFinite(v.duration)) return;
  const finished = v.currentTime / v.duration > 0.92;
  await db.put('progress', playing.key, {
    position: v.currentTime, duration: v.duration, updatedAt: Date.now(), finished,
    parentKey: playing.parentKey, label: playing.label !== (playing.parent && playing.parent.title) ? playing.label : null, still: playing.still,
  });
  if (finished && final && playing.parent) {
    const t = playing.parent;
    const norm = normTitle(t.title, t.year);
    const h = await db.get('history', norm);
    const { streams, subtitles, download, seasons, ...meta } = t;
    await db.put('history', norm, { ...(h || {}), norm, title: t.title, year: t.year, at: Date.now(), source: 'app', finished: true, meta, plays: ((h && h.plays) || 0) + 1 });
  }
  return finished;
}

$('#video').addEventListener('timeupdate', () => {
  if (playing && Date.now() - playing.lastSave > 5000) { playing.lastSave = Date.now(); saveProgress(false); }
});
$('#video').addEventListener('ended', () => closePlayer(true));
$('#closePlayer').addEventListener('click', () => closePlayer(false));

async function closePlayer() {
  const v = $('#video');
  v.pause();
  const finished = await saveProgress(true);
  const parent = playing && playing.parent;
  $('#player').hidden = true;
  v.removeAttribute('src'); v.load();
  playing = null;
  while (objectUrls.length) URL.revokeObjectURL(objectUrls.pop());
  if (finished && parent) {
    const existing = await db.get('ratings', normTitle(parent.title, parent.year));
    if (!existing) askRating(parent); else route();
  } else route();
}

function askRating(t) {
  const sheet = $('#sheet');
  sheet.innerHTML = `<div class="sheet-card"><div class="rate-box">
    <div class="small muted">You finished</div><h2>${esc(t.title)}</h2>
    <p class="muted small">How was it? Ratings shape your recommendations.</p>
    ${starsHTML(0)}
    <button class="btn ghost small" data-close style="margin-top:12px">Not now</button></div></div>`;
  sheet.hidden = false;
  sheet.onclick = e => { if (e.target === sheet || e.target.closest('[data-close]')) { closeSheet(); route(); } };
  $$('.stars button', sheet).forEach(b => b.addEventListener('click', async () => { await rate(t, Number(b.dataset.v)); closeSheet(); route(); }));
}

/* ---------- offline downloads from sources ---------- */
async function download(key) {
  // Find the parent and the download URL from the details already loaded.
  const titles = await db.all('titles');
  let parentKey = key, target = null, label = null;
  for (const [, t] of titles) {
    if (t.kind !== 'source') continue;
    const full = currentDetails.get(t.key);
    if (!full) continue;
    if (full.key === key) { target = full; label = full.title; break; }
    for (const se of full.seasons || []) for (const ep of se.episodes) if (ep.key === key) { target = ep; parentKey = full.key; label = `${full.title} · S${se.number} E${ep.number || ''} ${ep.title}`; }
    if (target) break;
  }
  const url = target && downloadUrl(target);
  if (!url) { toast('This title has no downloadable MP4.'); return; }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  const bar = $('#dlProg'); if (bar) bar.hidden = false;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Download failed (${res.status})`);
    const total = Number(res.headers.get('Content-Length')) || (target.download && target.download.size) || 0;
    const reader = res.body.getReader();
    const chunks = []; let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value); got += value.length;
      if (bar && total) $('i', bar).style.width = (got / total * 100).toFixed(1) + '%';
    }
    const blob = new Blob(chunks, { type: 'video/mp4' });
    await db.put('files', key, { blob, name: label, label, size: blob.size, parentKey, addedAt: Date.now() });
    const t = await db.get('titles', parentKey);
    if (t && key === parentKey) await db.put('titles', parentKey, { ...t, downloaded: true });
    toast('Saved for offline');
  } catch (e) {
    toast(e.message === 'Failed to fetch' ? 'Download blocked. The site needs CORS on video files.' : e.message);
  }
  if (!$('#sheet').hidden) openDetails(parentKey);
}

/* ---------- event binding ---------- */
function bindView(root) {
  $$('[data-open]', root).forEach(el => el.addEventListener('click', e => { e.stopPropagation(); openDetails(el.dataset.open); }));
  $$('[data-play]', root).forEach(el => el.addEventListener('click', e => { e.stopPropagation(); play(el.dataset.play, el.dataset.parent); }));
  $$('[data-download]', root).forEach(el => el.addEventListener('click', e => { e.stopPropagation(); download(el.dataset.download); }));
  $$('[data-delfile]', root).forEach(el => el.addEventListener('click', async e => {
    e.stopPropagation();
    const k = el.dataset.delfile;
    const f = await db.get('files', k);
    await db.del('files', k);
    const t = await db.get('titles', (f && f.parentKey) || k);
    if (t && t.key === k) await db.put('titles', k, { ...t, downloaded: false });
    toast('Download removed');
    if (!$('#sheet').hidden && t) openDetails(t.key); else route();
  }));
  $$('[data-dellocal]', root).forEach(el => el.addEventListener('click', async e => {
    e.stopPropagation();
    if (!confirm('Delete this video from the app?')) return;
    const k = el.dataset.dellocal;
    await db.del('files', k); await db.del('titles', k); await db.del('progress', k);
    closeSheet(); toast('Deleted'); route();
  }));
  $$('[data-refresh]', root).forEach(el => el.addEventListener('click', async () => { await refreshSource(el.dataset.refresh); route(); }));
  $$('[data-delsource]', root).forEach(el => el.addEventListener('click', async () => {
    if (!confirm('Remove this source? Saved downloads from it stay in your Library.')) return;
    const id = el.dataset.delsource;
    for (const [k, t] of await db.all('titles')) if (t.sourceId === id) await db.del('titles', k);
    await db.del('sources', id); toast('Source removed'); route();
  }));

  const add = $('#addFiles', root); if (add) add.addEventListener('change', () => addFiles(add.files));
  const as = $('#addSource', root); if (as) as.addEventListener('submit', e => { e.preventDefault(); connectSource(as); });
  const sf = $('#searchForm', root);
  if (sf) {
    let timer;
    sf.addEventListener('submit', e => e.preventDefault());
    sf.q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => runSearch(sf.q.value), 250); });
    if (sf.q.value) runSearch(sf.q.value);
  }
  const tf = $('#tmdbForm', root);
  if (tf) tf.addEventListener('submit', async e => { e.preventDefault(); await setSetting('tmdbKey', tf.key.value.trim()); toast('Saved'); route(); });
  const enrich = $('#enrichBtn', root); if (enrich) enrich.addEventListener('click', enrichHistory);
  const cand = $('#candBtn', root); if (cand) cand.addEventListener('click', refreshCandidates);
  const trf = $('#traktForm', root);
  if (trf) trf.addEventListener('submit', async e => {
    e.preventDefault();
    const user = trf.user.value.trim(), clientId = trf.clientId.value.trim();
    if (!user || !clientId) { toast('Enter a username and Client ID'); return; }
    await setSetting('trakt', { user, clientId });
    const msg = $('#importMsg');
    try { const n = await importTrakt(user, clientId, m => { msg.textContent = m; }); msg.textContent = `Imported ${n.history} titles and ${n.ratings} ratings from Trakt.`; }
    catch (err) { msg.textContent = err.message === 'Failed to fetch' ? 'Couldn\'t reach Trakt.' : err.message; }
  });
  const csv = $('#csvFiles', root);
  if (csv) csv.addEventListener('change', async () => {
    const msg = $('#importMsg');
    try { const n = await importFiles(csv.files); msg.textContent = `Imported ${n.history} titles and ${n.ratings} ratings (${[...new Set(n.kinds)].join(', ')}).`; }
    catch (err) { msg.textContent = 'Import failed: ' + err.message; }
  });
  const sa = $('#saveApps', root);
  if (sa) sa.addEventListener('click', async () => {
    const apps = $('#appsText').value.split('\n').map(l => l.split('|').map(x => x.trim())).filter(p => p[0] && p[1])
      .map(([name, url, color]) => ({ name, url: /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : 'https://' + url, color: color || '#333' }));
    await setSetting('apps', apps); toast('Shortcuts saved');
  });
  const ra = $('#resetApps', root); if (ra) ra.addEventListener('click', async () => { await setSetting('apps', DEFAULT_APPS); route(); });
  const ex = $('#exportBtn', root); if (ex) ex.addEventListener('click', exportBackup);
  const rf = $('#restoreFile', root); if (rf) rf.addEventListener('change', () => restoreBackup(rf.files[0]));
}

/* ---------- TMDB jobs ---------- */
async function enrichHistory() {
  const msg = $('#tmdbMsg');
  const entries = [...(await db.all('history')), ...(await db.all('ratings'))];
  const todo = new Map();
  for (const [n, e] of entries) if (!e.meta && !todo.has(n)) todo.set(n, e);
  let i = 0, matched = 0;
  for (const [n, e] of todo) {
    i++; msg.textContent = `Matching ${i} of ${todo.size}…`;
    try {
      const m = e.tmdbId ? await tmdb.details(e.tmdbId, e.tmdbType || 'movie') : await tmdb.match(e.title, e.year, e.type === 'series' ? 'tv' : null);
      if (m) {
        matched++;
        for (const store of ['history', 'ratings']) { const x = await db.get(store, n); if (x) await db.put(store, n, { ...x, meta: m }); }
      }
    } catch (err) { msg.textContent = err.message; return; }
  }
  msg.textContent = `Matched ${matched} of ${todo.size} titles.`;
}

async function refreshCandidates() {
  const msg = $('#tmdbMsg');
  msg.textContent = 'Looking for films you might like…';
  const s = await loadState();
  const { signals } = await signalsAndMeta(s);
  const liked = signals.filter(x => x.meta && x.meta.tmdbId && (x.rating == null ? x.finished : x.rating >= 4))
    .sort((a, b) => (b.rating || 3.5) - (a.rating || 3.5)).map(x => x.meta);
  const { profile } = recommend([], signals);
  const genres = topTastes(profile, 20).filter(t => t.kind === 'g').map(t => t.name).slice(0, 2);
  try {
    const c = await tmdb.candidates(liked, genres);
    await db.put('meta', 'tmdbCandidates', c);
    msg.textContent = `Found ${c.length} candidates. Check Home.`;
  } catch (err) { msg.textContent = err.message; }
}

/* ---------- backup ---------- */
async function exportBackup() {
  const data = { app: 'mp4home', version: 1, exportedAt: new Date().toISOString() };
  for (const s of ['progress', 'ratings', 'history', 'sources', 'settings']) data[s] = await db.all(s);
  data.titles = (await db.all('titles')).filter(([, t]) => t.kind === 'local');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
  a.download = `mp4-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
}
async function restoreBackup(file) {
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'mp4home') throw new Error('Not an MP4 backup');
    for (const s of ['progress', 'ratings', 'history', 'sources', 'settings']) if (Array.isArray(data[s])) await db.putMany(s, data[s]);
    for (const src of await db.values('sources')) await refreshSource(src.id, true);
    toast('Restored'); route();
  } catch (e) { toast(e.message); }
}

/* ---------- start ---------- */
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
route();
// Refresh sources in the background on launch, at most every 10 minutes.
(async () => {
  let changed = false;
  for (const src of await db.values('sources')) if (Date.now() - (src.lastSync || 0) > 6e5) { await refreshSource(src.id, true); changed = true; }
  if (changed && $('#sheet').hidden && $('#player').hidden) route();
})();
