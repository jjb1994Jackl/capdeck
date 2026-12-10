import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { get, parseJson, str } from '../shared/guards.js';
import { BoundedLines, SKIPPED_LINE } from './services/bounded-lines.js';
import { LocalConversations, localCapabilities, type RequestTurn } from './services/local-conversations.js';
import { secureEnv, type EngineConfig } from './services/profile-config.js';

export interface AcpEntry {
  id: string; label: string; short: string; layer: string; protocol: string;
  bin: string; args: readonly string[]; knownPaths: readonly string[]; loginHint: string; requiresArgs: boolean; output?: string;
}
export function findExecutable(entry: AcpEntry, settings: EngineConfig = {}, env = process.env, home = homedir()) {
  if (env.ACC_CHILD_AGENT === '1') return;
  const name = settings.bin ?? entry.bin;
  const suffixes = process.platform === 'win32' ? ['', '.exe'] : [''];
  const known = settings.bin ? [] : entry.knownPaths.map(value => value.startsWith('~/') ? path.join(home, value.slice(2)) : value);
  const candidates = path.isAbsolute(name) ? [name] : [
    ...(env.PATH ?? '').split(path.delimiter).filter(path.isAbsolute).map(dir => path.join(dir,name)), ...known,
  ];
  for (const candidate of candidates) for (const suffix of suffixes) {
    const file = candidate + suffix;
    try { accessSync(file, constants.X_OK); if (statSync(file).isFile()) return file; } catch { /* Next candidate. */ }
  }
}
function forceStop(child: ChildProcessWithoutNullStreams) {
  if (!child.pid) return;
  try {
    if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
    else if (child.exitCode === null && child.signalCode === null) {
      const kill = spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
      const killChild = () => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      };
      kill.on('error', killChild);
      kill.on('exit', code => { if (code) killChild(); });
    }
  } catch { /* Already closed. */ }
}

class Rpc {
  private requestId = 0;
  private pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private failed?: Error;
  private lines = new BoundedLines(4 * 1024 * 1024);
  session?: string;
  onText?: (text: string) => void;
  constructor(private child: ChildProcessWithoutNullStreams) {
    child.stdout.on('data', (chunk: Buffer) => {
      try {
        for (const line of this.lines.write(chunk)) {
          if (line === SKIPPED_LINE) throw new Error('ACP frame exceeded the size limit');
          if (line.trim()) this.receive(parseJson(line));
        }
      } catch { this.fail('Invalid ACP stream'); }
    });
    child.on('close', () => this.fail('ACP process exited'));
    child.on('error', () => this.fail('ACP process could not start'));
    child.stdin.on('error', () => this.fail('ACP input closed'));
    child.stdout.on('error', () => this.fail('ACP output closed'));
    child.stderr.on('error', () => {});
    child.stderr.resume();
  }
  private receive(value: unknown) {
    if (get(value,'jsonrpc') !== '2.0') throw new Error('Invalid RPC version');
    const id = get(value,'id'), method = get(value,'method');
    if (typeof method === 'string') {
      if (typeof id === 'string' || typeof id === 'number') {
        if (method === 'session/request_permission') this.write({ id, result: { outcome: { outcome: 'cancelled' } } });
        else this.write({ id, error: { code: -32601, message: 'Client method unavailable' } });
        return;
      }
      const update = get(value,'params','update');
      if (method === 'session/update' && this.session && get(value,'params','sessionId') === this.session && get(update,'sessionUpdate') === 'agent_message_chunk') {
        const text = str(get(update,'content','text'));
        if (text) this.onText?.(text);
      }
      return;
    }
    if (typeof id !== 'number') return;
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    if (get(value,'error') !== undefined) pending.reject(new Error('ACP request failed'));
    else pending.resolve(get(value,'result'));
  }
  private write(message: object) {
    if (!this.child.stdin.destroyed && !this.child.stdin.writableEnded) this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  }
  notify(method: string, params: object) { this.write({ method, params }); }
  call(method: string, params: object): Promise<unknown> {
    if (this.failed) return Promise.reject(this.failed);
    const id = ++this.requestId;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.write({ id, method, params }); });
  }
  fail(message: string) {
    if (this.failed) return;
    this.failed = new Error(message);
    for (const request of this.pending.values()) request.reject(this.failed);
    this.pending.clear();
  }
}

function promptWithHistory(turn: RequestTurn) {
  let context = '';
  for (const entry of turn.history.slice(-12).reverse()) {
    if (entry.status !== 'completed') continue;
    const prior = `User: ${entry.prompt}\nAssistant: ${entry.reply}\n\n`;
    if (context.length + prior.length > 40_000) break;
    context = prior + context;
  }
  return context ? `Conversation history:\n${context}Current request:\n${turn.input.prompt}` : turn.input.prompt;
}

async function oneshot(child: ChildProcessWithoutNullStreams, turn: RequestTurn, stdin: string | undefined, output?: string) {
  child.stderr.on('error', () => {});
  child.stderr.resume();
  child.stdin.on('error', () => {});
  const finished = new Promise<void>((resolve, reject) => {
    const utf8 = new StringDecoder('utf8');
    let json = '', bytes = 0;
    const append = (text: string) => {
      if (!text || turn.signal.aborted) return;
      try {
        if (output === 'json-response') {
          bytes += Buffer.byteLength(text);
          if (bytes > 4 * 1024 * 1024) throw new Error('CLI JSON exceeded the size limit');
          json += text;
        } else turn.delta(text);
      } catch { reject(new Error('CLI output exceeded the size limit')); }
    };
    child.on('error', () => reject(new Error('CLI process could not start')));
    child.stdout.on('error', () => reject(new Error('CLI output could not be read')));
    child.stdout.on('data', (chunk: Buffer) => append(utf8.write(chunk)));
    child.on('close', code => {
      append(utf8.end());
      if (code !== 0) { reject(new Error('CLI process failed')); return; }
      if (output === 'json-response' && !turn.signal.aborted) {
        try {
          const reply = str(get(parseJson(json),'response'));
          if (reply === undefined) throw new Error('Missing response field');
          turn.delta(reply);
        } catch { reject(new Error('Invalid CLI JSON response')); return; }
      }
      resolve();
    });
    child.stdin.end(stdin);
  });
  await finished;
}

async function run(entry: AcpEntry, settings: EngineConfig, turn: RequestTurn, timeoutMs: number) {
  turn.signal.throwIfAborted();
  const file = findExecutable(entry, settings);
  if (!file || (entry.requiresArgs && !settings.args?.length)) throw new Error('CLI executable or launch arguments are unavailable');
  const args = settings.args ?? entry.args;
  const viaStdin = !args.includes('{prompt}');
  const usesNativeHistory = args.includes('{sessionId}');
  const prompt = usesNativeHistory ? turn.input.prompt : promptWithHistory(turn);
  const expanded = entry.protocol === 'cli-oneshot' ? args.map(arg => arg === '{prompt}' ? prompt : arg === '{sessionId}' ? turn.id : arg) : [...args];
  const env = { ...process.env, ...(settings.envFile ? secureEnv(settings.envFile) : {}), ACC_CHILD_AGENT: '1' };
  let child: ChildProcessWithoutNullStreams;
  try { child = spawn(file, expanded, { cwd: turn.cwd, env, detached: process.platform !== 'win32', windowsHide: true }); }
  catch { throw new Error('CLI process could not start'); }
  const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    forceStop(child);
  };
  const rpc = entry.protocol === 'acp' ? new Rpc(child) : undefined;
  let cancelGrace: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    if (rpc?.session) {
      rpc.notify('session/cancel', { sessionId: rpc.session });
      cancelGrace = setTimeout(() => { rpc.fail('ACP request cancelled'); stop(); }, 250);
    } else { rpc?.fail('ACP request cancelled'); stop(); }
  };
  turn.signal.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => { rpc?.fail('ACP request timed out'); stop(); }, timeoutMs);
  try {
    if (!rpc) { await oneshot(child, turn, viaStdin ? prompt : undefined, entry.output); return undefined; }
    const ready = await rpc.call('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'agent-control-center', version: '1' } });
    if (get(ready,'protocolVersion') !== 1) throw new Error('Unsupported ACP protocol version');
    const created = await rpc.call('session/new', { cwd: turn.cwd, mcpServers: [] });
    const sessionId = str(get(created,'sessionId'));
    if (!sessionId) throw new Error('ACP session id is missing');
    rpc.session = sessionId;
    rpc.onText = turn.delta;
    turn.signal.throwIfAborted();
    const response = await rpc.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: promptWithHistory(turn) }] });
    if (get(response,'stopReason') === 'refusal') throw new Error('ACP request was refused');
    if (!str(get(response,'stopReason'))) throw new Error('ACP stop reason is missing');
    return undefined;
  } finally {
    clearTimeout(timer);
    clearTimeout(cancelGrace);
    turn.signal.removeEventListener('abort', cancel);
    stop();
    // The process, not the taskkill launcher, must release its cwd and pipes.
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_resolve, reject) => {
      deadline = setTimeout(() => {
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
        reject(new Error('CLI process did not close after termination'));
      }, 2500);
    });
    try { await Promise.race([closed, timedOut]); }
    finally { clearTimeout(deadline); }
  }
}

export class AcpBridge extends LocalConversations {
  readonly capabilities = localCapabilities;
  readonly prefix: string;
  constructor(readonly entry: AcpEntry, readonly settings: EngineConfig, dataDir: string, timeoutMs = 15 * 60_000) {
    super(entry.id, entry.label, dataDir, turn => run(entry, settings, turn, timeoutMs));
    this.prefix = entry.short;
  }
  status() { return { connected: !!findExecutable(this.entry, this.settings) && (!this.entry.requiresArgs || !!this.settings.args?.length) }; }
  models() { return []; }
}
