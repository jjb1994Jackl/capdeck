import { get, list, num, parseJson, str } from '../shared/guards.js';
import { BoundedLines, SKIPPED_LINE } from './services/bounded-lines.js';
import { LocalConversations, localCapabilities, type RequestTurn, type Tokens } from './services/local-conversations.js';
import { secureEnv, type EngineConfig } from './services/profile-config.js';

export interface Provider { id: string; label: string; layer: string; baseUrl: string; keyEnv: string; models: readonly string[] }
export function providerKey(provider: Provider, settings: EngineConfig) {
  if (!provider.keyEnv) return undefined;
  return process.env[provider.keyEnv] || (settings.envFile ? secureEnv(settings.envFile)[provider.keyEnv] : undefined);
}
function tokenCount(value: unknown) {
  const n = num(value);
  return n !== undefined && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

async function complete(provider: Provider, settings: EngineConfig, turn: RequestTurn, timeoutMs: number, request: typeof fetch) {
  const key = providerKey(provider,settings);
  const allowed = [settings.model, ...provider.models];
  const model = turn.input.model && allowed.includes(turn.input.model) ? turn.input.model : settings.model ?? provider.models[0];
  if (provider.keyEnv && !key || !model) throw new Error('Configure the provider credentials and model before sending');
  const target = new URL(provider.baseUrl.replace(/\/$/, '') + '/chat/completions');
  if (target.username || target.password || target.search || target.hash ||
      (target.protocol !== 'https:' && !(target.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(target.hostname)))) throw new Error('Invalid provider endpoint');
  const messages: Array<{ role: string; content: string }> = [{ role: 'user', content: turn.input.prompt }];
  let bytes = Buffer.byteLength(turn.input.prompt);
  for (const previous of turn.history.slice(-32).reverse()) {
    if (previous.status !== 'completed') continue;
    bytes += Buffer.byteLength(previous.prompt) + Buffer.byteLength(previous.reply);
    if (bytes > 512 * 1024) break;
    messages.unshift({ role: 'user', content: previous.prompt }, { role: 'assistant', content: previous.reply });
  }
  const signal = AbortSignal.any([turn.signal, AbortSignal.timeout(timeoutMs)]);
  let res;
  try {
    const headers: Record<string,string> = { 'content-type': 'application/json' };
    if (key) headers.authorization = 'Bearer ' + key;
    res = await request(target, { method: 'POST', headers, body: JSON.stringify({
      model, messages, stream: true,
      ...(!['api-ollama','api-minimax'].includes(provider.id) ? { stream_options: { include_usage: true } } : {}),
    }), signal, redirect: 'error' });
  } catch { throw new Error(signal.aborted ? 'Provider request cancelled or timed out' : 'Provider connection failed'); }
  if (!res.ok || !res.body || !res.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream')) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`Provider did not return an SSE stream (HTTP ${res.status})`);
  }
  const reader = res.body.getReader(), lines = new BoundedLines(1024 * 1024, true);
  let data: string[] = [], dataSize = 0, tokens: Tokens | undefined, ended = false, finished = false;
  const frame = () => {
    if (!data.length) return;
    const value = data.join('\n');
    data = []; dataSize = 0;
    if (value === '[DONE]') { ended = true; return; }
    const item = parseJson(value);
    if (get(item,'error')) throw new Error('Provider stream returned an error');
    const raw = get(item,'usage');
    const input = tokenCount(get(raw,'prompt_tokens')), output = tokenCount(get(raw,'completion_tokens'));
    if (input !== undefined && output !== undefined) tokens = { input, output, total: tokenCount(get(raw,'total_tokens')) ?? input + output };
    for (const choice of list(get(item,'choices')).slice(0,1)) {
      const text = str(get(choice,'delta','content'));
      if (text) turn.delta(text);
      if (str(get(choice,'finish_reason'))) finished = true;
    }
  };
  try {
    while (!ended) {
      const chunk = await reader.read();
      if (chunk.done) { frame(); break; }
      for (const line of lines.write(Buffer.from(chunk.value))) {
        if (line === SKIPPED_LINE) throw new Error('Provider SSE line exceeded the size limit');
        if (!line) frame();
        else if (line.startsWith('data:')) {
          const value = line.slice(5).replace(/^ /,'');
          dataSize += value.length + 1;
          if (dataSize > 1024 * 1024) throw new Error('Provider SSE frame exceeded the size limit');
          data.push(value);
        }
        if (ended) break;
      }
    }
    if (!ended && !finished) throw new Error('Provider stream ended before completion');
    return tokens;
  } catch {
    throw new Error(signal.aborted ? 'Provider request cancelled or timed out' : 'Provider stream failed');
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

export class OpenAICompatBridge extends LocalConversations {
  readonly capabilities = { ...localCapabilities, cwd: false, models: true };
  constructor(readonly provider: Provider, readonly settings: EngineConfig, dataDir: string, timeoutMs = 120_000, request = fetch) {
    super(provider.id, provider.label, dataDir, turn => complete(provider,settings,turn,timeoutMs,request));
  }
  status() {
    try { return { connected: (!!this.settings.model || !!this.provider.models.length) && (!this.provider.keyEnv || !!providerKey(this.provider,this.settings)) }; }
    catch { return { connected: false }; }
  }
  models() { return [...new Set([...(this.settings.model ? [this.settings.model] : []), ...this.provider.models])].map(id => ({ id, name: id })); }
}
