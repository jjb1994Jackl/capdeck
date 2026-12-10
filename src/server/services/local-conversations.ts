import { randomUUID } from 'node:crypto';
import { appendFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { Capabilities, CreateInput, History, SendInput, UnifiedSession, UnifiedTurn, Usage } from '../../shared/contract.js';
import { failure, get, list, num, parseJson, str } from '../../shared/guards.js';
import { EngineEvents } from '../types.js';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const maxFileBytes = 32 * 1024 * 1024;
const maxAnswerBytes = 2 * 1024 * 1024;
interface Header { id: string; title: string; cwd: string; at: number }
export interface Tokens { input: number; output: number; total: number }
interface Entry { id: string; prompt: string; reply: string; at: number; end: number; status: 'completed' | 'failed' | 'interrupted'; tokens?: Tokens }
export interface RequestTurn {
  id: string;
  input: SendInput;
  cwd: string;
  history: readonly Entry[];
  signal: AbortSignal;
  delta: (text: string) => void;
}
export const localCapabilities = { send: true, create: true, interrupt: true, cwd: true, models: false, permissions: false, passiveActivity: true, desktopQueue: false } satisfies Capabilities;

export class LocalConversations {
  private readonly directory: string;
  private readonly active = new Map<string, { controller: AbortController; promise: Promise<void>; id: string }>();
  private readonly totals: Tokens = { input: 0, output: 0, total: 0 };
  private hasUsage = false;

  constructor(readonly id: string, readonly label: string, dataDir: string, private readonly execute: (turn: RequestTurn) => Promise<Tokens | undefined>) {
    this.directory = path.join(dataDir, id);
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    for (const file of readdirSync(this.directory)) {
      const id = file.endsWith('.jsonl') && file.slice(0, -6);
      if (id) for (const entry of this.entries(id)?.entries ?? []) this.sum(entry.tokens);
    }
  }

  private file(id: string) { return path.join(this.directory, id + '.jsonl'); }
  private entries(id: string): { header: Header; entries: Entry[] } | undefined {
    if (!uuid.test(id)) return;
    try {
      const file = this.file(id);
      const info = lstatSync(file);
      if (!info.isFile() || info.size > maxFileBytes) return;
      const [first, ...rest] = readFileSync(file, 'utf8').split('\n');
      if (!first) return;
      const header: unknown = parseJson(first);
      const title = str(get(header,'title')), cwd = str(get(header,'cwd')), at = num(get(header,'at'));
      if (title === undefined || !cwd || !Number.isFinite(at) || at === undefined || get(header,'id') !== id) return;
      const entries: Entry[] = [];
      for (const line of rest) {
        if (!line) continue;
        try {
          const row = parseJson(line);
          const turn = str(get(row,'id')), prompt = str(get(row,'prompt')), reply = str(get(row,'reply'));
          const at = num(get(row,'at')), end = num(get(row,'end')), status = get(row,'status');
          if (!turn || prompt === undefined || reply === undefined || at === undefined || end === undefined || (status !== 'completed' && status !== 'failed' && status !== 'interrupted')) continue;
          const input = num(get(row,'tokens','input')), output = num(get(row,'tokens','output')), total = num(get(row,'tokens','total'));
          const tokens = input !== undefined && output !== undefined && total !== undefined ? { input, output, total } : undefined;
          entries.push({ id: turn, prompt, reply, at, end, status, tokens });
        } catch { /* A partial record from a crash is ignored. */ }
      }
      return { header: { id, title, cwd, at }, entries };
    } catch { return undefined; }
  }

  private session(header: Header, last?: Entry): UnifiedSession {
    const active = this.active.get(header.id);
    return { id: header.id, title: header.title, cwd: header.cwd, engine: this.id, updatedAt: last?.end ?? header.at,
      status: active ? 'busy' : 'idle', isDesktopActive: false, sendBlocked: '',
      metadata: { latestTurn: last ? { id: last.id, status: last.status, completedAt: last.end, statusEvidence: 'local_jsonl' } : null } };
  }
  list(): UnifiedSession[] {
    return readdirSync(this.directory).flatMap(file => {
      const rows = file.endsWith('.jsonl') ? this.entries(file.slice(0,-6)) : undefined;
      return rows ? [this.session(rows.header, rows.entries.at(-1))] : [];
    }).sort((a,b) => Number(b.updatedAt) - Number(a.updatedAt));
  }
  read(id: string): History {
    const rows = this.entries(id);
    if (!rows) return { session: null, turns: [] };
    const turns = rows.entries.map((e): UnifiedTurn => ({
      id: e.id, userPrompt: e.prompt, userImages: [], timestamp: e.at, status: e.status, statusEvidence: 'local_jsonl', completedAt: e.end,
      messages: e.reply ? [{ id: e.id, text: e.reply, phase: 'final_answer', status: 'completed' }] : [],
      timeline: e.reply ? [{ kind: 'message', id: e.id }] : [], steps: [], artifacts: [], assistantReply: e.reply,
      durationMs: e.end - e.at, workedMs: e.end - e.at,
    }));
    return { session: this.session(rows.header, rows.entries.at(-1)), turns };
  }
  revision(id: string): string | null {
    if (!uuid.test(id)) return null;
    try {
      const info = lstatSync(this.file(id));
      return info.isFile() ? `${info.mtimeMs}:${info.size}:${this.active.get(id)?.id ?? ''}` : null;
    } catch { return null; }
  }
  create(input: CreateInput) {
    const cwd = input.cwd ? path.resolve(input.cwd) : homedir();
    try { if (!statSync(cwd).isDirectory()) throw new Error(); }
    catch { throw failure('Working directory is unavailable', { status: 400 }); }
    const header = { id: randomUUID(), cwd, title: (input.title || input.prompt || this.label).slice(0, 180), at: Date.now() };
    writeFileSync(this.file(header.id), JSON.stringify(header) + '\n', { flag: 'wx', mode: 0o600 });
    return { id: header.id, cwd, started: false };
  }
  send(id: string, input: SendInput) {
    const rows = this.entries(id);
    if (!rows) throw failure('Unknown conversation', { status: 404 });
    if (this.active.has(id)) throw failure('Conversation already has a running turn', { status: 409 });
    if (list(input.attachments).length) throw failure('This engine accepts text prompts only', { status: 400 });
    if (!input.prompt || Buffer.byteLength(input.prompt) > maxAnswerBytes) throw failure('Invalid prompt size', { status: 400 });
    if (statSync(this.file(id)).size > maxFileBytes - (12 * maxAnswerBytes + 4096)) throw failure('Conversation storage limit reached', { status: 409 });
    const controller = new AbortController();
    const emitter = new EngineEvents();
    const turnId = randomUUID();
    emitter.turnId = turnId;
    emitter.on('interrupt', () => controller.abort());
    const at = Date.now();
    let reply = '', bytes = 0;
    const promise = Promise.resolve().then(async () => {
      let status: Entry['status'] = 'completed', tokens: Tokens | undefined, error: Error | undefined;
      try {
        tokens = await this.execute({ id, input, cwd: rows.header.cwd, history: rows.entries, signal: controller.signal, delta: text => {
          controller.signal.throwIfAborted();
          bytes += Buffer.byteLength(text);
          if (bytes > maxAnswerBytes) throw new Error('Engine response exceeded the size limit');
          reply += text;
          emitter.emit('delta', { type: 'agent_message', itemId: turnId, phase: 'final_answer', text });
        } });
        controller.signal.throwIfAborted();
      } catch (err) {
        status = controller.signal.aborted ? 'interrupted' : 'failed';
        error = err instanceof Error ? err : new Error('Engine request failed');
      }
      try {
        appendFileSync(this.file(id), '\n' + JSON.stringify({ id: turnId, at, end: Date.now(), prompt: input.prompt, reply, status, tokens } satisfies Entry) + '\n', { flag: 'a' });
        this.sum(tokens);
      } catch { status = 'failed'; error = new Error('Conversation could not be saved'); }
      this.active.delete(id);
      if (status === 'failed' && emitter.listenerCount('error')) emitter.emit('error', error ?? new Error('Engine request failed'));
      else emitter.emit('completed', { reply, turn: { status } });
    });
    this.active.set(id, { controller, promise, id: turnId });
    return emitter;
  }

  interrupt(id: string) {
    const active = this.active.get(id);
    active?.controller.abort();
    return { pending: !!active };
  }
  async dispose() {
    const active = [...this.active.values()];
    for (const run of active) run.controller.abort();
    await Promise.allSettled(active.map(run => run.promise));
  }
  private sum(tokens?: Tokens) {
    if (!tokens) return;
    this.hasUsage = true;
    this.totals.input += tokens.input;
    this.totals.output += tokens.output;
    this.totals.total += tokens.total;
  }
  usage(): Usage { return { available: this.hasUsage, short: this.hasUsage ? `${this.totals.total} tokens` : undefined, tokens: { ...this.totals } }; }
}
