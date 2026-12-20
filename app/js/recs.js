// Recommendations from plain arithmetic: no AI, no server.
//
// 1. Every film you rated or watched becomes a "taste signal" with a weight:
//      5 stars → +1.0, 4 → +0.6, 3 → +0.1, 2 → -0.5, 1 → -1.0,
//      watched but not rated → +0.3 (finished in the app → +0.4).
//    Recent signals count a little more (half-life of one year).
// 2. Each film is broken into features: genres, director(s), top cast,
//    keywords and decade. Each feature kind has an importance:
//      director 2.0, cast 0.8, genre 1.0, keyword 0.6, decade 0.3.
// 3. Your taste profile = sum over signals of weight × importance, per feature.
// 4. A candidate's score = sum of the profile values of its features, divided
//    by the square root of its feature count (so long cast lists don't win),
//    plus a small nudge for TMDB's audience score when known.
// 5. The feature that added most to the score becomes the "Because…" reason.

export const WEIGHTS = { d: 2.0, c: 0.8, g: 1.0, k: 0.6, y: 0.3 };
const STAR_WEIGHT = { 5: 1.0, 4.5: 0.8, 4: 0.6, 3.5: 0.35, 3: 0.1, 2.5: -0.2, 2: -0.5, 1.5: -0.75, 1: -1.0, 0.5: -1.0 };
const YEAR_MS = 365 * 24 * 3600 * 1000;

export const normTitle = (title, year) =>
  `${String(title || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/^(the|a|an) /, '').trim()}|${year || ''}`;

export function features(t) {
  const f = [];
  for (const g of t.genres || []) f.push('g:' + g.toLowerCase());
  for (const d of t.directors || []) f.push('d:' + d.toLowerCase());
  for (const c of (t.cast || []).slice(0, 6)) f.push('c:' + c.toLowerCase());
  for (const k of (t.keywords || []).slice(0, 15)) f.push('k:' + k.toLowerCase());
  if (t.year) f.push('y:' + Math.floor(t.year / 10) * 10);
  return f;
}

function label(feature) {
  const [kind, ...rest] = feature.split(':');
  const v = rest.join(':').replace(/\b\w/g, ch => ch.toUpperCase());
  return { d: `Directed by ${v}`, c: `With ${v}`, g: `Because you like ${v}`, k: `More ${v.toLowerCase()}`, y: `From the ${v}s` }[kind];
}

// signals: [{ norm, meta, rating?, finished?, at }]
export function buildProfile(signals, now = Date.now()) {
  const profile = new Map();
  for (const s of signals) {
    if (!s.meta) continue;
    let w = s.rating != null ? (STAR_WEIGHT[Math.round(s.rating * 2) / 2] ?? 0) : (s.finished ? 0.4 : 0.3);
    if (s.at) w *= 0.5 + 0.5 * Math.pow(0.5, Math.max(0, now - s.at) / YEAR_MS);
    for (const f of features(s.meta)) profile.set(f, (profile.get(f) || 0) + w * WEIGHTS[f[0]]);
  }
  return profile;
}

export function score(candidate, profile) {
  const fs = features(candidate);
  if (!fs.length) return { score: 0, reason: null };
  let total = 0, best = null, bestVal = 0;
  for (const f of fs) {
    const v = profile.get(f) || 0;
    total += v;
    if (v > bestVal) { bestVal = v; best = f; }
  }
  let s = total / Math.sqrt(fs.length);
  if (candidate.voteAverage) s += (candidate.voteAverage - 6.5) * 0.15;
  return { score: s, reason: best ? label(best) : null };
}

// Returns [{ item, score, reason }] best first, skipping anything already watched.
export function recommend(candidates, signals, { limit = 20 } = {}) {
  const profile = buildProfile(signals);
  const seen = new Set(signals.map(s => s.norm));
  const out = [];
  const dedupe = new Set();
  for (const c of candidates) {
    const n = normTitle(c.title, c.year);
    if (seen.has(n) || dedupe.has(n)) continue;
    dedupe.add(n);
    const r = score(c, profile);
    out.push({ item: c, ...r });
  }
  out.sort((a, b) => b.score - a.score);
  return { results: out.slice(0, limit), profile };
}

// Top features of the profile, for the "Your taste" panel.
export function topTastes(profile, n = 8) {
  return [...profile.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, n)
    .map(([f, v]) => ({ feature: f, kind: f[0], name: f.slice(2), value: v }));
}
