import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AcpBridge, findExecutable, type AcpEntry } from '../src/server/acp-bridge.js';
import { variants } from '../src/server/plugins/acp.plugin.js';
import { profileDefaults } from '../src/server/services/profile-config.js';

const mock = String.raw`
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const [receipt] = process.argv.slice(2);
const send = data => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n');
for await (const line of createInterface({ input: process.stdin })) {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') send({ id: msg.id, result: { protocolVersion: 1 } });
  if (msg.method === 'session/new') send({ id: msg.id, result: { sessionId:'native' } });
  if (msg.method === 'session/prompt') {
    const text = msg.params.prompt[0].text;
    appendFileSync(receipt, (process.env.ACC_CHILD_AGENT || '') + ':' + text + '\n');
    appendFileSync(receipt + '.pid', String(process.pid) + '\n');
    if (text.endsWith('timeout')) continue;
    if (text.endsWith('cancel')) {
      send({ method:'session/update', params:{ sessionId:'native',update:{ sessionUpdate:'agent_message_chunk',content:{ text:'started' } } } });
      continue;
    }
    global.pending = msg.id;
    send({ id:'perm', method:'session/request_permission', params:{ sessionId:'native' } });
  }
  if (msg.method === 'session/cancel') {
    appendFileSync(receipt,'cancel received\n');
    process.exit(0);
  }
  if (msg.id === 'perm') {
    appendFileSync(receipt, msg.result.outcome.outcome + '\n');
    send({ method:'session/update', params:{ sessionId:'native',update:{ sessionUpdate:'agent_message_chunk',content:{ text:'你好' } } } });
    send({ id:global.pending,result:{ stopReason:'end_turn' } });
  }
}
`;

function setup(t: { after: (fn: () => void | Promise<void>) => void }, timeout = 3000, protocol = 'acp') {
  const dir = mkdtempSync(path.join(tmpdir(),'acc-acp-'));
  const script = path.join(dir,'mock.mjs'), receipt = path.join(dir,'mock-receipt');
  writeFileSync(script, protocol === 'acp' ? mock : "process.stdout.write(process.argv[2])");
  const entry: AcpEntry = { id:'mock-acp', label:'Mock ACP', short:'MA', layer:'global', protocol, bin:process.execPath,
    args:[script,protocol === 'acp' ? receipt : '{prompt}'], knownPaths:[], loginHint:'', requiresArgs:false };
  const bridge = new AcpBridge(entry,{},dir,timeout);
  t.after(async () => { await bridge.dispose(); rmSync(dir,{ recursive:true, force:true }); });
  return { dir,receipt,entry,bridge };
}

test('ACP detection scans files only and excludes recursive child environments', t => {
  const { receipt,entry,bridge,dir } = setup(t);
  assert.equal(findExecutable(entry),process.execPath);
  assert.equal(findExecutable(entry,{}, { ACC_CHILD_AGENT:'1' }),undefined);
  assert.equal(bridge.status().connected,true);
  assert.equal(existsSync(receipt),false);
  const cn = { ...profileDefaults('cn',dir), configured:true };
  assert.ok(variants(cn).some(plugin => plugin.about.id === 'qwen-code'));
  assert.ok(!variants(cn).some(plugin => plugin.about.id === 'opencode'));
});

test('ACP streams messages, refuses permission and persists the context across instances', async t => {
  const { bridge,entry,dir,receipt } = setup(t);
  const session = bridge.create({ cwd:dir, title:'Case' });
  const seen: string[] = [];
  const before = bridge.revision(session.id);
  const emitter = bridge.send(session.id,{ prompt:'first', attachments:[] });
  emitter.on('delta', delta => { if (delta.type === 'agent_message') seen.push(delta.text || ''); });
  await once(emitter,'completed');
  const pid = Number(readFileSync(receipt + '.pid', 'utf8').trim());
  assert.ok(Number.isInteger(pid) && pid > 1);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  assert.deepEqual(seen,['你好']);
  assert.notEqual(bridge.revision(session.id),before);
  const reopened = new AcpBridge(entry,{},dir);
  assert.equal(reopened.list()[0]?.id,session.id);
  assert.equal(reopened.read(session.id).turns[0]?.assistantReply,'你好');
  if (process.platform !== 'win32') assert.equal(statSync(path.join(dir,entry.id,session.id + '.jsonl')).mode & 0o777,0o600);
  await once(reopened.send(session.id,{ prompt:'second', attachments:[] }),'completed');
  assert.match(readFileSync(receipt,'utf8'),/1:first\ncancelled\n[\s\S]*User: first[\s\S]*second/);
  assert.equal(reopened.read('../escape').session,null);
  await reopened.dispose();
});

test('ACP interruption sends session/cancel and timeout leaves a terminal persisted turn', async t => {
  const { bridge,dir,receipt } = setup(t,500);
  const { id } = bridge.create({ cwd:dir });
  const stream = bridge.send(id,{ prompt:'cancel', attachments:[] });
  const done = once(stream,'completed');
  await once(stream,'delta');
  assert.deepEqual(bridge.interrupt(id),{ pending:true });
  await done;
  assert.equal(bridge.read(id).turns[0]?.status,'interrupted');
  assert.match(readFileSync(receipt,'utf8'),/cancel received/);
  await assert.rejects(once(bridge.send(id,{ prompt:'timeout', attachments:[] }),'completed'),/timed out/);
  assert.equal(bridge.read(id).turns[1]?.status,'failed');
});

test('ACP one-shot keeps shell metacharacters as literal prompt bytes', async t => {
  const { bridge,dir } = setup(t,3000,'cli-oneshot');
  const { id } = bridge.create({ cwd:dir });
  const prompt = 'hello && printf "ordinary text"';
  await once(bridge.send(id,{ prompt, attachments:[] }),'completed');
  assert.equal(bridge.read(id).turns[0]?.assistantReply,prompt);
});

test('ZCode-style JSON one-shot returns only the response field', async t => {
  const { dir,entry } = setup(t,3000,'cli-oneshot');
  const script = path.join(dir,'json.mjs');
  writeFileSync(script,"console.log(JSON.stringify({response:'Short answer',sessionId:'vendor-record'}));");
  const bridge = new AcpBridge({ ...entry,args:[script],output:'json-response' },{},dir);
  t.after(() => bridge.dispose());
  const { id } = bridge.create({ cwd:dir });
  await once(bridge.send(id,{ prompt:'Example', attachments:[] }),'completed');
  assert.equal(bridge.read(id).turns[0]?.assistantReply,'Short answer');
});
