import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { OpenAICompatBridge, type Provider } from '../src/server/openai-compat-bridge.js';
import { get } from '../src/shared/guards.js';

async function setup(t: TestContext, timeout = 4000, mode = 'stream') {
  const directory = mkdtempSync(path.join(tmpdir(),'acc-api-'));
  const envFile = path.join(directory,'models.env');
  writeFileSync(envFile,'MOCK_COMPAT_KEY=fixture-only\n',{ mode:0o600 });
  const calls: Array<{ auth: unknown; body: unknown }> = [];
  const app = createServer(async (req,res) => {
    let body = '';
    for await (const chunk of req) body += String(chunk);
    calls.push({ auth:req.headers.authorization, body:JSON.parse(body) });
    if (mode === 'reject') { res.statusCode = 500; res.end('untrusted vendor error'); return; }
    res.writeHead(200,{'content-type':'text/event-stream'});
    if (mode === 'timeout') { res.write(': waiting\n\n'); return; }
    res.write('data: {"choices":[{"delta":{"content":"Hi "}}]}\r\n\r\n');
    if (mode === 'cancel') return;
    const bytes = Buffer.from('data: {"choices":[{"delta":{"content":"你"},"finish_reason":"stop"}]}\n\n');
    res.write(bytes.subarray(0,bytes.indexOf(Buffer.from('你')) + 1));
    res.write(bytes.subarray(bytes.indexOf(Buffer.from('你')) + 1));
    res.end('data: {"choices":[],"usage":{"prompt_tokens":4,"completion_tokens":2,"total_tokens":6}}\n\ndata: [DONE]\n\n');
  });
  app.listen(0,'127.0.0.1');
  await once(app,'listening');
  const provider: Provider = { id:'api-fixture', label:'Mock API', layer:'cn', baseUrl:`http://127.0.0.1:${(app.address() as AddressInfo).port}/v1`,
    keyEnv:'MOCK_COMPAT_KEY', models:['fixture-model'] };
  const bridge = new OpenAICompatBridge(provider,{ envFile },directory,timeout);
  t.after(async () => { await bridge.dispose(); app.closeAllConnections(); app.close(); rmSync(directory,{ recursive:true,force:true }); });
  return { bridge,calls,directory,provider,envFile };
}

test('compatible endpoint streams UTF-8, includes complete history and aggregates usage after reopen', async t => {
  const { bridge,calls,directory,provider,envFile } = await setup(t);
  const { id } = bridge.create({});
  for (const prompt of ['first','second']) await once(bridge.send(id,{ prompt,attachments:[] }),'completed');
  assert.equal(bridge.read(id).turns[0]?.assistantReply,'Hi 你');
  assert.equal(calls[0]?.auth,'Bearer fixture-only');
  assert.equal(get(calls[1]?.body,'model'),'fixture-model');
  assert.deepEqual(get(calls[1]?.body,'messages'),[{ role:'user',content:'first' },{ role:'assistant', content:'Hi 你' },{ role:'user',content:'second' }]);
  const reopened = new OpenAICompatBridge(provider,{ envFile },directory);
  assert.deepEqual(reopened.usage().tokens,{ input:8,output:4,total:12 });
  assert.doesNotMatch(JSON.stringify(reopened.read(id)),/fixture-only/);
});

test('compatible SSE cancels and persists the interrupted turn', async t => {
  const { bridge } = await setup(t,4000,'cancel');
  const { id } = bridge.create({});
  const emitter = bridge.send(id,{ prompt:'cancel', attachments:[] });
  const done = once(emitter,'completed');
  await once(emitter,'delta');
  bridge.interrupt(id);
  await done;
  assert.equal(bridge.read(id).turns[0]?.status,'interrupted');
});

test('compatible SSE timeout and HTTP error surface only bounded generic errors', async t => {
  for (const mode of ['timeout','reject']) {
    const { bridge } = await setup(t,mode === 'timeout' ? 100 : 1500,mode);
    const { id } = bridge.create({});
    await assert.rejects(once(bridge.send(id,{ prompt:'test',attachments:[] }),'completed'),
      mode === 'timeout' ? /timed out/ : /HTTP 500/);
    assert.equal(bridge.read(id).turns[0]?.status,'failed');
  }
});
