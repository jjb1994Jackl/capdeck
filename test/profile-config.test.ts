import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { loadProfile, secureEnv } from '../src/server/services/profile-config.js';
import { mountAutoloop } from '../src/server/services/autoloop-proxy.js';

function setup(t: { after: (fn: () => void) => void }) {
  const home = mkdtempSync(path.join(tmpdir(),'acc-profile-'));
  t.after(() => rmSync(home,{ recursive:true, force:true }));
  const file = path.join(home,'config.json');
  return { home, file, env:{ ACC_CONFIG_FILE:file } };
}

test('profile defaults, overrides, and cached file refresh preserve selected settings', t => {
  const { home,file,env } = setup(t);
  const implicit = loadProfile(home,env);
  assert.equal(implicit.profile,'hybrid');
  assert.equal(implicit.configured,false);
  assert.ok(implicit.enabledEngines.includes('opencode'));
  assert.ok(implicit.enabledEngines.includes('api-deepseek'));
  writeFileSync(file,JSON.stringify({ profile:'cn', engines:{ 'qwen-code':{ args:['--flag','--flag'] } }, artifactRoots:['~/art'] }));
  const cn = loadProfile(home,env);
  assert.equal(cn.locale,'zh-CN');
  assert.ok(cn.enabledEngines.includes('api-deepseek'));
  assert.ok(!cn.enabledEngines.includes('opencode'));
  assert.deepEqual(cn.engines['qwen-code']?.args,['--flag','--flag']);
  assert.equal(cn.artifactRoots[0],path.join(home,'art'));
  writeFileSync(file,'{"profile":"hybrid","locale":"en"}');
  const hybrid = loadProfile(home,env);
  assert.ok(hybrid.enabledEngines.includes('opencode'));
  assert.ok(hybrid.enabledEngines.includes('api-deepseek'));
  writeFileSync(file,'{"profile":"cn","engines":{"api-deepseek":{"apiKey":"mock"}}}');
  assert.throws(() => loadProfile(home,env),/fields/);
});

test('credential files enforce ownership, exact Unix permissions and no symlinks', { skip:process.platform === 'win32' }, t => {
  const { home,file,env } = setup(t), secrets = path.join(home,'models.env');
  writeFileSync(file,'{"profile":"cn","engines":{"api-deepseek":{"envFile":"~/models.env"}}}');
  writeFileSync(secrets,'MOCK_MODEL_KEY=synthetic\n',{ mode:0o600 });
  assert.equal(loadProfile(home,env).engines['api-deepseek']?.envFile,secrets);
  assert.equal(secureEnv(secrets).MOCK_MODEL_KEY,'synthetic');
  assert.throws(() => secureEnv(secrets,process.platform,(process.getuid?.() ?? 1) + 1),/0600/);
  const linked = path.join(home,'linked.env');
  symlinkSync(secrets,linked);
  assert.throws(() => secureEnv(linked),/0600/);
  chmodSync(secrets,0o644);
  assert.throws(() => loadProfile(home,env),/0600/);
});

test('autoloop preset and allowed artifact roots refresh without reopening the server', async t => {
  const { home,file,env } = setup(t);
  writeFileSync(file,'{"profile":"cn","artifactRoots":["./first"]}');
  mkdirSync(path.join(home,'first'));
  writeFileSync(path.join(home,'first','example.md'),'example');
  const app = express();
  mountAutoloop(app,home,{ profile:() => loadProfile(home,env) });
  const server = app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/autoloop';
  const url = base + '/artifact?path=' + encodeURIComponent('~/first/example.md');
  assert.equal(await (await fetch(url)).text(),'example');
  assert.deepEqual((await (await fetch(base + '/presets')).json()).presets,['content-studio-demo']);
  writeFileSync(file,'{"profile":"global","blueprints":["my-demo"],"artifactRoots":["./second"]}');
  assert.deepEqual((await (await fetch(base + '/presets')).json()).presets,['my-demo']);
  assert.equal((await fetch(url)).status,403);
});
