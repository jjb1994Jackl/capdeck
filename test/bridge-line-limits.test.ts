import assert from 'node:assert/strict';
import { ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { test, type TestContext } from 'node:test';
import { AntigravityBridge } from '../src/server/antigravity-bridge.js';
import { CodexBridge } from '../src/server/codex-bridge.js';
import { BoundedLines, MAX_LOG_LINE_BYTES, MAX_RPC_LINE_BYTES, SKIPPED_LINE } from '../src/server/services/bounded-lines.js';
import { CodexLifecycle } from '../src/server/services/codex-lifecycle.js';
import { tailJsonl } from '../src/server/services/jsonl-tail.js';

function fixture(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-bridge-lines-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'transcript.jsonl');
}

test('line ceiling counts UTF-8 bytes across tiny chunks, skips through the separator and preserves readline EOF', () => {
  const lines = new BoundedLines(6, true), result: Array<string | symbol> = [];
  for (const byte of Buffer.from('中文\r\n中文a\rX\n\n末尾')) result.push(...lines.write(Buffer.from([byte])));
  assert.deepEqual(result, ['中文', SKIPPED_LINE, 'X', '']);
  assert.equal(lines.finish(), '末尾');
  const hugeChunk = Buffer.from('x'.repeat(32_000) + '\nA\nBBB\n');
  assert.deepEqual([...lines.write(hugeChunk)], [SKIPPED_LINE, 'A', 'BBB']);
  assert.deepEqual([...lines.write(Buffer.from('1234567'))], [SKIPPED_LINE]);
  assert.equal(lines.finish(), undefined);
});

function childDouble() {
  const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
  const stdio: ChildProcessWithoutNullStreams['stdio'] = [stdin, stdout, stderr, undefined, undefined];
  return Object.assign(new ChildProcess(), { stdin, stdout, stderr, stdio, killed: false, kill() { this.killed = true; return true; } });
}

test('Codex drops the whole oversize reply, keeps independent requests and ignores an old child after reconnect', async () => {
  const bridge = new CodexBridge({ codexBin: null }), first = childDouble(), next = childDouble();
  bridge.attachAppServer(first);
  const a = bridge.send('first'), b = bridge.send('second'), c = bridge.send('third');
  const firstFailure = assert.rejects(a, { message: 'pipe failed', transport: true });
  const thirdFailure = assert.rejects(c, { message: 'pipe failed', transport: true });
  // Whitespace plus JSON is valid JSON: a prematurely reset decoder could resolve request 1.
  const padding = Buffer.alloc(64 * 1024, 32);
  for (let written = 0; written <= MAX_RPC_LINE_BYTES; written += padding.length) first.stdout.write(padding);
  first.stdout.write('{"id":1,"result":"discard"}\n{"id":2,"result":"ok"}\r\n');
  assert.deepEqual(await b, { id: 2, result: 'ok' });
  assert.deepEqual([...bridge.pending.keys()], [1, 3]);
  first.stderr.emit('error', new Error('pipe failed'));
  await Promise.all([firstFailure, thirdFailure]);
  assert.equal(first.killed, true);
  assert.equal(bridge.proc, null);
  bridge.attachAppServer(next);
  const d = bridge.send('next');
  first.stdout.write('{"id":4,"result":"stale"}\n');
  first.emit('close', 0);
  assert.equal(bridge.proc, next);
  next.stdout.end('{"id":4,"result":"final"}');
  assert.deepEqual(await d, { id: 4, result: 'final' });
  assert.equal(bridge.pending.size, 0);
});

test('Antigravity history skips a complete oversized record and reads the following final line without LF', async t => {
  const file = fixture(t), input = JSON.stringify({ type: 'USER_INPUT', step_index: 1, content: '本地任务' });
  const response = (content: string) => JSON.stringify({ type: 'PLANNER_RESPONSE', step_index: 2, content });
  const tools = JSON.stringify({ type: 'PLANNER_RESPONSE', step_index: 2, tool_calls: [{ id: 'a', name: 'one' }, { id: 'b', name: 'two' }] });
  const unnamed = JSON.stringify({ type: 'GENERIC', status: 'DONE', content: 'ambiguous' });
  const named = JSON.stringify({ type: 'GENERIC', tool_call_id: 'b', status: 'DONE', content: 'known' });
  fs.writeFileSync(file, [input, tools, ' '.repeat(MAX_LOG_LINE_BYTES + 1) + response('discard'), unnamed, named, response('可读')].join('\r\n'));
  const bridge = new AntigravityBridge({ agyHome: path.dirname(file) }, {});
  const { turns } = await bridge.parseTranscript(file);
  assert.deepEqual(turns.flatMap(turn => turn.messages.map(message => message.text)), ['可读']);
  assert.equal(turns[0]?.steps.find(step => step.id === 'b')?.output, 'known');
  assert.ok(!turns[0]?.steps.find(step => step.id === 'a')?.output);
});

test('JSONL tail discards an oversized line across polls, survives truncation, and waits for split UTF-8 and LF', t => {
  const file = fixture(t), seen: unknown[] = [], errors: unknown[] = [];
  fs.writeFileSync(file, Buffer.alloc(MAX_LOG_LINE_BYTES + 1, 32));
  const tail = tailJsonl(file, 0, record => seen.push(record), { onError: err => errors.push(err) });
  t.after(() => tail.close());
  tail.read();
  fs.appendFileSync(file, '{"skip":true}\n{"next":1}\n'); tail.read();
  fs.appendFileSync(file, Buffer.alloc(MAX_LOG_LINE_BYTES + 1, 32)); tail.read();
  const unicode = Buffer.from('{"text":"中文"}\n'), split = unicode.indexOf(Buffer.from('中')) + 1;
  fs.writeFileSync(file, unicode.subarray(0, split)); tail.read();
  fs.appendFileSync(file, unicode.subarray(split, -1)); tail.read();
  assert.deepEqual(seen, [{ next: 1 }]);
  fs.appendFileSync(file, '\n'); tail.read();
  assert.deepEqual(seen, [{ next: 1 }, { text: '中文' }]); assert.deepEqual(errors, []);
});

test('lifecycle index holds file offsets for partial lines, resumes UTF-8 and reindexes after truncation', async t => {
  const file = fixture(t), reader = new CodexLifecycle();
  const record = (id: string) => JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', turn_id: id } });
  // Split a code point exactly across two 64 KiB reads and deliver the final byte in another poll.
  const unicode = Buffer.from(record('中'));
  fs.writeFileSync(file, Buffer.alloc(65535 - unicode.indexOf(Buffer.from('中')), 32));
  fs.appendFileSync(file, unicode.subarray(0, unicode.indexOf(Buffer.from('中')) + 1));
  assert.equal((await reader.read(file)).turns.size, 0);
  fs.appendFileSync(file, unicode.subarray(unicode.indexOf(Buffer.from('中')) + 1)); fs.appendFileSync(file, '\n');
  fs.appendFileSync(file, Buffer.alloc(MAX_LOG_LINE_BYTES + 1, 32));
  assert.deepEqual([...(await reader.read(file)).turns.keys()], ['中']);
  const unnamedEnd = JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } });
  fs.appendFileSync(file, [record('drop'), unnamedEnd, record('next'), ''].join('\n'));
  const resumed = await reader.read(file);
  assert.deepEqual([...resumed.turns.keys()], ['中', 'next']);
  assert.equal(resumed.turns.get('中')?.status, 'running');
  fs.writeFileSync(file, record('new') + '\n');
  assert.deepEqual([...(await reader.read(file)).turns.keys()], ['new']);
});

test('Codex paginated threads page turns via thread/turns/list without full thread/read and fall back gracefully when full view fails', async () => {
  const bridge = new CodexBridge({ codexBin: 'codex' });
  bridge.start = async () => {};
  bridge.lifecycle.read = async () => ({ turns: new Map(), messages: [] });
  const calls: Array<[string, unknown]> = [];
  bridge.send = async (method, params) => {
    calls.push([method, params]);
    if (method === 'thread/read') {
      assert.equal((params as { includeTurns?: boolean })?.includeTurns, false, 'paginated thread must not request full thread/read');
      return { result: { thread: { id: 'p1', name: 'Big Thread', historyMode: 'paginated', path: '/tmp/none.jsonl', turns: [] } } };
    }
    if (method === 'thread/turns/list' && (params as { itemsView?: string })?.itemsView === 'summary') {
      // Descending order: t2 is newer than t1
      return {
        result: {
          data: [
            { id: 't2', status: 'completed', completedAt: 20, items: [{ id: 'u2', type: 'userMessage', content: [{ type: 'text', text: 'second' }] }, { id: 'a2', type: 'agentMessage', text: 'reply-2' }] },
            { id: 't1', status: 'completed', completedAt: 10, items: [{ id: 'u1', type: 'userMessage', content: [{ type: 'text', text: 'first' }] }, { id: 'a1', type: 'agentMessage', text: 'reply-1' }] },
          ],
        },
      };
    }
    if (method === 'thread/turns/list' && (params as { itemsView?: string })?.itemsView === 'full') {
      return {
        result: {
          data: [
            { id: 't2', status: 'completed', completedAt: 20, items: [
              { id: 'u2', type: 'userMessage', content: [{ type: 'text', text: 'second' }] },
              { id: 'c2', type: 'commandExecution', command: 'echo ok', aggregatedOutput: 'ok', status: 'completed' },
              { id: 'a2', type: 'agentMessage', text: 'reply-2' },
            ] },
          ],
        },
      };
    }
    return { result: {} };
  };
  const history = await bridge.getThread('p1');
  assert.deepEqual(history.turns.map(t => t.id), ['t1', 't2']);
  assert.equal(history.turns[0]?.userPrompt, 'first');
  assert.equal(history.turns[1]?.steps.length, 1);
  assert.equal(history.turns[1]?.steps[0]?.type, 'command');

  // When itemsView=full times out (e.g. a monster turn > 16 MiB), summary turns still succeed.
  bridge.send = async (method, params) => {
    if (method === 'thread/read') return { result: { thread: { id: 'p2', name: 'Monster Turn', historyMode: 'paginated', turns: [] } } };
    if (method === 'thread/turns/list' && (params as { itemsView?: string })?.itemsView === 'summary') {
      return { result: { data: [{ id: 't9', status: 'completed', completedAt: 99, items: [{ id: 'u9', type: 'userMessage', content: [{ type: 'text', text: 'hi' }] }, { id: 'a9', type: 'agentMessage', text: 'summary-ok' }] }] } };
    }
    throw new Error('Timeout waiting for response to thread/turns/list');
  };
  const fallback = await bridge.getThread('p2');
  assert.deepEqual(fallback.turns.map(t => [t.id, t.assistantReply]), [['t9', 'summary-ok']]);
});

test('CodexLifecycle skips cold-start prefix beyond coldTailBytes and ignores .zst archives', async t => {
  const file = fixture(t);
  const oldLine = JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', turn_id: 'old-turn' } }) + '\n';
  const filler = JSON.stringify({ type: 'other', pad: 'x'.repeat(200) }) + '\n';
  const newLine = JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', turn_id: 'tail-turn' } }) + '\n';
  fs.writeFileSync(file, oldLine + filler.repeat(30) + newLine);
  const reader = new CodexLifecycle({ coldTailBytes: 512 });
  const entry = await reader.read(file);
  assert.equal(entry.turns.has('old-turn'), false);
  assert.equal(entry.turns.has('tail-turn'), true);
  assert.equal(entry.latest?.id, 'tail-turn');
  const zst = await reader.read(file + '.zst');
  assert.equal(zst.turns.size, 0);
});
