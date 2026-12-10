#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { remoteInit } from './remote-init.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const profileNames = new Set(['global','cn','hybrid']);
const configFile = () => path.resolve(process.env.ACC_CONFIG_FILE || path.join(homedir(), '.acc','config.json'));
const optionsByCommand = {
  probe: { flag: ['json'], value: ['port'] },
  install: { flag: ['dry-run','autostart','login','no-login','no-open','cn-mirror'], value: ['profile','port','registry','source'] },
  doctor: { flag: ['json'], value: ['port','url'] },
  status: { flag: [], value: ['url'] },
  approvals: { flag: [], value: ['url','card','choice','text'] },
  dispatch: { flag: [], value: ['url','engine','session','preset','prompt','title','target-dir','id','cwd'] },
  'remote-init': { flag: [], value: ['mode','out','port','host','jump-host','ssh-user','reverse-port','bind','tls-cert','tls-key','access-team','access-aud'] },
};

function argsOf(command, argv) {
  const opts = optionsByCommand[command];
  const out = Object.create(null);
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) throw new Error('Use named options. See acc --help.');
    const flag = token.slice(2);
    if (Object.hasOwn(out, flag)) throw new Error('Duplicate option');
    if (opts.flag.includes(flag)) out[flag] = true;
    else if (opts.value.includes(flag) && argv[i + 1] && !argv[i + 1].startsWith('--')) out[flag] = argv[++i];
    else throw new Error('Unknown option or missing value. See acc --help.');
  }
  return out;
}
export function portOf(input = process.env.PORT || '4100') {
  const value = Number(input);
  if (!/^\d+$/.test(String(input)) || !Number.isInteger(value) || value < 1024 || value > 65535) throw new Error('Port must be between 1024 and 65535');
  return value;
}

function executable(name, alternatives = []) {
  const fromPath = (process.env.PATH || '').split(path.delimiter).filter(path.isAbsolute).map(folder => path.join(folder, name));
  for (const candidate of [...fromPath,...alternatives]) for (const ext of process.platform === 'win32' ? ['','.exe','.cmd','.bat'] : ['']) {
    try { accessSync(candidate + ext, constants.X_OK); if (statSync(candidate + ext).isFile()) return true; } catch { /* Continue discovery. */ }
  }
  return false;
}
function listening(port) {
  return new Promise(resolve => {
    const client = net.connect({ port, host: '127.0.0.1', timeout: 180 });
    const done = value => { client.destroy(); resolve(value); };
    client.once('connect', () => done(true)).once('error', () => done(false)).once('timeout', () => done(false));
  });
}
async function probe(port) {
  const config = JSON.parse(readFileSync(path.join(root,'src/server/config/acp-registry.json'),'utf8'));
  const tools = Object.fromEntries(config.map(entry => [entry.id, executable(entry.bin, entry.knownPaths.map(file => file.replace(/^~\//, homedir() + path.sep)))]));
  const apps = {
    codex: ['Codex.app','ChatGPT.app'], claude: ['Claude.app'],
    antigravity: ['Antigravity.app'], grok: ['Grok Bot.app','Grok.app'],
  };
  const desktop = Object.fromEntries(Object.entries(apps).map(([id,names]) => [id, process.platform === 'darwin' && ['/Applications',path.join(homedir(),'Applications')]
    .some(folder => names.some(name => existsSync(path.join(folder,name))))]));
  const detectedAgents = [
    ...Object.entries(desktop).filter(([, ok]) => ok).map(([id]) => id),
    ...Object.entries(tools).filter(([, ok]) => ok).map(([id]) => id),
  ];
  const recommendedProfile = 'hybrid';
  return { platform: process.platform, arch: process.arch, node: process.versions.node, swift: executable('swift'),
    python: executable('python3') || executable('python'), desktop, tools, detectedAgents, port, listening: await listening(port), recommendedProfile };
}
function registryOf(profile, override, cnMirror = false) {
  const zhLocale = /^zh(?:-|_)/i.test(Intl.DateTimeFormat().resolvedOptions().locale);
  const useMirror = cnMirror || profile === 'cn' || (profile === 'hybrid' && zhLocale);
  const url = new URL(override || (useMirror ? 'https://registry.npmmirror.com/' : 'https://registry.npmjs.org/'));
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !/^[a-z0-9/_.-]+$/i.test(url.pathname)) throw new Error('Registry must be a credential-free HTTPS URL');
  return url.href;
}
function atomicConfig(file, settings) {
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, '.config-' + randomUUID());
  try { writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n', { mode: 0o600, flag: 'wx' }); renameSync(tmp,file); }
  finally { rmSync(tmp,{ force: true }); }
}
function readConfig() {
  const file = configFile();
  if (!existsSync(file)) return {};
  const info = lstatSync(file);
  if (!info.isFile() || info.size > 256 * 1024) throw new Error('Invalid profile config file');
  const text = readFileSync(file,'utf8');
  const config = JSON.parse(text);
  const fields = new Set(['profile','locale','enabledEngines','blueprints','artifactRoots','notifications','engines','dataDir','workflow']);
  if (!config || typeof config !== 'object' || Array.isArray(config) || Object.keys(config).some(key => !fields.has(key)))
    throw new Error('Invalid profile config fields');
  if (/"(?:apiKey|token|password|secret|authorization|webhookUrl)"\s*:/i.test(text))
    throw new Error('Profile config must use environment variable references for credentials');
  return config;
}
async function install(opts) {
  const port = portOf(opts.port), probed = await probe(port);
  const profile = opts.profile || readConfig().profile || probed.recommendedProfile;
  if (!profileNames.has(profile)) throw new Error('Choose global, cn, or hybrid');
  if ((opts.autostart || opts.login) && opts['no-login']) throw new Error('Conflicting autostart options');
  if (process.platform !== 'darwin' && (opts.autostart || opts.login)) throw new Error('Autostart installation is available on macOS. Use your local service manager on this platform.');
  const registry = registryOf(profile, opts.registry, !!opts['cn-mirror']);
  const source = path.resolve(opts.source || process.env.ACC_SOURCE_DIR || root);
  const platform = probed.platform;
  const hasFullSource = existsSync(path.join(source,'vite.config.ts')) && existsSync(path.join(source,'package-lock.json'));
  const mac = platform === 'darwin';
  const plan = { profile, port, registry, platform, dryRun: !!opts['dry-run'], config: configFile(), hasFullSource,
    autostart: !!(opts.autostart || opts.login), action: mac ? 'Install local Mac application' : 'Write profile and print native build/start commands' };
  if (opts['dry-run']) return plan;
  if (!hasFullSource) throw new Error('Unpack the full release and pass --source to its project directory');
  if (process.env.ACC_CHILD_AGENT === '1') throw new Error('Bootstrap is disabled inside a child agent');
  const file = configFile();
  const previous = readConfig();
  if (existsSync(file) && lstatSync(file).isSymbolicLink()) throw new Error('Profile config must not be a symbolic link');
  const next = { ...previous, profile };
  atomicConfig(file,next);
  if (mac) {
    const launchArgs = [path.join(source,'scripts/macos/manage.mjs'),'install'];
    if (opts.autostart || opts.login) launchArgs.push('--login');
    else if (opts['no-login']) launchArgs.push('--no-login');
    if (opts['no-open']) launchArgs.push('--no-open');
    const result = spawnSync(process.execPath,launchArgs,{ cwd: source, stdio: 'inherit',
      env: { ...process.env, PORT: String(port), ACC_CONFIG_FILE: file, npm_config_registry: registry } });
    if (result.status !== 0) {
      if (Object.keys(previous).length) atomicConfig(file,previous);
      else rmSync(file,{ force: true });
      throw new Error('Mac installation failed');
    }
    return plan;
  }
  const start = platform === 'win32'
    ? `$env:PORT = '${port}'; node scripts/start-local.mjs`
    : `PORT=${port} node scripts/start-local.mjs`;
  return { ...plan, source, commands: [`npm ci --registry ${registry}`, 'npm run build', start] };
}
function serverUrl(input, port) {
  const url = new URL(input || `http://127.0.0.1:${port ?? portOf()}`);
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      !(url.protocol === 'https:' || url.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname)))
    throw new Error('Use an HTTPS origin or a loopback HTTP origin without credentials');
  return url.origin;
}
async function api(origin, route, body, headers = {}) {
  const res = await fetch(origin + route, {
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } }),
    signal: AbortSignal.timeout(8000), redirect: 'error',
  });
  if (!res.ok) { await res.body?.cancel(); throw new Error(`Control Center returned HTTP ${res.status} for ${route.split('/').slice(0,3).join('/')}`); }
  return res.json();
}
function need(value, label, size = 4000) {
  if (typeof value !== 'string' || !value.trim() || [...value].length > size) throw new Error(`Supply ${label}`);
  return value.trim();
}
async function execute(command, opts) {
  if (command === 'probe') return probe(portOf(opts.port));
  if (command === 'install') return install(opts);
  if (command === 'remote-init') {
    if (process.env.ACC_CHILD_AGENT === '1') throw new Error('Remote setup is disabled inside a child agent');
    return remoteInit(root, { ...opts, port: portOf(opts.port), reversePort: portOf(opts['reverse-port'] ?? '14100') });
  }
  const origin = serverUrl(opts.url, opts.port ? portOf(opts.port) : undefined);
  if (command === 'doctor') {
    const snapshot = await probe(portOf(opts.port));
    const [major, minor] = process.versions.node.split('.').map(Number);
    const nodeSupported = major > 22 || major === 22 && minor >= 16;
    const configured = existsSync(configFile());
    const runtime = await api(origin,'/api/health').catch(() => null);
    return { ...snapshot, nodeSupported, configured, running: runtime?.service === 'agent-control-center' };
  }
  if (command === 'status') return api(origin, '/api/status');
  if (command === 'approvals') {
    if (opts.card) {
      if (process.env.ACC_CHILD_AGENT === '1') throw new Error('Approval decisions are disabled inside a child agent');
      if (!/^[1-9]\d*$/.test(opts.card) || (opts.choice === undefined) === (opts.text === undefined)) throw new Error('Specify a card and one decision');
      if (opts.choice !== undefined && !/^\d{1,6}$/.test(opts.choice)) throw new Error('Choice must be a nonnegative option index');
      return api(origin, '/api/autoloop/cards/' + opts.card + '/answer', opts.choice !== undefined ? { choice: Number(opts.choice) } : { text: need(opts.text,'decision text') });
    }
    if (opts.choice !== undefined || opts.text !== undefined) throw new Error('Specify --card to answer an approval');
    const approvals = await api(origin,'/api/approvals');
    const orchestration = await api(origin,'/api/autoloop/state').then(state => ({ available: true, cards: state.cards ?? [] }), () => ({ available: false }));
    return { approvals, orchestration };
  }
  if (process.env.ACC_CHILD_AGENT === '1') throw new Error('Dispatch is disabled inside a child agent');
  const prompt = need(opts.prompt,'--prompt');
  const id = opts.id || randomUUID();
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) throw new Error('Dispatch ID must be a UUID');
  if (opts.preset) {
    if (opts.engine || opts.session || opts.cwd) throw new Error('Choose an orchestration preset or an engine target');
    const response = await api(origin, '/api/autoloop/missions', {
      preset: need(opts.preset,'--preset',50), title: need(opts.title || [...prompt].slice(0,100).join(''),'--title',200),
      instruction: prompt, targetDir: opts['target-dir'],
    }, { 'idempotency-key': id });
    return { dispatchId: id, response };
  }
  if (!/^[a-z][a-z0-9-]{0,79}$/.test(opts.engine || '') || opts['target-dir']) throw new Error('Supply a valid --engine or --preset');
  if (opts.session && !/^[A-Za-z0-9_.:@~-]{1,240}$/.test(opts.session) || opts.session === '.' || opts.session === '..') throw new Error('Invalid session id');
  const destination = '/api/sessions/' + opts.engine + (opts.session ? '/' + encodeURIComponent(opts.session) + '/messages' : '');
  return { dispatchId: id, response: await api(origin,destination,{ dispatchId: id, prompt, cwd: opts.cwd, title: opts.title }) };
}

export async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || ['-h','--help','help'].includes(command)) {
    console.log('capdeck probe [--json]\ncapdeck install [--profile hybrid|global|cn] [--cn-mirror] [--dry-run] [--port N] [--registry HTTPS_URL] [--autostart] [--source PATH]\ncapdeck doctor [--url ORIGIN]\ncapdeck status [--url ORIGIN]\ncapdeck approvals [--card ID --choice NUMBER | --card ID --text TEXT]\ncapdeck dispatch (--preset PRESET | --engine ID [--session ID]) --prompt TEXT [--id UUID]\ncapdeck remote-init --mode lan|ssh-cn|tailscale|cloudflare [--out PATH]');
    return;
  }
  if (!Object.hasOwn(optionsByCommand, command)) throw new Error('Unknown command. See capdeck --help.');
  const result = await execute(command, argsOf(command,args));
  console.log(JSON.stringify(result,null,2));
}
if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
