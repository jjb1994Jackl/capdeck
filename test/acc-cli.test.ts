import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
function setup(t: TestContext) {
  const directory = mkdtempSync(path.join(tmpdir(),'acc-cli-'));
  t.after(() => rmSync(directory,{ recursive:true,force:true }));
  const config = path.join(directory,'config.json');
  const cli = async (...args: string[]) => {
    const { stdout } = await run(process.execPath,['bin/acc.mjs',...args],{
      env:{ ...process.env, ACC_CONFIG_FILE:config, ACC_CHILD_AGENT:'' },
    });
    return JSON.parse(stdout);
  };
  return { directory,config,cli };
}
test('CapDeck probe defaults to unified hybrid auto-discovery and dry runs avoid writing configuration', async t => {
  const { cli, config } = setup(t);
  const result = await cli('probe','--json','--port','49199');
  assert.equal(result.recommendedProfile,'hybrid');
  assert.ok(Array.isArray(result.detectedAgents));
  const unified = await cli('install','--dry-run','--port','49199');
  const global = await cli('install','--profile','global','--dry-run','--port','49199');
  const cn = await cli('install','--profile','cn','--dry-run','--port','49199');
  const mirrored = await cli('install','--profile','global','--cn-mirror','--dry-run','--port','49199');
  assert.equal(unified.profile,'hybrid');
  assert.equal(global.registry,'https://registry.npmjs.org/');
  assert.equal(cn.registry,'https://registry.npmmirror.com/');
  assert.equal(mirrored.registry,'https://registry.npmmirror.com/');
  assert.equal(global.hasFullSource,true);
  assert.equal(existsSync(config),false);
  const { stdout } = await run(process.execPath,['bin/capdeck.mjs','probe','--json','--port','49199'],{
    env:{ ...process.env, ACC_CONFIG_FILE:config, ACC_CHILD_AGENT:'' },
  });
  assert.equal(JSON.parse(stdout).recommendedProfile,'hybrid');
});

test('remote init writes a private directory with the parameterized SSH and SSE configuration', async t => {
  const { cli,directory } = setup(t), out = path.join(directory,'remote');
  const prepared = await cli('remote-init','--mode','ssh-cn','--host','desk.example','--ssh-user','acc','--out',out,
    '--tls-cert','/etc/acc/cert.pem','--tls-key','/etc/acc/key.pem');
  assert.equal(prepared.env.ACC_ALLOWED_HOSTS,'desk.example');
  const conf = readFileSync(path.join(out,'ssh-nginx.conf'),'utf8');
  assert.match(conf,/keepalive_timeout 8s;/);
  assert.match(conf,/proxy_buffering off;/);
  assert.match(conf,/server_name desk\.example;/);
  assert.doesNotMatch(conf,/\{\{/);
  assert.match(readFileSync(path.join(out,'ssh-reverse.sh'),'utf8'),/-R 127\.0\.0\.1:14100:127\.0\.0\.1:4100/);
  await assert.rejects(cli('remote-init','--mode','tailscale','--host','desk.example;invalid','--out',path.join(directory,'bad')));
});

test('status, approval reads and dispatch use loopback routes with the supplied idempotency key', async t => {
  const { cli } = setup(t);
  const calls: Array<{ url?: string; body: string; key: unknown }> = [];
  const server = createServer(async (req,res) => {
    let body = '';
    for await (const chunk of req) body += String(chunk);
    calls.push({ url:req.url,body,key:req.headers['idempotency-key'] });
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify(req.url === '/api/autoloop/state' ? { cards:[] } : { ok:true }));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  assert.equal((await cli('status','--url',url)).ok,true);
  assert.equal((await cli('approvals','--url',url)).orchestration.available,true);
  const id = randomUUID();
  assert.equal((await cli('dispatch','--url',url,'--preset','multi-agent-dev','--prompt','Use example','--id',id)).dispatchId,id);
  assert.equal(calls.at(-1)?.key,id);
  await cli('dispatch','--url',url,'--engine','api-ollama','--session','existing','--prompt','Test','--id',id);
  assert.equal(calls.at(-1)?.url,'/api/sessions/api-ollama/existing/messages');
  assert.equal(JSON.parse(calls.at(-1)?.body ?? '{}').dispatchId,id);
});

test('Cloudflare template requires Access parameters and configures connector-side enforcement', async t => {
  const { cli,directory } = setup(t), out = path.join(directory,'cf');
  await assert.rejects(cli('remote-init','--mode','cloudflare','--host','acc.example.com','--out',out));
  assert.equal(existsSync(out),false);
  const aud = 'a'.repeat(64);
  await cli('remote-init','--mode','cloudflare','--host','acc.example.com','--access-team','team','--access-aud',aud,'--out',out);
  const config = readFileSync(path.join(out,'cloudflared.yml'),'utf8');
  assert.match(config,/required: true/);
  assert.match(config,/teamName: "team"/);
  assert.ok(config.includes(aud));
});
