import { fileURLToPath } from 'node:url';
import { closeSync, constants, fstatSync, openSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { bag, errorField, str } from '../../shared/guards.js';

export type AccProfile = 'global' | 'cn' | 'hybrid';
export type Channel = 'feishu' | 'dingtalk' | 'wecom' | 'slack' | 'discord' | 'telegram';
export interface NotificationConfig { channel: Channel; urlEnv?: string; secretEnv?: string; chatIdEnv?: string; envFile?: string }
export interface EngineConfig { envFile?: string; model?: string; bin?: string; args?: string[] }
export interface WorkflowPresentation {
  planner?: string;
  defaultRule?: string;
  rules: Array<{ id: string; label: string; option?: string; handoffs?: string[]; hint?: string; manual?: boolean }>;
  artifactStyle?: string[];
}
export interface AccProfileConfig {
  profile: AccProfile;
  locale: 'en' | 'zh-CN';
  enabledEngines: string[];
  blueprints: string[];
  artifactRoots: string[];
  notifications: NotificationConfig[];
  engines: Record<string, EngineConfig>;
  dataDir: string;
  configured: boolean;
  workflow?: WorkflowPresentation;
}
export const channels: readonly Channel[] = ['feishu','dingtalk','wecom','slack','discord','telegram'];
const globals = ['codex','claude','antigravity','grok','gemini-cli','opencode','hermes','grok-build','api-openai','api-openrouter','api-ollama'];
const cn = ['qwen-code','kimi-code','deepseek-harness','codebuddy','minimax-code','zcode','openclaw','api-deepseek','api-dashscope','api-bigmodel','api-moonshot','api-volcengine','api-minimax','api-siliconflow','api-ollama'];
const identifier = /^[a-z][a-z0-9-]{0,79}$/;
const variable = /^[A-Z_][A-Z0-9_]{0,127}$/;
const MAX_FILE = 256 * 1024;
const cache = new Map<string, { stamp: string; data: unknown }>();

function requireKeys(value: unknown, keys: readonly string[]) {
  const data = bag(value);
  if (!data || Array.isArray(data) || Object.keys(data).some(key => !keys.includes(key))) throw new Error('Invalid ACC profile fields');
  return data;
}
function array(value: unknown, predicate: (s: string) => boolean, unique = true): string[] {
  if (!Array.isArray(value) || value.length > 128 || !value.every(v => typeof v === 'string' && predicate(v))) throw new Error('Invalid ACC profile list');
  return unique ? [...new Set(value)] : [...value];
}
const label = (value: string) => value.trim() === value && !!value && [...value].length <= 50 && !/[\x00-\x1f]/.test(value);
const localPath = (value: string) => !!value && value.length <= 1024 && !/[\x00-\x1f]/.test(value);
function resolveLocal(home: string, name: string) {
  return name.startsWith('~/') ? path.resolve(home, name.slice(2)) : path.resolve(home, name);
}

export function secureEnv(pathname: string, platform = process.platform, uid = process.getuid?.()): Record<string, string> {
  try {
    const fd = openSync(pathname, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.size > MAX_FILE || (platform !== 'win32' && ((info.mode & 0o777) !== 0o600 || info.uid !== uid))) {
        throw new Error('Invalid environment file permissions');
      }
      return Object.fromEntries(Object.entries(parseEnv(readFileSync(fd, 'utf8'))).filter((pair): pair is [string, string] => typeof pair[1] === 'string'));
    } finally { closeSync(fd); }
  } catch { throw new Error('Environment file must be a regular file owned by the current user with mode 0600 on Unix'); }
}

function optional(name: unknown, valid: (s: string) => boolean): string | undefined {
  if (name === undefined) return undefined;
  if (typeof name !== 'string' || !valid(name)) throw new Error('Invalid ACC profile value');
  return name;
}

export function profileDefaults(profile: AccProfile, home: string): AccProfileConfig {
  return {
    profile, locale: profile === 'cn' ? 'zh-CN' : 'en',
    enabledEngines: [...new Set(profile === 'global' ? globals : profile === 'cn' ? cn : [...globals,...cn])],
    blueprints: [...(profile !== 'cn' ? ['multi-agent-dev','deep-research'] : []), ...(profile !== 'global' ? ['content-studio-demo'] : [])],
    artifactRoots: [path.join(home, '.acc/artifacts')],
    notifications: [], engines: {}, dataDir: path.join(home, '.acc/sessions'), configured: false,
  };
}

function readConfig(file: string): unknown {
  let info;
  try { info = statSync(file); }
  catch (err) { if (errorField(err,'code') === 'ENOENT') return undefined; throw err; }
  if (!info.isFile() || info.size > MAX_FILE) throw new Error('Invalid ACC config file');
  const stamp = `${info.mtimeMs}:${info.ctimeMs}:${info.ino}:${info.size}`;
  const prior = cache.get(file);
  if (prior?.stamp === stamp) return prior.data;
  let data: unknown;
  try { data = JSON.parse(readFileSync(file,'utf8')); }
  catch { throw new Error('Invalid ACC config JSON'); }
  if (cache.size >= 32) cache.clear();
  cache.set(file, { stamp, data });
  return data;
}

function workflow(value: unknown): WorkflowPresentation | undefined {
  if (value === undefined) return;
  const fields = requireKeys(value,['planner','defaultRule','rules','artifactStyle']);
  const ruleId = (text: string) => /^[\w.-]{1,120}$/.test(text);
  if (!Array.isArray(fields.rules) || fields.rules.length > 100) throw new Error('Invalid workflow rules');
  const rules = fields.rules.map(item => {
    const rule = requireKeys(item,['id','label','option','handoffs','hint','manual']);
    const id = optional(rule.id,ruleId), name = optional(rule.label,label);
    if (!id || !name || (rule.manual !== undefined && typeof rule.manual !== 'boolean')) throw new Error('Invalid workflow rule');
    return { id, label:name, manual:rule.manual, option:optional(rule.option,localPath), hint:optional(rule.hint,localPath),
      handoffs:rule.handoffs === undefined ? undefined : array(rule.handoffs,ruleId) };
  });
  return { rules, planner:optional(fields.planner,ruleId), defaultRule:optional(fields.defaultRule,ruleId),
    artifactStyle:fields.artifactStyle === undefined ? undefined : array(fields.artifactStyle,v => ['reviewed','draft','default'].includes(v),false) };
}

export function loadProfile(home = homedir(), env: NodeJS.ProcessEnv = process.env): AccProfileConfig {
  const raw = readConfig(env.ACC_CONFIG_FILE || path.join(home,'.acc/config.json'));
  const row = raw === undefined ? {} : requireKeys(raw, ['profile','locale','enabledEngines','blueprints','artifactRoots','notifications','engines','dataDir','workflow']);
  const profile = row.profile ?? 'hybrid';
  if (profile !== 'global' && profile !== 'cn' && profile !== 'hybrid') throw new Error('Unknown ACC profile');
  const out = profileDefaults(profile, home);
  out.configured = raw !== undefined;
  out.workflow = workflow(row.workflow);
  if (row.locale !== undefined) {
    if (row.locale !== 'en' && row.locale !== 'zh-CN') throw new Error('Invalid ACC locale');
    out.locale = row.locale;
  }
  if (row.enabledEngines !== undefined) out.enabledEngines = array(row.enabledEngines, v => identifier.test(v));
  if (row.blueprints !== undefined) out.blueprints = array(row.blueprints, label);
  if (row.artifactRoots !== undefined) out.artifactRoots = array(row.artifactRoots, localPath).map(v => resolveLocal(home,v));
  if (row.dataDir !== undefined) out.dataDir = resolveLocal(home, optional(row.dataDir,localPath)!);
  const envFile = (value: unknown): string | undefined => {
    const file = optional(value,localPath);
    if (!file) return;
    const resolved = resolveLocal(home,file);
    secureEnv(resolved);
    return resolved;
  };
  if (row.engines !== undefined) {
    const entries = Object.entries(requireKeys(row.engines, [...globals, ...cn, ...out.enabledEngines]));
    out.engines = Object.fromEntries(entries.map(([id, item]) => {
      const fields = requireKeys(item,['model','bin','args','envFile']);
      return [id, { model: optional(fields.model, v => /^[\w./:@+-]{1,180}$/.test(v)),
        bin: optional(fields.bin, localPath), args: fields.args === undefined ? undefined : array(fields.args, localPath, false),
        envFile: envFile(fields.envFile) }];
    }));
  }
  if (row.notifications !== undefined) {
    if (!Array.isArray(row.notifications) || row.notifications.length > 18) throw new Error('Invalid ACC notifications');
    out.notifications = row.notifications.map(item => {
      const fields = requireKeys(item,['channel','urlEnv','secretEnv','chatIdEnv','envFile']);
      const channel = channels.find(value => value === str(fields.channel));
      if (!channel) throw new Error('Unknown notification channel');
      const ref = (v: unknown) => optional(v, x => variable.test(x));
      return { channel, urlEnv: ref(fields.urlEnv), secretEnv: ref(fields.secretEnv), chatIdEnv: ref(fields.chatIdEnv), envFile: envFile(fields.envFile) };
    });
  }
  return out;
}

export function orchestrationProfile(home: string, env = process.env) {
  const profile = loadProfile(home, env);
  if (profile.configured) return profile;
  // Source checkouts may supply the private compatibility list. It is excluded from both archives.
  const legacy = readConfig(fileURLToPath(new URL('../../../integrations/local-profile/autoloop.json', import.meta.url)));
  if (legacy === undefined) return profile;
  const settings = requireKeys(legacy,['blueprints','artifactRoots','workflow']);
  return { ...profile, workflow:workflow(settings.workflow), blueprints: array(settings.blueprints,label),
    artifactRoots: array(settings.artifactRoots,localPath).map(v => resolveLocal(home,v)) };
}
