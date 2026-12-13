import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { grokTurns, setup as setupGrok } from '../src/server/plugins/grok.plugin.js';
import { createApp } from '../src/server/server.js';
import { DesktopAutomation } from '../src/server/core/desktop-automation.js';
import { PluginHost } from '../src/server/core/plugin-host.js';
import { GrokDesktop, grokDesktop } from '../src/server/services/grok-desktop.js';
import { UnifiedSession } from '../src/server/types.js';
import { get, parseJson } from '../src/shared/guards.js';

test('Grok keeps group speakers distinct and identical prompts in separate turns', () => {
  const rows = [
    { author: 'Owner', user: true, text: 'same' },
    { author: 'Research Bot', text: 'one' },
    { author: 'Test Bot', text: 'two' },
    { author: 'Owner', user: true, text: 'same' },
  ];
  const turns = grokTurns(rows);
  assert.notEqual(turns[0]?.id, turns[1]?.id);
  assert.deepEqual(turns[0]?.messages.map(m => m.text), ['**Research Bot**\n\none', '**Test Bot**\n\ntwo']);
  assert.equal(turns[1]?.status, 'unknown');
  assert.deepEqual(grokTurns(rows).map(turn => turn.id), turns.map(turn => turn.id));
});

test('Grok reply correlation survives a clipped history and a changed clock label but ignores repeated text', () => {
  const old = { author:'You', user:true, text:'Earlier user message', stamp:' 10:02' };
  const sent = { author:'You', user:true, text:'Exact dispatch', stamp:' 10:37' };
  const response = { author:'Bot', text:'Exact answer' };
  const anchor = grokTurns([old,sent]).at(-1)?.id;
  assert.ok(anchor?.startsWith('grok-msg-'));
  assert.equal(grokTurns([{...sent,stamp:' 10:38',author:'你'},response])[0]?.id, anchor);
  assert.ok(grokTurns([sent,response,sent]).every(t => !t.id.startsWith('grok-msg-')));
});

test('Grok only opts in to cold page recovery for catalog and chat reads', async t => {
  const ax = new DesktopAutomation({ engine: 'grok' });
  const commands = ['list-chats', 'grok-chat-read', 'grok-chat-peek'];
  assert.deepEqual(get(parseJson(readFileSync(ax.profile, 'utf8')), 'pageWakeCommands'), commands);
  const run = t.mock.method(DesktopAutomation.prototype, 'run', async (_args: string[]) => ({ ok: true }));
  const desktop = new GrokDesktop();
  for (const command of [...commands, 'warm', 'probe', 'grok-chat-send', 'grok-chat-stop']) {
    await desktop.native([command]);
  }
  assert.deepEqual(run.mock.calls.map(c => c.arguments[0]), [
    ...commands.map(command => [command, '--wake-page']),
    ['warm'], ['probe'], ['grok-chat-send'], ['grok-chat-stop'],
  ]);
});

test('Grok catalog and passive reads share one wake attempt per minute, including overlapping reads', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100_000 });
  const run = t.mock.method(DesktopAutomation.prototype, 'run', async (args: string[]) =>
    args[0] === 'grok-chat-peek' && args.includes('--wake-page')
      ? { ok: false, code: 'page_empty', pageWakeAttempted: true }
      : { ok: true });
  const desktop = new GrokDesktop();
  await Promise.all([desktop.native(['grok-chat-peek']), desktop.native(['list-chats'])]);
  t.mock.timers.tick(59_999);
  await desktop.native(['list-chats']);
  await desktop.native(['grok-chat-read']);
  await desktop.native(['grok-chat-peek']);
  t.mock.timers.tick(1);
  await desktop.native(['list-chats']);
  assert.deepEqual(run.mock.calls.map(c => c.arguments[0]), [
    ['grok-chat-peek', '--wake-page'], ['list-chats'], ['list-chats'],
    ['grok-chat-read', '--wake-page'], ['grok-chat-peek'], ['list-chats', '--wake-page'],
  ]);
});

test('Grok only spends the wake budget on an actual attempt, even when recovery succeeds', async t => {
  const run = t.mock.method(DesktopAutomation.prototype, 'run', async (args: string[]) =>
    args[0] === 'list-chats' ? { ok: true, pageWakeAttempted: true } : { ok: false, code: 'wrong_chat' });
  const desktop = new GrokDesktop();
  await desktop.native(['grok-chat-peek']);
  await desktop.native(['list-chats']);
  await desktop.native(['grok-chat-peek']);
  assert.deepEqual(run.mock.calls.map(c => c.arguments[0]), [
    ['grok-chat-peek', '--wake-page'], ['list-chats', '--wake-page'], ['grok-chat-peek'],
  ]);
});

test('Grok renews desktop warmth from cached lists and session activity', async t => {
  const warm = t.mock.method(DesktopAutomation.prototype, 'keepWarm', () => {});
  const read = t.mock.method(grokDesktop, 'native', async (_args: string[]) => ({ ok: true, chats: ['Existing chat'] }));
  const host = new PluginHost();
  await setupGrok({ config: {}, registerEngine: engine => host.register(engine), registerAsset: () => {} });
  const engine = host.get('grok');
  assert.equal((await engine.list()).length, 1);
  assert.equal((await engine.list()).length, 1);
  assert.deepEqual(read.mock.calls.map(call => call.arguments[0]), [['list-chats']]);
  engine.keepWarm?.();
  assert.equal(warm.mock.callCount(), 3);
});

test('a native chat is explicitly activated on selection and user messages do not create fake runs', async () => {
  const host = new PluginHost(), read: boolean[] = [], delivered: string[] = [];
  host.register({
    id: 'native-chat', label: 'Native Chat', capabilities: { create: false },
    list: () => [], models: () => [], status: () => ({ connected: true }),
    create: () => { throw Error('not supported'); }, send: () => { throw Error('not a run'); },
    read: (id, options) => {
      read.push(options?.activate === true);
      return { session: new UnifiedSession({ id, engine: 'native-chat' }), turns: [] };
    },
    blocked: id => id === 'duplicate' ? 'Ambiguous chat' : '',
    postMessage: (id, input) => {
      delivered.push(id + ':' + input.prompt);
      return { status: 'sent' };
    },
  });
  const context = await createApp({ host });
  const server = context.app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const root = `http://127.0.0.1:${address.port}/api/sessions/native-chat/`;
  const post = (id: string) => fetch(root + id + '/messages', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: 'hello' }),
  });
  try {
    const opened = await fetch(root + 'target');
    assert.equal(opened.status, 200);
    assert.deepEqual(read, [true]);
    assert.equal((await post('duplicate')).status, 409);
    const sent = await post('target');
    assert.equal(sent.status, 202);
    assert.deepEqual(await sent.json(), { status: 'sent' });
    assert.deepEqual(delivered, ['target:hello']);
    assert.equal((await (await fetch(root + 'target')).json() as { activeTurn: unknown }).activeTurn, null);
  } finally {
    server.close();
    await context.dispose();
  }
});

test('grok macOS helper compiles cleanly with draft cleanup and group working-label support', async () => {
  if (process.platform !== 'darwin') return;
  const ax = new DesktopAutomation({ engine: 'grok', label: 'Grok Bot' });
  const bin = await ax.helper();
  assert.ok(bin && bin.length > 0, 'grok Swift helper compiled');
});
