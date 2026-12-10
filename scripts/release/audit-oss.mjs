import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../..', import.meta.url));
const top = ['LICENSE','README.md','README.zh-CN.md','CONTRIBUTING.md','SECURITY.md','AGENTS.md','CLAUDE.md',
  '.gitignore','.gitattributes','package.json','package-lock.json','vite.config.ts','tsconfig.base.json',
  'tsconfig.client.json','tsconfig.server.json','tsconfig.test.json','install.sh','uninstall.sh','doctor.sh'];
const dirs = ['src','test','docs','skills','bin','templates','blueprints','tools','scripts','examples','probes','.github'];
const omitted = new Set(['test/autoloop-proxy.test.ts','docs/images','scripts/configure-grok.sh','probes/windows/out']);
const allowedExt = new Set(['.md','.json','.ts','.mts','.mjs','.js','.css','.html','.svg','.swift','.cs','.sh','.ps1','.plist','.yml','.yaml','.conf']);
const knownPng = new Map([
  [32,'dbb17c7c3ab0720401711eba33a88969007c2bdb3cf2be4e979abefee8e5e73f'],
  [64,'5bcc6ed89bfc91c78c3453f4da852ee423e2ae4e74fe3ff0b95ba884ff18a189'],
  [128,'84ff13f6790258d6ec6c8c7755fe5317ccd5071491212b28fd40e9e6d1bc34ca'],
  [180,'6fa3c48a483d9f6b65951740b0b8e0eb440bafa523bf57110d905b0d5230d111'],
  [512,'aaac71f6c73f4c9b87e27e6008cf43545ddeadf40ae5b6ddd555c8d8152ad50e'],
].map(([size, hash]) => [`src/client/public/assets/logo/logo-${size}.png`,hash]));
const privateTerms = [
  'xhs' + '-xianyu-ops', '小红' + '书+闲' + '鱼', '电商' + '运营', '国际站' + '上品单',
  'jiji' + 'abao', 'Trade' + 'Pilot', 'www.goo' + 'fish.com',
  'YA' + 'NAG', 'Paw' + 'lane', '延安' + '农业', '苹果' + '脆片',
];
const permittedHosts = new Set([
  'localhost','github.com','api.github.com','nodejs.org','www.apple.com','www.w3.org','claude.ai','platform.claude.com',
  'example.com','example.org','example.net','webaudio.github.io','highlightjs.readthedocs.io','help.aliyun.com',
  'www.alibabacloud.com','www.qianwen.com','www.kimi.com','www.workbuddy.cn','docs.x.ai',
  'api.openai.com','openrouter.ai','api.deepseek.com','dashscope.aliyuncs.com','open.bigmodel.cn','api.moonshot.cn',
  'ark.cn-beijing.volces.com','api.minimaxi.com','api.siliconflow.cn','registry.npmjs.org','registry.npmmirror.com',
  'feross.org','opencollective.com','tidelift.com','www.patreon.com','agentclientprotocol.com','opencode.ai','docs.openclaw.ai','tailscale.com','developers.cloudflare.com',
]);
const permittedHost = host => permittedHosts.has(host) || ['.example','.example.com','.invalid'].some(suffix => host.endsWith(suffix));
const permittedIp = ip => /^(?:127\.0\.0\.1$|0\.0\.0\.0$|10\.|192\.168\.|203\.0\.113\.)/.test(ip);
const hashOf = bytes => createHash('sha256').update(bytes).digest('hex');

function publicCandidates(dir) {
  const files = new Set(top);
  function walk(name) {
    if (omitted.has(name) || /^docs\/skins\/[^/]+\/source(?:\/|$)/.test(name)) return;
    const stat = lstatSync(path.join(dir,name));
    if (!stat.isDirectory()) { files.add(name); return; }
    for (const file of readdirSync(path.join(dir,name))) {
      if (file === '.DS_Store') continue;
      walk(name + '/' + file);
    }
  }
  for (const name of dirs) walk(name);
  return [...files].sort();
}
function extraTerms(env) {
  return [
    ...(env.ACC_PRIVATE_TERMS || '').split(','),
    ...(env.ACC_PRIVATE_TERMS_FILE ? readFileSync(env.ACC_PRIVATE_TERMS_FILE,'utf8').split(/\r?\n/) : []),
  ].map(value => value.trim()).filter(Boolean);
}
export function inspectFile(name, bytes, extra = []) {
  if (knownPng.has(name)) return hashOf(bytes) === knownPng.get(name) ? [] : ['unexpected-image'];
  if (!top.includes(name) && !allowedExt.has(path.extname(name))) return ['unexpected-extension'];
  let content;
  try { content = new TextDecoder('utf-8',{ fatal:true }).decode(bytes); }
  catch { return ['unexpected-binary']; }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(content)) return ['unexpected-binary'];
  const issues = new Set();
  const nameAndText = name + '\n' + (name === 'LICENSE' ? content.replace(/^Copyright \(c\) 2026 .+ \(Agent Control Center modifications\)$/m,'') : content);
  const lower = nameAndText.toLowerCase();
  const username = userInfo().username.toLowerCase();
  if (privateTerms.concat(extra).some(term => lower.includes(term.toLowerCase())) ||
      (username.length >= 5 && !['runner','vscode','ubuntu','administrator'].includes(username) && lower.includes(username))) issues.add('private-term');
  const home = homedir();
  if (/(?:\/|%2f)(?:Users|home)(?:\/|%2f)[A-Za-z0-9_][A-Za-z0-9_.-]*/i.test(nameAndText) ||
      /[a-z]:[\\/]+Users[\\/]+[a-z0-9_]+[\\/]/i.test(nameAndText) ||
      (home.length > 4 && nameAndText.includes(home))) issues.add('personal-path');
  if (new RegExp('ssli' + 'p\\.io','i').test(nameAndText)) issues.add('private-domain');
  const scan = name === 'package-lock.json' ? content.replace(/"version":\s*"[^"]*"/g,'') : content;
  for (const [, host] of scan.matchAll(/https?:\/\/([a-z0-9][a-z0-9.-]*\.[a-z0-9]+)(?=[:/?#\s"'<>\x60)]|$)/gi)) {
    if (/^\d+(\.\d+){3}$/.test(host)) {
      if (!permittedIp(host)) issues.add('unexpected-ip');
    } else if (!permittedHost(host.toLowerCase())) issues.add('unexpected-url-host');
  }
  for (const [ip] of scan.matchAll(/(?<![\w./-])(?:\d{1,3}\.){3}\d{1,3}(?![\w./-])/g)) {
    if (ip.split('.').every(octet => Number(octet) <= 255) && !permittedIp(ip)) issues.add('unexpected-ip');
  }
  const credentials = [
    new RegExp('-----BEGIN ' + '(?:[A-Z ]+ )?PRIVATE KEY-----'),
    new RegExp('g' + 'h[pousr]_[A-Za-z0-9_]{25,}'),
    new RegExp('github_' + 'pat_[A-Za-z0-9_]{28,}'),
    new RegExp('s' + 'k-(?:proj-|or-v1-)?[A-Za-z0-9_-]{20,}'),
    new RegExp('A' + 'KIA[0-9A-Z]{16}'),
    new RegExp('xox' + '[abprs]-[A-Za-z0-9-]{16,}'),
    /https?:\/\/[^\s"'<>/]+:[^\s"'<>/]+@/,
    /["']?[A-Z][A-Z0-9_]*(?:API_KEY|TOKEN|SECRET|PASSWORD)["']?\s*[:=]\s*["']?[A-Za-z0-9_+/=-]{20,}["']?/,

    /(?:https?:\/\/(?:hooks\.slack\.com|discord\.com\/api\/webhooks|open\.feishu\.cn\/open-apis\/bot\/v2\/hook)\/)[^\s"'<>]{12,}/,
  ];
  if (credentials.some(pattern => pattern.test(content))) issues.add('credential-like-content');
  if (name.startsWith('src/client/') &&
      (/<(?:link|script)\b[^>]*\b(?:href|src)\s*=\s*["'](?:https?:)?\/\//i.test(content) || /(?:@import\s+(?:url\()?|url\()\s*['"]?(?:https?:)?\/\//i.test(content))) issues.add('external-frontend-asset');
  return [...issues];
}

export function auditRelease({ directory = root, env = process.env } = {}) {
  const issues = [], files = [];
  const extras = extraTerms(env);
  for (const name of publicCandidates(directory)) {
    if (!/^[A-Za-z0-9._/-]+$/.test(name) || name.split('/').some(part => part === '..' || /^\.env(?:\.|$)/.test(part))) {
      issues.push({ name, reasons:['unexpected-filename'] }); continue;
    }
    const file = path.join(directory,name);
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) { issues.push({ name, reasons:['unexpected-file'] }); continue; }
    const bytes = readFileSync(file);
    const reasons = inspectFile(name,bytes,extras);
    if (reasons.length) issues.push({ name,reasons });
    else files.push({ name, bytes, executable: name.endsWith('.sh') || !!(stat.mode & 0o111) });
  }
  return { issues, files };
}
export const skillFiles = name => ['LICENSE','README.md','README.zh-CN.md','docs/compatibility.md','install.sh',
  'src/server/config/acp-registry.json','src/server/config/openai-providers.json'].includes(name) ||
  /^(?:bin|templates\/remote|blueprints|docs\/agents|skills\/capdeck)\//.test(name);
export function requireCleanAudit(options) {
  const { issues, files } = auditRelease(options);
  if (issues.length) {
    for (const { name,reasons } of issues) console.error(JSON.stringify({ file:name, reasons }));
    throw new Error(`OSS audit failed (${issues.length} files)`);
  }
  return files;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  try { console.log(`OSS audit: ${requireCleanAudit().length} files, 0 violations`); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
