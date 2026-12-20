#!/usr/bin/env node
// Mock MP4 source: a working example of docs/SOURCE_API.md. No dependencies.
//
//   node mock-source/server.js                 serve on http://localhost:8787
//   PORT=9000 node mock-source/server.js       another port
//   MOCK_TOKEN=secret node mock-source/server.js   require "Authorization: Bearer secret"
//   node mock-source/server.js --export out/   write the same API as static files
//
// Run ./mock-source/make-media.sh once first to create the sample videos.
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'data.json'), 'utf8'));
const TOKEN = process.env.MOCK_TOKEN || '';
const byId = new Map(data.titles.map(t => [t.id, t]));

/* ---------- API documents (all links relative, as the spec allows) ---------- */
function manifest() {
  return {
    mp4source: 1,
    name: data.name,
    description: data.description,
    logo: 'logo.svg',
    accent: data.accent,
    catalog: 'catalog.json',
    search: 'search.json?q={query}',
    auth: TOKEN ? { type: 'token', hint: 'Demo token is whatever MOCK_TOKEN was set to' } : { type: 'none' },
  };
}
function summary(t) {
  return {
    id: t.id, type: t.type, title: t.title, year: t.year,
    poster: `posters/${t.id}.svg`, backdrop: `backdrops/${t.id}.svg`,
    overview: t.overview, genres: t.genres, runtime: t.runtime,
    details: `titles/${t.id}.json`,
  };
}
function catalog(items = data.titles) {
  return { updated: new Date().toISOString(), rows: data.rows, items: items.map(summary) };
}
function details(t) {
  const base = {
    id: t.id, type: t.type, title: t.title, year: t.year, overview: t.overview,
    poster: `../posters/${t.id}.svg`, backdrop: `../backdrops/${t.id}.svg`,
    runtime: t.runtime, contentRating: t.contentRating, genres: t.genres,
    cast: t.cast, directors: t.directors, keywords: t.keywords, tmdbId: null,
  };
  if (t.type === 'series') {
    base.seasons = t.seasons.map(s => ({
      number: s.number, title: s.title,
      episodes: s.episodes.map(e => ({
        ...e, still: `../backdrops/${t.id}.svg`,
        streams: [{ url: `../media/${e.id}.mp4`, type: 'mp4', quality: '360p' }],
      })),
    }));
  } else {
    base.streams = [{ url: `../media/${t.id}.mp4`, type: 'mp4', quality: '360p' }];
    if (t.hls) base.streams.push({ url: `../media/${t.id}/master.m3u8`, type: 'hls', quality: 'auto' });
    if (fs.existsSync(path.join(ROOT, 'subs', `${t.id}.en.vtt`))) base.subtitles = [{ url: `../subs/${t.id}.en.vtt`, lang: 'en', label: 'English' }];
    base.download = { url: `../media/${t.id}.mp4`, size: fileSize(`media/${t.id}.mp4`) };
  }
  return base;
}
function search(q) {
  q = q.toLowerCase();
  return catalog(data.titles.filter(t => [t.title, ...t.genres, ...t.cast].some(x => x.toLowerCase().includes(q))));
}
const fileSize = rel => { try { return fs.statSync(path.join(ROOT, rel)).size; } catch { return null; } };

/* ---------- generated artwork ---------- */
const escXml = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function art(t, w, h, withText = true) {
  const words = t.title.split(' ');
  const lines = []; let line = '';
  for (const wd of words) { if ((line + ' ' + wd).trim().length > 12) { lines.push(line.trim()); line = wd; } else line += ' ' + wd; }
  lines.push(line.trim());
  const fs_ = w > h ? 64 : 52;
  const text = lines.map((l, i) => `<text x="36" y="${h - 50 - (lines.length - 1 - i) * fs_ * 1.05}" font-size="${fs_}">${escXml(l)}</text>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${t.hue} 60% 42%)"/><stop offset="1" stop-color="hsl(${(t.hue + 50) % 360} 65% 10%)"/></linearGradient></defs>
<rect width="100%" height="100%" fill="url(#g)"/>
<circle cx="${w * 0.75}" cy="${h * 0.3}" r="${Math.min(w, h) * 0.22}" fill="hsl(${(t.hue + 30) % 360} 80% 70%)" opacity=".35"/>
${withText ? `<g font-family="Helvetica, Arial, sans-serif" font-weight="800" fill="#fff">${text}</g>
<text x="36" y="${h - 22}" font-family="Helvetica, Arial, sans-serif" font-size="20" fill="#fff" opacity=".7">${t.year} · ${escXml(t.genres.join(' / '))}</text>` : ''}
</svg>`;
}
const logo = () => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" rx="28" fill="${data.accent}"/><text x="64" y="80" text-anchor="middle" font-family="Helvetica, Arial" font-weight="800" font-size="44" fill="#fff">CF</text></svg>`;

/* ---------- routing ---------- */
const TYPES = { '.json': 'application/json', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.m3u8': 'application/vnd.apple.mpegurl', '.ts': 'video/mp2t', '.vtt': 'text/vtt' };

// Returns { type, body } or { file } or null.
function resolve(pathname, query) {
  if (pathname === '/' || pathname === '/mp4source.json') return { json: manifest() };
  if (pathname === '/catalog.json') return { json: catalog(), auth: true };
  if (pathname === '/search.json') return { json: search(query.get('q') || ''), auth: true };
  let m;
  if ((m = pathname.match(/^\/titles\/([\w-]+)\.json$/)) && byId.has(m[1])) return { json: details(byId.get(m[1])), auth: true };
  if ((m = pathname.match(/^\/posters\/([\w-]+)\.svg$/)) && byId.has(m[1])) return { svg: art(byId.get(m[1]), 500, 750) };
  if ((m = pathname.match(/^\/backdrops\/([\w-]+)\.svg$/)) && byId.has(m[1])) return { svg: art(byId.get(m[1]), 1280, 720, false) };
  if (pathname === '/logo.svg') return { svg: logo() };
  if (/^\/(media|subs)\//.test(pathname)) {
    const file = path.normalize(path.join(ROOT, pathname));
    if (file.startsWith(ROOT + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) return { file };
  }
  return null;
}

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Range');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
}

function sendFile(req, res, file) {
  const size = fs.statSync(file).size;
  res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
  res.setHeader('Accept-Ranges', 'bytes');
  const range = req.headers.range && req.headers.range.match(/bytes=(\d*)-(\d*)/);
  if (range) {
    let start = range[1] ? Number(range[1]) : size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : size - 1;
    if (start >= size || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
    end = Math.min(end, size - 1);
    res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'Content-Length': size });
  fs.createReadStream(file).pipe(res);
}

function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  const url = new URL(req.url, 'http://x');
  const r = resolve(url.pathname, url.searchParams);
  const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj, null, 2)); };
  if (!r) return json(404, { message: 'Not found' });
  if (r.auth && TOKEN && req.headers.authorization !== `Bearer ${TOKEN}`) return json(401, { message: 'Token required' });
  if (r.json) return json(200, r.json);
  if (r.svg) { res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'max-age=3600' }); return res.end(r.svg); }
  return sendFile(req, res, r.file);
}

/* ---------- static export ---------- */
function exportTo(dir) {
  const w = (rel, content) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content); };
  const m = manifest(); delete m.search; // a static host can't search; the app searches the catalog instead
  w('mp4source.json', JSON.stringify(m, null, 2));
  w('catalog.json', JSON.stringify(catalog(), null, 2));
  w('logo.svg', logo());
  for (const t of data.titles) {
    w(`titles/${t.id}.json`, JSON.stringify(details(t), null, 2));
    w(`posters/${t.id}.svg`, art(t, 500, 750));
    w(`backdrops/${t.id}.svg`, art(t, 1280, 720, false));
  }
  for (const sub of ['media', 'subs']) if (fs.existsSync(path.join(ROOT, sub))) fs.cpSync(path.join(ROOT, sub), path.join(dir, sub), { recursive: true });
  console.log(`Static source written to ${path.resolve(dir)}. Upload that folder to any HTTPS host with CORS enabled.`);
}

if (require.main === module) {
  const i = process.argv.indexOf('--export');
  if (i > -1) exportTo(process.argv[i + 1] || 'mock-export');
  else {
    const port = Number(process.env.PORT) || 8787;
    http.createServer(handler).listen(port, () => console.log(`Mock MP4 source on http://localhost:${port}${TOKEN ? ' (token required)' : ''}`));
  }
}
module.exports = { handler };
