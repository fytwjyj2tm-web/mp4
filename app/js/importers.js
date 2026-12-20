// Watch-history import: Trakt (API), Letterboxd (export CSV), Netflix (CSV),
// and any CSV with title/year/rating/date columns.
import { db } from './db.js';
import { normTitle } from './recs.js';

export function parseCSV(text) {
  const rows = [];
  let row = [], field = '', q = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(c => c !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some(c => c !== '')) rows.push(row);
  if (!rows.length) return [];
  const head = rows[0].map(h => h.trim().toLowerCase());
  return rows.slice(1).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] || '').trim()])));
}

const time = s => { const t = Date.parse(s); return Number.isNaN(t) ? null : t; };

// Netflix series rows look like "Show: Season 2: Episode Name".
function netflixTitle(t) {
  const parts = t.split(': ');
  if (parts.length >= 2 && /season|series|part|volume|chapter|episode|collection/i.test(parts.slice(1).join(' '))) return { title: parts[0], type: 'series' };
  return { title: t, type: null };
}

// Turns CSV rows into { history, ratings } using whichever columns exist.
export function rowsToEntries(rows) {
  if (!rows.length) return { history: [], ratings: [], kind: 'empty' };
  const cols = Object.keys(rows[0]);
  const has = c => cols.includes(c);
  let kind = 'csv';
  if (has('letterboxd uri')) kind = 'letterboxd';
  else if (has('profile name') && has('start time')) kind = 'netflix';
  else if (cols.length === 2 && has('title') && has('date')) kind = 'netflix';
  const history = [], ratings = [];
  for (const r of rows) {
    let title = r.name || r.title || r['movie'] || r['film'] || '';
    if (!title) continue;
    let type = null;
    if (kind === 'netflix') {
      if (r['supplemental video type']) continue; // trailers and teasers
      ({ title, type } = netflixTitle(title));
    }
    const year = Number(r.year) || null;
    const at = time(r['watched date'] || r['start time'] || r.date || r['watched at'] || r.watched_at) || null;
    const source = kind;
    const ratingRaw = r.rating || r['your rating'] || r.stars;
    // Letterboxd uses 0.5–5, many others use 1–10.
    let rating = ratingRaw ? Number(ratingRaw) : null;
    if (rating != null && !Number.isNaN(rating) && rating > 0) {
      if (rating > 5) rating = Math.round(rating) / 2;
      ratings.push({ norm: normTitle(title, year), title, year, rating, at, source });
    }
    history.push({ norm: normTitle(title, year), title, year, at, source, type });
  }
  return { history, ratings, kind };
}

export async function saveEntries({ history, ratings }) {
  const existingH = new Map(await db.all('history'));
  const existingR = new Map(await db.all('ratings'));
  const h = new Map();
  for (const e of history) {
    const prev = h.get(e.norm) || existingH.get(e.norm);
    h.set(e.norm, prev ? { ...prev, at: Math.max(prev.at || 0, e.at || 0) || null, plays: (prev.plays || 1) + 1 } : { ...e, plays: 1 });
  }
  const r = new Map();
  for (const e of ratings) {
    const prev = r.get(e.norm) || existingR.get(e.norm);
    // keep the newest rating
    if (!prev || (e.at || 0) >= (prev.at || 0)) r.set(e.norm, { ...(prev || {}), ...e });
  }
  await db.putMany('history', [...h]);
  await db.putMany('ratings', [...r]);
  return { history: h.size, ratings: r.size };
}

export async function importFiles(files) {
  let total = { history: 0, ratings: 0 }; const kinds = [];
  for (const f of files) {
    const text = await f.text();
    const entries = rowsToEntries(parseCSV(text));
    kinds.push(entries.kind);
    const n = await saveEntries(entries);
    total.history += n.history; total.ratings += n.ratings;
  }
  return { ...total, kinds };
}

// Trakt: needs a Trakt "Client ID" (free, from trakt.tv/oauth/applications)
// and a public profile. Reads history and ratings; never writes.
export async function importTrakt(username, clientId, onProgress = () => {}) {
  const headers = { 'Content-Type': 'application/json', 'trakt-api-version': '2', 'trakt-api-key': clientId.trim() };
  const base = `https://api.trakt.tv/users/${encodeURIComponent(username.trim())}`;
  const get = async path => {
    const res = await fetch(base + path, { headers });
    if (res.status === 401 || res.status === 403) throw new Error('Trakt refused. Check the Client ID and that the profile is public.');
    if (res.status === 404) throw new Error('Trakt user not found.');
    if (!res.ok) throw new Error(`Trakt error ${res.status}`);
    return { body: await res.json(), pages: Number(res.headers.get('X-Pagination-Page-Count')) || 1 };
  };
  const history = [], ratings = [];
  for (let page = 1, pages = 1; page <= pages && page <= 40; page++) {
    const r = await get(`/history?limit=100&page=${page}`);
    pages = r.pages;
    onProgress(`History page ${page} of ${pages}`);
    for (const x of r.body) {
      const m = x.movie || x.show;
      if (!m) continue;
      history.push({ norm: normTitle(m.title, m.year), title: m.title, year: m.year, at: time(x.watched_at), source: 'trakt', type: x.movie ? 'movie' : 'series', tmdbId: m.ids && m.ids.tmdb, tmdbType: x.movie ? 'movie' : 'tv' });
    }
  }
  for (const kind of ['movies', 'shows']) {
    const r = await get(`/ratings/${kind}`);
    for (const x of r.body) {
      const m = x.movie || x.show;
      if (!m) continue;
      ratings.push({ norm: normTitle(m.title, m.year), title: m.title, year: m.year, rating: x.rating / 2, at: time(x.rated_at), source: 'trakt', tmdbId: m.ids && m.ids.tmdb, tmdbType: x.movie ? 'movie' : 'tv' });
      history.push({ norm: normTitle(m.title, m.year), title: m.title, year: m.year, at: time(x.rated_at), source: 'trakt', type: x.movie ? 'movie' : 'series', tmdbId: m.ids && m.ids.tmdb, tmdbType: x.movie ? 'movie' : 'tv' });
    }
  }
  return saveEntries({ history, ratings });
}
