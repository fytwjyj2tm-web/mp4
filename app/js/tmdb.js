// TMDB metadata (https://developer.themoviedb.org). Needs your own free API key,
// entered in Settings. Used to fill in genres, cast, director and keywords for
// your files and imported history, and to find recommendation candidates.
import { db, getSetting } from './db.js';

const API = 'https://api.themoviedb.org/3';
export const IMG = 'https://image.tmdb.org/t/p/';

async function key() { return (await getSetting('tmdbKey', '')).trim(); }
export async function hasTmdb() { return !!(await key()); }

async function get(path, params = {}) {
  const k = await key();
  if (!k) throw new Error('Add a TMDB key in Settings first.');
  const url = new URL(API + path);
  for (const [a, b] of Object.entries(params)) if (b != null && b !== '') url.searchParams.set(a, b);
  const headers = { Accept: 'application/json' };
  // v4 "read access tokens" are long JWTs; v3 keys are 32 hex chars.
  if (k.length > 40) headers.Authorization = `Bearer ${k}`; else url.searchParams.set('api_key', k);
  const cacheKey = 'tmdb:' + url.pathname + url.search.replace(/api_key=[^&]+&?/, '');
  const cached = await db.get('meta', cacheKey);
  if (cached && Date.now() - cached.at < 14 * 864e5) return cached.body;
  const res = await fetch(url, { headers });
  if (res.status === 401) throw new Error('TMDB rejected the key.');
  if (res.status === 429) { await new Promise(r => setTimeout(r, 1500)); return get(path, params); }
  if (!res.ok) throw new Error(`TMDB error ${res.status}`);
  const body = await res.json();
  await db.put('meta', cacheKey, { at: Date.now(), body });
  return body;
}

const year = d => (d ? Number(String(d).slice(0, 4)) || null : null);

function toMeta(d, type) {
  const crew = (d.credits && d.credits.crew) || [];
  const kw = d.keywords ? (d.keywords.keywords || d.keywords.results || []) : [];
  return {
    tmdbId: d.id,
    tmdbType: type,
    title: d.title || d.name,
    year: year(d.release_date || d.first_air_date),
    overview: d.overview || '',
    poster: d.poster_path ? IMG + 'w342' + d.poster_path : null,
    backdrop: d.backdrop_path ? IMG + 'w780' + d.backdrop_path : null,
    genres: (d.genres || []).map(g => g.name),
    cast: ((d.credits && d.credits.cast) || []).slice(0, 6).map(c => c.name),
    directors: type === 'tv' ? (d.created_by || []).map(c => c.name) : crew.filter(c => c.job === 'Director').map(c => c.name),
    keywords: kw.slice(0, 15).map(k => k.name),
    runtime: d.runtime || (d.episode_run_time && d.episode_run_time[0]) || null,
    voteAverage: d.vote_average || null,
  };
}

export async function details(id, type = 'movie') {
  const d = await get(`/${type}/${id}`, { append_to_response: 'credits,keywords' });
  return toMeta(d, type);
}

// Find the best TMDB match for a title (and year if known).
export async function match(title, yr, type) {
  const kinds = type ? [type] : ['movie', 'tv'];
  for (const kind of kinds) {
    const r = await get(`/search/${kind}`, { query: title, [kind === 'movie' ? 'year' : 'first_air_date_year']: yr || '' });
    let hit = (r.results || [])[0];
    if (!hit && yr) {
      const r2 = await get(`/search/${kind}`, { query: title });
      hit = (r2.results || [])[0];
    }
    if (hit) return details(hit.id, kind);
  }
  return null;
}

// Recommendation candidates: TMDB's "recommendations" for your favourite films
// plus a "discover" by your top genres. The app's own scoring ranks them.
export async function candidates(seeds, topGenres) {
  const out = [];
  for (const s of seeds.slice(0, 8)) {
    try {
      const r = await get(`/${s.tmdbType || 'movie'}/${s.tmdbId}/recommendations`);
      for (const x of (r.results || []).slice(0, 12)) out.push({ id: x.id, type: x.media_type === 'tv' ? 'tv' : (s.tmdbType || 'movie') });
    } catch { /* skip */ }
  }
  if (topGenres.length) {
    try {
      const g = await get('/genre/movie/list');
      const ids = topGenres.map(n => (g.genres || []).find(x => x.name.toLowerCase() === n)).filter(Boolean).map(x => x.id).slice(0, 2);
      if (ids.length) {
        const r = await get('/discover/movie', { with_genres: ids.join(','), sort_by: 'vote_count.desc', 'vote_average.gte': 6.5 });
        for (const x of (r.results || []).slice(0, 20)) out.push({ id: x.id, type: 'movie' });
      }
    } catch { /* skip */ }
  }
  const unique = [...new Map(out.map(o => [o.type + o.id, o])).values()].slice(0, 60);
  const metas = [];
  for (const c of unique) {
    try { metas.push({ ...(await details(c.id, c.type)), key: `tmdb:${c.type}:${c.id}`, kind: 'tmdb', type: c.type === 'tv' ? 'series' : 'movie' }); } catch { /* skip */ }
  }
  return metas;
}
