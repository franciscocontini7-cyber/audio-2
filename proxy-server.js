// proxy-server.js — Peliculon CORS proxy para archive.org
// Node.js 18+  |  Express 4
// Railway: usa la variable PORT automáticamente
'use strict';

const express = require('express');
const https   = require('https');
const http    = require('http');
const { URL } = require('url');

const app  = express();
const PORT = process.env.PORT || 3000;

// Solo dominios de archive.org son permitidos
const ALLOWED = /(?:^|\.)archive\.org$/i;

const CORS = {
  'Access-Control-Allow-Origin':   '*',
  'Access-Control-Allow-Methods':  'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers':  'Range, Content-Type',
  'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges, Content-Type',
  'Access-Control-Max-Age':        '86400',
};

// Headers que se pasan upstream → cliente
const PASS = new Set([
  'content-type', 'content-length', 'content-range',
  'accept-ranges', 'last-modified', 'etag', 'cache-control',
]);

// ── preflight ──────────────────────────────────────────────
app.options('*', (_, res) => res.set(CORS).status(204).end());

// ── health ────────────────────────────────────────────────
app.get('/health', (_, res) => res.json({ ok: true, ts: Date.now() }));

// ── proxy ─────────────────────────────────────────────────
app.get('/proxy', (req, res) => {
  const raw = req.query.url;
  if (!raw) return res.set(CORS).status(400).json({ error: 'Missing ?url=' });

  let target;
  try { target = new URL(raw); }
  catch { return res.set(CORS).status(400).json({ error: 'URL inválida' }); }

  if (!ALLOWED.test(target.hostname))
    return res.set(CORS).status(403).json({ error: 'Dominio no permitido: ' + target.hostname });

  // Solo HTTP/HTTPS
  if (target.protocol !== 'https:' && target.protocol !== 'http:')
    return res.set(CORS).status(400).json({ error: 'Protocolo no soportado' });

  const proto = target.protocol === 'https:' ? https : http;

  const upstreamHeaders = {
    'User-Agent':      'Mozilla/5.0 (compatible; Peliculon/1.0)',
    'Referer':         'https://archive.org/',
    'Accept':          '*/*',
    'Accept-Encoding': 'identity',   // pide sin compresión para no confundir Content-Length
  };

  // Pasar Range del cliente al upstream (esencial para seeking y audio track)
  if (req.headers['range']) upstreamHeaders['Range'] = req.headers['range'];

  const options = {
    hostname: target.hostname,
    port:     target.port || (target.protocol === 'https:' ? 443 : 80),
    path:     target.pathname + target.search,
    method:   req.method === 'HEAD' ? 'HEAD' : 'GET',
    headers:  upstreamHeaders,
    timeout:  30000,
  };

  const upstream = proto.request(options, (up) => {
    const status = up.statusCode;

    // Armar cabeceras de respuesta
    const outHeaders = { ...CORS };
    for (const [k, v] of Object.entries(up.headers)) {
      if (PASS.has(k.toLowerCase())) outHeaders[k] = v;
    }

    res.writeHead(status, outHeaders);

    if (req.method === 'HEAD') { res.end(); return; }

    // Detectar si el upstream hizo redirect (ya resuelto por Node en seguir redirects manualmente)
    up.pipe(res, { end: true });
  });

  upstream.on('timeout', () => {
    upstream.destroy();
    if (!res.headersSent) res.set(CORS).status(504).json({ error: 'Timeout upstream' });
  });

  upstream.on('error', (err) => {
    console.error('[proxy] upstream error:', err.message, '→', raw);
    if (!res.headersSent) res.set(CORS).status(502).json({ error: 'Error upstream: ' + err.message });
  });

  req.on('close', () => upstream.destroy());

  upstream.end();
});

// ── catch-all ─────────────────────────────────────────────
app.use((_, res) => res.set(CORS).status(404).json({ error: 'Not found' }));

app.listen(PORT, () => console.log(`[Peliculon proxy] :${PORT}`));
