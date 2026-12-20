// Client for the MP4 Source API v1 (see docs/SOURCE_API.md).
// It only talks to the endpoints the spec defines: manifest, catalog, details, search.
import { db } from './db.js';

export class SourceError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

export function manifestUrl(input) {
  let s = (input || '').trim();
  if (!s) throw new SourceError('Paste your site\'s address.', 'empty');
  if (!/^https?:\/\//i.test(s)) s = (/^(localhost|127\.|\[::1\])/.test(s) ? 'http://' : 'https://') + s;
  let u;
  try { u = new URL(s); } catch { throw new SourceError('That isn\'t a valid web address.', 'url'); }
  if (/\.json$/i.test(u.pathname)) return u.href;
  if (!u.pathname.endsWith('/')) u.pathname += '/';
  return new URL('mp4source.json', u).href;
}

const abs = (url, base) => (url ? new URL(url, base).href : null);

async function getJSON(url, token) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  let res;
  try {
    res = await fetch(url, { headers, cache: 'no-cache' });
  } catch {
    throw new SourceError('Couldn\'t reach the site. Check the address, HTTPS and CORS.', 'network');
  }
  if (res.status === 401 || res.status === 403) throw new SourceError('This source needs a valid token.', 'auth');
  let body = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) throw new SourceError((body && body.message) || `The site answered ${res.status}.`, 'http');
  if (!body || typeof body !== 'object') throw new SourceError('That address doesn\'t look like an MP4 source.', 'format');
  return body;
}

export async function fetchManifest(input, token) {
  const url = manifestUrl(input);
  let m;
  try { m = await getJSON(url, token); } catch (e) {
    if (e.code === 'http' || e.code === 'format') throw new SourceError('That address doesn\'t look like an MP4 source.', 'format');
    throw e;
  }
  if (m.mp4source === undefined || !m.name || !m.catalog) throw new SourceError('That address doesn\'t look like an MP4 source.', 'format');
  if (m.mp4source !== 1) throw new SourceError('This source needs a newer version of the app.', 'version');
  return {
    url,
    name: String(m.name),
    description: m.description || '',
    logo: abs(m.logo, url),
    accent: /^#[0-9a-f]{3,8}$/i.test(m.accent || '') ? m.accent : null,
    catalog: abs(m.catalog, url),
    search: m.search ? new URL(m.search.replace('{query}', '__Q__'), url).href : null,
    auth: (m.auth && m.auth.type === 'token') ? { type: 'token', hint: m.auth.hint || '' } : { type: 'none' },
  };
}

function normItem(it, base, source) {
  if (!it || !it.id || !it.title) return null;
  return {
    key: `src:${source.id}:${it.id}`,
    kind: 'source',
    sourceId: source.id,
    sourceItemId: String(it.id),
    type: it.type === 'series' ? 'series' : 'movie',
    title: String(it.title),
    year: Number(it.year) || null,
    poster: abs(it.poster, base),
    backdrop: abs(it.backdrop, base),
    overview: it.overview || '',
    genres: Array.isArray(it.genres) ? it.genres.map(String) : [],
    cast: Array.isArray(it.cast) ? it.cast.map(String) : [],
    directors: Array.isArray(it.directors) ? it.directors.map(String) : [],
    keywords: Array.isArray(it.keywords) ? it.keywords.map(String) : [],
    runtime: Number(it.runtime) || null,
    tmdbId: it.tmdbId || null,
    details: abs(it.details, base),
  };
}

async function readCatalog(firstUrl, source) {
  const items = [];
  let rows = [];
  let url = firstUrl;
  for (let page = 0; url && page < 50; page++) {
    const c = await getJSON(url, source.token);
    if (!Array.isArray(c.items)) throw new SourceError('The catalog has no items list.', 'format');
    for (const it of c.items) { const n = normItem(it, url, source); if (n) items.push(n); }
    if (page === 0 && Array.isArray(c.rows)) rows = c.rows.filter(r => r && r.title && Array.isArray(r.items)).map(r => ({ title: String(r.title), items: r.items.map(String) }));
    url = c.next ? abs(c.next, url) : null;
  }
  return { items, rows };
}

// Add or refresh a source. Saves its catalog so it keeps working offline.
export async function syncSource(source) {
  const manifest = await fetchManifest(source.url, source.token);
  const { items, rows } = await readCatalog(manifest.catalog, source);
  const saved = { ...source, manifest, rows, lastSync: Date.now(), offline: false, error: null };
  await db.put('sources', source.id, saved);
  // Replace this source's titles, keeping richer details already fetched.
  const existing = new Map((await db.all('titles')).filter(([, t]) => t.sourceId === source.id));
  const keep = new Set(items.map(i => i.key));
  for (const k of existing.keys()) if (!keep.has(k)) await db.del('titles', k);
  await db.putMany('titles', items.map(i => {
    const old = existing.get(i.key);
    const merged = old ? { ...old, ...i, cast: i.cast.length ? i.cast : old.cast, directors: i.directors.length ? i.directors : old.directors, keywords: i.keywords.length ? i.keywords : old.keywords } : i;
    return [i.key, merged];
  }));
  return saved;
}

export async function loadDetails(title) {
  const source = await db.get('sources', title.sourceId);
  if (!source) throw new SourceError('This source was removed.', 'gone');
  const d = await getJSON(title.details, source.token);
  const base = title.details;
  const streams = list => (Array.isArray(list) ? list : [])
    .filter(s => s && s.url)
    .map(s => ({ url: abs(s.url, base), type: s.type === 'hls' ? 'hls' : 'mp4', quality: s.quality || '' }));
  const subs = list => (Array.isArray(list) ? list : [])
    .filter(s => s && s.url)
    .map(s => ({ url: abs(s.url, base), lang: s.lang || 'en', label: s.label || s.lang || 'Subtitles' }));
  const dl = x => (x && x.url ? { url: abs(x.url, base), size: Number(x.size) || null } : null);
  const full = {
    ...title,
    ...(normItem({ ...d, details: title.details }, base, source) || {}),
    contentRating: d.contentRating || '',
    streams: streams(d.streams),
    subtitles: subs(d.subtitles),
    download: dl(d.download),
    seasons: Array.isArray(d.seasons) ? d.seasons.map(s => ({
      number: Number(s.number) || 1,
      title: s.title || `Season ${s.number}`,
      episodes: (s.episodes || []).filter(e => e && e.id).map(e => ({
        key: `src:${source.id}:${e.id}`,
        id: String(e.id),
        number: Number(e.number) || null,
        title: e.title || `Episode ${e.number}`,
        overview: e.overview || '',
        runtime: Number(e.runtime) || null,
        still: abs(e.still, base),
        streams: streams(e.streams),
        subtitles: subs(e.subtitles),
        download: dl(e.download),
      })),
    })) : [],
  };
  // Remember metadata (cast, keywords...) for recommendations.
  const { streams: _s, subtitles: _t, download: _d, seasons: _x, ...meta } = full;
  await db.put('titles', title.key, { ...title, ...meta });
  return full;
}

export async function searchSource(source, query) {
  if (!source.manifest.search) return null;
  const url = source.manifest.search.replace('__Q__', encodeURIComponent(query));
  const { items } = await readCatalog(url, source);
  return items;
}

// Pick the first stream this device can play.
export function pickStream(streams) {
  const v = document.createElement('video');
  const hlsOk = !!v.canPlayType('application/vnd.apple.mpegurl');
  return streams.find(s => s.type === 'mp4' || hlsOk) || null;
}

export function downloadUrl(item) {
  if (item.download) return item.download.url;
  const mp4 = (item.streams || []).find(s => s.type === 'mp4');
  return mp4 ? mp4.url : null;
}
