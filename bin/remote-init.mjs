import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const modes = new Set(['lan','ssh-cn','tailscale','cloudflare']);
function hostname(value) {
  if (typeof value !== 'string' || value.length > 253 || !value.split('.').every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label)))
    throw new Error('Supply a valid hostname');
  return value.toLowerCase();
}
function certPath(value) {
  if (!value || !path.posix.isAbsolute(value) || !/^[\w/.:-]+$/.test(value)) throw new Error('Supply absolute certificate and key paths with no spaces');
  return value;
}
function lanAddress(value) {
  return net.isIPv4(value) && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(value);
}
export function remoteInit(root, options) {
  const { mode, port, reversePort, bind } = options;
  if (!modes.has(mode)) throw new Error('Choose --mode lan, ssh-cn, tailscale, or cloudflare');
  const host = hostname(options.host || (mode === 'lan' ? bind : undefined));
  const out = path.resolve(options.out || 'acc-remote-' + mode);
  const template = (layer,name) => path.join(root,'templates/remote',layer,name);
  const files = [];
  const queue = [];
  const env = { ACC_ALLOWED_HOSTS: host };
  const render = (layer,name, values, executable = false) => {
    const content = readFileSync(template(layer,name),'utf8').replace(/\{\{([A-Z_]+)\}\}/g, (_match,key) => {
      if (!Object.hasOwn(values,key)) throw new Error('Missing remote configuration parameter');
      return String(values[key]);
    });
    queue.push(() => writeFileSync(path.join(out,name), content, { flag:'wx', mode: executable ? 0o700 : 0o600 }));
    files.push(name);
  };
  if (mode === 'lan') {
    if (!lanAddress(bind)) throw new Error('LAN bind address must be a private IPv4 on the host');
    const config = { origin: `https://${host}:${reversePort}`, bind, port,
      cert: certPath(options['tls-cert']), key: certPath(options['tls-key']) };
    if (host !== bind && net.isIP(host)) throw new Error('LAN IP hostname must match the bind address');
    queue.push(() => writeFileSync(path.join(out,'gateway.json'),JSON.stringify(config,null,2)+'\n',{ flag:'wx', mode:0o600 }));
    queue.push(() => copyFileSync(template('cn','lan-gateway.mjs'),path.join(out,'lan-gateway.mjs')));
    files.push('gateway.json','lan-gateway.mjs');
  } else if (mode === 'ssh-cn') {
    const sshUser = options['ssh-user'];
    if (!/^[a-z_][a-z_0-9-]{0,31}$/i.test(sshUser ?? '')) throw new Error('Supply a valid SSH user');
    render('cn','ssh-reverse.sh',{ PORT:port, REVERSE_PORT:reversePort, SSH_USER:sshUser, JUMP_HOST:hostname(options['jump-host'] || host) },true);
    render('cn','ssh-nginx.conf',{ HOST:host, REVERSE_PORT:reversePort, CERT:certPath(options['tls-cert']), KEY:certPath(options['tls-key']) });
  } else if (mode === 'cloudflare') {
    const team = options['access-team'], aud = options['access-aud'];
    if (!/^[a-z0-9-]{1,63}$/i.test(team ?? '') || !/^[a-f0-9]{64}$/i.test(aud ?? ''))
      throw new Error('Supply a Cloudflare Access team and application audience');
    render('global','cloudflared.yml',{ HOST:host, PORT:port, ACCESS_TEAM:team, ACCESS_AUD:aud });
  } else {
    render('global','tailscale.sh',{ PORT:port },true);
  }
  mkdirSync(out,{ mode:0o700 });
  try {
    for (const write of queue) write();
    writeFileSync(path.join(out,'workbench.env'),`ACC_ALLOWED_HOSTS=${host}\n`,{ flag:'wx', mode:0o600 });
    files.push('workbench.env');
  } catch (error) { rmSync(out,{ recursive:true, force:true }); throw error; }
  return { out, mode, files, env };
}
