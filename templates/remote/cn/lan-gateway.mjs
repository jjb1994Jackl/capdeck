import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request as upstream } from 'node:http';
import { createServer } from 'node:https';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const config = JSON.parse(readFileSync(new URL('./gateway.json',import.meta.url),'utf8'));
const origin = new URL(config.origin);
const expiry = Date.now() + 5 * 60_000;
const key = randomBytes(24).toString('base64url');
let session = '', expiresSession = 0;
const cookie = '__Host-accpair';
const equal = (a,b) => !!a && !!b && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a),Buffer.from(b));
const pairingPage = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Pair Agent Control Center</title><p id="status">Pairing…</p><script src="/_acc/pair.js"></script></html>`;
const pairingScript = `const code = location.hash.slice(1);
history.replaceState(null, '', '/_acc/pair');
fetch('/_acc/pair', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: code }).then(res => {
  if (!res.ok) throw Error();
  location.replace('/');
}).catch(() => document.getElementById('status').textContent = 'Open a fresh pairing QR from the host.');`;
const pipeHeaders = (headers, drop) => Object.fromEntries(Object.entries(headers).filter(([name]) =>
  !drop.has(name) && !['connection','proxy-connection','transfer-encoding','upgrade','keep-alive','te','trailer','proxy-authorization','proxy-authenticate'].includes(name)
  && !String(headers.connection || '').toLowerCase().split(/,\s*/).includes(name)));
const server = createServer({ key: readFileSync(config.key), cert: readFileSync(config.cert) }, (req,res) => {
  const deny = (status = 403) => res.writeHead(status, { 'cache-control': 'no-store' }).end();
  if (req.headers.host !== origin.host || req.headers['sec-fetch-site'] === 'cross-site' ||
      req.headers.origin && req.headers.origin !== origin.origin || !req.url?.startsWith('/') || req.url.startsWith('//')) return deny();
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Cache-Control','no-store');
  if (req.url === '/_acc/pair.js' && req.method === 'GET') {
    res.setHeader('Content-Type','text/javascript; charset=utf-8');
    return res.end(pairingScript);
  }
  if (req.url === '/_acc/pair') {
    if (req.method === 'GET') {
      res.setHeader('Content-Type','text/html; charset=utf-8');
      res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'");
      return res.end(pairingPage);
    }
    if (req.method !== 'POST' || req.headers.origin !== origin.origin || Date.now() > expiry || session) return deny();
    req.setEncoding('utf8');
    let body = '';
    req.on('error', () => res.destroy());
    req.on('data', chunk => { body += chunk; if (body.length > 64) req.destroy(); });
    req.on('end', () => {
      if (session || Date.now() > expiry || !equal(body,key)) return deny();
      session = randomBytes(32).toString('base64url');
      expiresSession = Date.now() + 8 * 60 * 60_000;
      res.setHeader('set-cookie',`${cookie}=${session}; Path=/; Max-Age=28800; Secure; HttpOnly; SameSite=Strict`);
      res.statusCode = 204;
      res.end();
    });
    return;
  }
  const actual = req.headers.cookie?.split(';').map(value => value.trim()).find(value => value.startsWith(cookie + '='))?.slice(cookie.length + 1);
  if (Date.now() >= expiresSession || !equal(actual,session)) return deny(401);
  const headers = pipeHeaders(req.headers, new Set(['cookie','forwarded','x-forwarded-for','x-forwarded-host','x-forwarded-proto']));
  const remote = upstream({ hostname:'127.0.0.1', port:config.port, path:req.url, method:req.method,
    headers: { ...headers, 'x-forwarded-proto':'https' } }, reply => {
    res.writeHead(reply.statusCode ?? 502, pipeHeaders(reply.headers,new Set(['set-cookie'])));
    reply.pipe(res);
  });
  remote.on('error', () => { if (res.headersSent) res.destroy(); else deny(502); });
  res.on('close', () => remote.destroy());
  req.pipe(remote);
});
server.on('error', () => { console.error('LAN gateway could not start'); process.exitCode = 1; });
server.listen(Number(origin.port || 443), config.bind, () => {
  const url = new URL('/_acc/pair#' + key,origin).href;
  console.log('One-time pairing URL, valid for five minutes: ' + url);
  const image = fileURLToPath(new URL('./pairing.png', import.meta.url));
  // Feed the URL over stdin so the pairing code does not appear in process arguments.
  const result = spawnSync('qrencode', ['-t','PNG','-o',image], { input:url, stdio:['pipe','ignore','ignore'], timeout:2000 });
  if (result.status === 0) console.log('QR saved to pairing.png');
});
process.umask(0o077);
