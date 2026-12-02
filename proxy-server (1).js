// proxy-server.js — Peliculon CORS proxy para archive.org
// Node.js 18+  |  Express 4  |  sigue redirects manualmente
'use strict';

const express = require('express');
const https   = require('https');
const http    = require('http');
const { URL } = require('url');

const app  = express();
const PORT = process.env.PORT || 3000;

const ALLOWED = /(?:^|\.)archive\.org$/i;

const CORS = {
  'Access-Control-Allow-Origin':   '*',
  'Access-Control-Allow-Methods':  'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers':  'Range, Content-Type',
  'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges, Content-Type',
  'Access-Control-Max-Age':        '86400',
};

const PASS = new Set([
  'content-type','content-length','content-range',
  'accept-ranges','last-modified','etag','cache-control',
]);

app.options('*', (_, res) => res.set(CORS).status(204).end());
app.get('/health', (_, res) => res.json({ ok: true }));

function fetch(targetUrl, rangeHeader, redirectsLeft, res) {
  let parsed;
  try { parsed = new URL(targetUrl); } 
  catch { return res.set(CORS).status(400).json({ error: 'URL inválida' }); }

  const proto = parsed.protocol === 'https:' ? https : http;
  const headers = {
    'User-Agent':      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    'Referer':         'https://archive.org/',
    'Accept':          '*/*',
    'Accept-Encoding': 'identity',
  };
  if (rangeHeader) headers['Range'] = rangeHeader;

  const req = proto.request(
    { hostname: parsed.hostname, port: parsed.port || (parsed.protocol==='https:'?443:80),
      path: parsed.pathname + parsed.search, method: 'GET', headers, timeout: 30000 },
    (up) => {
      const status = up.statusCode;

      // Seguir redirect (301/302/303/307/308) — clave para archive.org → CDN
      if ([301,302,303,307,308].includes(status) && up.headers.location && redirectsLeft > 0) {
        up.resume(); // consumir body para liberar socket
        const next = new URL(up.headers.location, targetUrl).href;
        return fetch(next, rangeHeader, redirectsLeft - 1, res);
      }

      const out = { ...CORS };
      for (const [k,v] of Object.entries(up.headers)) {
        if (PASS.has(k.toLowerCase())) out[k] = v;
      }
      res.writeHead(status, out);
      up.pipe(res, { end: true });
    }
  );

  req.on('timeout', () => { req.destroy(); if (!res.headersSent) res.set(CORS).status(504).json({ error: 'Timeout' }); });
  req.on('error',   (e) => { if (!res.headersSent) res.set(CORS).status(502).json({ error: e.message }); });
  req.end();
}

app.get('/proxy', (req, res) => {
  const raw = req.query.url;
  if (!raw) return res.set(CORS).status(400).json({ error: 'Missing ?url=' });

  let target;
  try { target = new URL(raw); } 
  catch { return res.set(CORS).status(400).json({ error: 'URL inválida' }); }

  if (!ALLOWED.test(target.hostname))
    return res.set(CORS).status(403).json({ error: 'Dominio no permitido' });

  fetch(raw, req.headers['range'] || null, 5, res);
});

app.use((_, res) => res.set(CORS).status(404).json({ error: 'Not found' }));

app.listen(PORT, () => console.log(`[Peliculon proxy] :${PORT}`));
