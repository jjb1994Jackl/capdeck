import express, { type Express, type RequestHandler } from 'express';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, opendir, realpath, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { orchestrationProfile, type AccProfileConfig } from './profile-config.js';
import { bag, get, list, str } from '../../shared/guards.js';

const localHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);
const localPeers = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const hostAllowed = (hostname: string): boolean => {
  const h = (hostname || '').toLowerCase();
  if (localHosts.has(h)) return true;
  const rules = (process.env.ACC_ALLOWED_HOSTS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  return rules.some(rule => rule.startsWith('*.') ? (h.endsWith(rule.slice(1)) && h.length > rule.length - 1) : h === rule);
};
const previewTypes = new Map([['.md', 'text/plain; charset=utf-8'], ['.json', 'application/json; charset=utf-8'], ['.png', 'image/png'], ['.jpg', 'image/jpeg']]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

class ProxyError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
const denied = () => new ProxyError(403, '仅可预览指定运营目录中的 md、png、jpg 或 json 文件');
function field(value: unknown, name: string, limit: number, optional = false): string {
  if (optional && (value == null || value === '')) return '';
  if (typeof value !== 'string' || !value.trim() || [...value].length > limit) {
    throw new ProxyError(400, `${name}需为 1–${limit} 字的文本`);
  }
  return value.trim();
}

const configCache = new Map<string, { stamp: string; value: { url: string; key: string; secrets: string[] } }>();

async function localConfig(home: string, role: 'source' | 'owner') {
  const invalid = () => new ProxyError(503, '请检查本机 agent-autoloop 的私有配置和服务状态');
  try {
    const configPath = path.join(home, '.agent-autoloop/config.json');
    const info = await stat(configPath);
    if (!info.isFile() || info.size > 128 * 1024 || (process.platform !== 'win32' &&
        ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()))) throw invalid();
    const stamp = `${info.mtimeMs}:${info.size}:${info.ino}`;
    const cacheKey = `${configPath}:${role}`;
    const cached = configCache.get(cacheKey);
    if (cached && cached.stamp === stamp) return cached.value;
    const file = await open(configPath, constants.O_RDONLY | constants.O_NOFOLLOW);
    let data: unknown;
    try {
      const opened = await file.stat();
      if (!opened.isFile() || opened.size > 128 * 1024 || (process.platform !== 'win32' &&
          ((opened.mode & 0o077) !== 0 || opened.uid !== process.getuid?.()))) throw invalid();
      data = JSON.parse(await file.readFile('utf8'));
    } finally { await file.close(); }
    const url = new URL(str(get(data, 'url')) || '');
    if (!localHosts.has(url.hostname) || !['http:', 'https:'].includes(url.protocol) ||
        url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw invalid();
    const owner = str(get(data, 'owner')), source = str(get(data, 'source', 'key'));
    const key = role === 'owner' ? owner : get(data, 'source', 'name') === 'console' && source;
    if (!key) throw invalid();
    const channelKeys = Object.values(bag(get(data, 'channels')) || {}).map(channel => str(get(channel, 'key')));
    const secrets = [owner, source, str(get(data, 'worker', 'key')), ...channelKeys].filter((s): s is string => Boolean(s));
    const value = { url: url.origin, key, secrets };
    configCache.set(cacheKey, { stamp, value });
    return value;
  } catch { throw invalid(); }
}

async function hub(home: string, role: 'source' | 'owner', endpoint: string, body?: unknown): Promise<unknown> {
  const { url, key, secrets } = await localConfig(home, role);
  try {
    const response = await fetch(url + endpoint, {
      method: body === undefined ? 'GET' : 'POST', redirect: 'error',
      headers: { authorization: 'Bearer ' + key, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(8000),
    });
    // The owner's state can contain signed card URLs. All decisions here go through 4100.
    const json = JSON.parse(await response.text(), (name: string, value: unknown) => {
      if (/^(?:token|secret|authorization|password|owner|apiKey)$/i.test(name)) return undefined;
      if (typeof value !== 'string') return value;
      let safe = value.replace(/https?:\/\/[^\s"<>]+\/c\/[A-Za-z0-9_-]+/g, '[审批链接已隐藏]');
      for (const secret of secrets) safe = safe.replaceAll(secret, '[凭据已隐藏]');
      return safe;
    }) as unknown;
    if (!response.ok) {
      const message = str(get(json, 'error')) || '编排服务拒绝了请求';
      throw new ProxyError(response.status, message);
    }
    return json;
  } catch (err) {
    if (err instanceof ProxyError) throw err;
    throw new ProxyError(503, '无法连接本机编排服务或响应无效');
  }
}

function within(root: string, name: string) {
  const relative = path.relative(root, name);
  return Boolean(relative) && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}
// Canonicalize the home once, then require the entire allowed folder path to match it.
// In particular, a symlink at 'outputs' must not silently redefine a preview root.
async function canonicalRoot(home: string, root: string): Promise<string> {
  const expected = within(home, root) ? path.join(await realpath(home), path.relative(home, root)) : root;
  if (await realpath(root) !== expected) throw denied();
  return expected;
}

const maxMissionFiles = 32;
type MissionDirCache = { dirs: Array<{ dir: string; stamp: string }>; files: string[] };
const missionFilesCache = new Map<string, MissionDirCache>();

async function dirStamp(dir: string): Promise<string | null> {
  try {
    const info = await stat(dir, { bigint: true });
    return info.isDirectory() ? `${info.dev}:${info.ino}:${info.mtimeNs}` : null;
  } catch { return null; }
}

async function missionFiles(root: string, boundary: string, id: string): Promise<string[]> {
  const mission = path.join(boundary, 'missions', id);
  const cacheKey = `${root}\0${mission}`;
  const cached = missionFilesCache.get(cacheKey);
  if (cached) {
    let valid = true;
    for (const item of cached.dirs) {
      if (await dirStamp(item.dir) !== item.stamp) { valid = false; break; }
    }
    if (valid) return cached.files;
    missionFilesCache.delete(cacheKey);
  }
  const dirs = [{ dir: mission, depth: 0 }];
  const trackedDirs: Array<{ dir: string; stamp: string }> = [];
  const files: string[] = [];
  let inspected = 0;
  // Bound both the directory walk and the response on a regularly refreshed dashboard.
  for (let index = 0; index < dirs.length && inspected < 256 && files.length < maxMissionFiles; index++) {
    const { dir, depth } = dirs[index]!;
    try {
      if (await realpath(dir) !== dir) continue;
      const stamp = await dirStamp(dir);
      if (stamp) trackedDirs.push({ dir, stamp });
      for await (const entry of await opendir(dir)) {
        if (++inspected > 256 || files.length >= maxMissionFiles) break;
        if ((depth === 0 && entry.name === 'inputs') || entry.name.startsWith('.') || /[\x00-\x1f\\]/.test(entry.name)) continue;
        const name = path.join(dir, entry.name);
        if (entry.isDirectory() && depth < 3 && dirs.length < 32) {
          dirs.push({ dir: name, depth: depth + 1 });
        } else if (entry.isFile() && previewTypes.has(path.extname(name).toLowerCase())) {
          // Check ancestors again before publishing a name from a directory which may have moved.
          if (await realpath(name).catch(() => '') === name) files.push(path.join(root, path.relative(boundary, name)));
        }
      }
    } catch { /* Missing or unreadable task folders do not take the dashboard offline. */ }
  }
  const sorted = files.sort();
  if (trackedDirs.length > 0) {
    if (missionFilesCache.size >= 256) missionFilesCache.clear();
    missionFilesCache.set(cacheKey, { dirs: trackedDirs, files: sorted });
  }
  return sorted;
}

async function missionArtifacts(home: string, snapshot: unknown, artifactFolders: string[]): Promise<Record<string, string[]>> {
  const ids = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === 'string' && uuid.test(value) && ids.size < 80) ids.add(value);
  };
  for (const card of [...list(get(snapshot, 'cards')), ...list(get(snapshot, 'recentCards'))]) add(get(card, 'lane'));
  for (const run of list(get(snapshot, 'runs'))) {
    for (const event of list(get(run, 'events'))) add(get(event, 'subject'));
  }
  if (!ids.size) return {};
  const roots = await Promise.all(artifactFolders.map(async root => {
    try { return { root, boundary: await canonicalRoot(home, root) }; } catch { return null; }
  }));
  const entries = await Promise.all([...ids].map(async id => {
    const files = await Promise.all(roots.map(root => root ? missionFiles(root.root, root.boundary, id) : []));
    return [id, files.flat().sort().slice(0, maxMissionFiles)] as const;
  }));
  return Object.fromEntries(entries);
}
const artifact: (home: string, roots: () => string[]) => RequestHandler = (home, folders) => async (req, res) => {
  const value = req.query.path;
  if (typeof value !== 'string' || !value || /[\x00-\x1f\\]/.test(value) || value.split('/').includes('..')) throw denied();
  const filename = value.startsWith('~/') ? path.join(home, value.slice(2)) : value;
  if (!path.isAbsolute(filename)) throw denied();
  const roots = folders();
  const root = roots.find(folder => within(folder, filename));
  const type = previewTypes.get(path.extname(filename).toLowerCase());
  if (!root || !type) throw denied();
  try {
    const boundary = await canonicalRoot(home, root);
    const verifiedPath = async () => {
      const real = await realpath(filename);
      if (!within(boundary, real) || previewTypes.get(path.extname(real).toLowerCase()) !== type) throw denied();
      return real;
    };
    const canonical = await verifiedPath();
    const file = await open(canonical, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      const checked = await stat(await verifiedPath());
      if (!info.isFile() || checked.dev !== info.dev || checked.ino !== info.ino) throw denied();
      res.set({ 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" });
      res.set('Content-Length', String(info.size));
      if (info.size === 0 || req.method === 'HEAD') res.end();
      else await pipeline(file.createReadStream({ autoClose: false, end: info.size - 1 }), res);
    } finally { await file.close(); }
  } catch (err) {
    if (err instanceof ProxyError) throw err;
    if (get(err, 'code') === 'ENOENT') throw new ProxyError(404, '预览文件不存在');
    throw denied();
  }
};

export function mountAutoloop(app: Express, home = os.homedir(), options: { profile?: () => AccProfileConfig } = {}) {
  const config = options.profile ?? (() => orchestrationProfile(home));
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const isLocalPeer = localPeers.has(req.socket.remoteAddress || '');
    const proto = isLocalPeer && req.get('x-forwarded-proto') === 'https' ? 'https' : req.protocol;
    if (!isLocalPeer || !hostAllowed(req.hostname) ||
        req.get('Sec-Fetch-Site') === 'cross-site' || (req.get('origin') && req.get('origin') !== `${proto}://${req.get('host')}`)) {
      return res.status(403).json({ error: '编排 API 仅限本机同源访问' });
    }
    if (req.method === 'POST' && !req.is('application/json')) return res.status(415).json({ error: '请发送 JSON 请求' });
    next();
  });
  router.get('/artifact', artifact(home, () => config().artifactRoots));
  router.get('/presets', (_req, res) => {
    const profile = config();
    res.json({ presets: profile.blueprints, artifactRoots: profile.artifactRoots, workflow: profile.workflow,
      artifactAliases: profile.artifactRoots.filter(root => within(home, root)).map(root => '~/' + path.relative(home, root)) });
  });
  router.get('/state', async (_req, res) => {
    const snapshot = await hub(home, 'owner', '/v1/state');
    if (!Array.isArray(get(snapshot, 'runs')) || !Array.isArray(get(snapshot, 'lines')) || !Array.isArray(get(snapshot, 'cards'))) {
      throw new ProxyError(502, '编排状态响应缺少轮次、规则或卡片');
    }
    const fields = ['now', 'timezone', 'totals', 'cards', 'recentCards', 'runs', 'lines', 'channels', 'agents', 'timers', 'pauses'];
    res.json({ online: true, ...Object.fromEntries(fields.map(name => [name, get(snapshot, name)])),
      artifactsByMission: await missionArtifacts(home, snapshot, config().artifactRoots) });
  });
  router.post('/missions', async (req, res) => {
    const preset = field(get(req.body, 'preset'), '预设', 50);
    if (!config().blueprints.includes(preset)) throw new ProxyError(400, '请选择有效任务预设');
    const title = field(get(req.body, 'title'), '标题', 200);
    const instruction = field(get(req.body, 'instruction'), '指令', 4000);
    const targetDir = field(get(req.body, 'targetDir'), '产出目录', 500, true);
    const detail = JSON.stringify({ preset, title, instruction, ...(targetDir && { targetDir }) });
    if ([...detail].length > 4000) throw new ProxyError(400, '任务资料超过中台单事件 4000 字上限');
    const missionId = req.get('Idempotency-Key') ?? randomUUID();
    if (!uuid.test(missionId)) throw new ProxyError(400, 'Idempotency-Key 应为 UUID');
    const ack = await hub(home, 'source', '/v1/events', { id: 'mission:' + missionId, type: 'mission.new', subject: missionId, summary: title, detail });
    res.json({ ...bag(ack), missionId });
  });
  router.param('id', (_req, _res, next, id: string) =>
    /^[1-9][0-9]*$/.test(id) && Number.isSafeInteger(Number(id)) ? next() : next(new ProxyError(400, '无效的编号')));
  router.get('/runs/:id/why', async (req, res) => {
    const facts = await hub(home, 'owner', `/v1/runs/${req.params.id}/why`);
    // Full projection rows include private configuration and plugin options. A timeline needs only public evidence.
    res.json(list(facts).map(fact => ({
      seq: get(fact, 'seq'), at: get(fact, 'at'), type: get(fact, 'type'),
      changes: list(get(fact, 'changes')).filter(change => ['events','runs','cards','run_events','deliveries'].includes(String(get(change, 'table')))).map(change => ({
        table: get(change, 'table'), key: get(change, 'key'),
        row: Object.fromEntries(['rule','source','type','subject','summary','state','title','error','session'].map(name => [name, get(change, 'row', name)])),
      })),
    })));
  });
  router.post('/runs/:id/cancel', async (req, res) => { res.json(await hub(home, 'owner', `/v1/runs/${req.params.id}/cancel`, {})); });
  router.post('/cards/:id/answer', async (req, res) => {
    const choice = get(req.body, 'choice'), words = get(req.body, 'text');
    if (choice !== undefined && (words !== undefined || !Number.isSafeInteger(choice) || Number(choice) < 0)) {
      throw new ProxyError(400, '请选择一项或单独填写修改意见');
    }
    const body = choice === undefined ? { text: field(words, '修改意见', 4000) } : { choice };
    res.json(await hub(home, 'owner', `/v1/cards/${req.params.id}/answer`, body));
  });
  router.post('/cards/:id/resolve', async (req, res) => {
    res.json(await hub(home, 'owner', `/v1/cards/${req.params.id}/resolve`, { reason: field(get(req.body, 'reason'), '处理结果', 1000) }));
  });
  for (const action of ['run', 'pause', 'resume']) {
    router.post('/rules/:name/' + action, async (req, res) => {
      const name = req.params.name;
      if (typeof name !== 'string' || !name || name === '.' || name === '..' || /[\/\\%?#\x00-\x1f]/.test(name) || name.length > 200) throw new ProxyError(400, '规则名无效');
      const reason = action === 'resume' ? '' : field(get(req.body, 'reason'), '原因', 1000, true);
      const subject = action === 'run' ? field(get(req.body, 'subject'), '任务编号', 100, true) : '';
      res.json(await hub(home, 'owner', `/v1/rules/${encodeURIComponent(name)}/${action}`, { ...(reason && { reason }), ...(subject && { subject }) }));
    });
  }
  router.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent || res.destroyed) return next(err);
    res.status(err instanceof ProxyError ? err.status : 500).json({
      ...(req.path === '/state' && { online: false }),
      error: err instanceof ProxyError ? err.message : '编排请求处理失败',
    });
  });
  app.use('/api/autoloop', router);
}
