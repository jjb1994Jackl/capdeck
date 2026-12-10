import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { EventHub } from '../src/server/core/event-hub.js';
import { PluginHost } from '../src/server/core/plugin-host.js';
import { createApp } from '../src/server/server.js';
import { loadConfig } from '../src/server/config.js';

function sendReq(port: number, method: string, path: string, headers: Record<string, string>, body?: string) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers }, res => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode || 0, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('ACC_ALLOWED_HOSTS allows loopback-proxied Tailscale HTTPS host & blocks mismatched host/origin', async t => {
  const prev = process.env.ACC_ALLOWED_HOSTS;
  process.env.ACC_ALLOWED_HOSTS = '*.ts.example';
  t.after(() => {
    if (prev === undefined) delete process.env.ACC_ALLOWED_HOSTS;
    else process.env.ACC_ALLOWED_HOSTS = prev;
  });

  const config = loadConfig({ PORT: '0' });
  const host = new PluginHost({ config });
  const hub = new EventHub();
  const { app, dispose } = await createApp({ config, host, hub, taskFile: ':memory:' });
  const server = createServer(app);
  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
  const { port } = server.address() as AddressInfo;
  t.after(async () => {
    await dispose();
    await new Promise<void>(ok => server.close(() => ok()));
  });

  // 1) Allowed Tailscale wildcard host over loopback GET succeeds
  const okGet = await sendReq(port, 'GET', '/api/health', { Host: 'mac.tail1234.ts.example' });
  assert.equal(okGet.status, 200);
  assert.match(okGet.body, /agent-control-center/);

  // 2) Unknown host is rejected with 403
  const badHost = await sendReq(port, 'GET', '/api/health', { Host: 'evil.example.com' });
  assert.equal(badHost.status, 403);

  // 3) Same-origin HTTPS POST via loopback reverse proxy (X-Forwarded-Proto: https) passes origin check
  const okPost = await sendReq(port, 'POST', '/api/upload', {
    Host: 'mac.tail1234.ts.example',
    'X-Forwarded-Proto': 'https',
    Origin: 'https://mac.tail1234.ts.example',
    'Content-Type': 'application/json',
  }, '{}');
  assert.equal(okPost.status, 400); // Passes 403 origin check and hits route's "请选择文件" validation

  // 4) Cross-origin POST is still blocked with 403
  const badOrigin = await sendReq(port, 'POST', '/api/upload', {
    Host: 'mac.tail1234.ts.example',
    'X-Forwarded-Proto': 'https',
    Origin: 'https://evil.example.com',
    'Content-Type': 'application/json',
  }, '{}');
  assert.equal(badOrigin.status, 403);

  // 5) /api/autoloop/* honors ACC_ALLOWED_HOSTS + HTTPS same-origin and blocks cross-origin
  const badAutoloop = await sendReq(port, 'POST', '/api/autoloop/missions', {
    Host: 'mac.tail1234.ts.example',
    'X-Forwarded-Proto': 'https',
    Origin: 'https://evil.example.com',
    'Content-Type': 'application/json',
  }, '{}');
  assert.equal(badAutoloop.status, 403);

  const okAutoloop = await sendReq(port, 'POST', '/api/autoloop/missions', {
    Host: 'mac.tail1234.ts.example',
    'X-Forwarded-Proto': 'https',
    Origin: 'https://mac.tail1234.ts.example',
    'Content-Type': 'application/json',
  }, '{}');
  assert.notEqual(okAutoloop.status, 403);
});
