#!/usr/bin/env node
// Local preview: the app on http://localhost:8080 and the mock source on http://localhost:8787.
//   node dev.js
const http = require('http');
const fs = require('fs');
const path = require('path');
const { handler: mockSource } = require('./mock-source/server.js');

const APP = path.join(__dirname, 'app');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };

http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const file = path.normalize(path.join(APP, p));
  if (!file.startsWith(APP) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}).listen(8080, () => console.log('App:         http://localhost:8080'));

http.createServer(mockSource).listen(8787, () => console.log('Mock source: http://localhost:8787  (paste this into Sources)'));
