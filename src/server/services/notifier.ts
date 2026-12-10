import { createHmac } from 'node:crypto';
import { get, parseJson } from '../../shared/guards.js';
import { secureEnv, type NotificationConfig } from './profile-config.js';

export const approvalReminder = {
  en: 'Agent Control Center has an approval waiting. Open your secured workbench to review it.',
  'zh-CN': 'Agent Control Center 有一条待审批事项。请打开安全连接的工作台查看。',
} as const;

export async function notify(
  config: NotificationConfig,
  message: string,
  { request = fetch, env = process.env, now = Date.now }: {
    request?: typeof fetch; env?: NodeJS.ProcessEnv; now?: () => number
  } = {},
): Promise<{ channel: NotificationConfig['channel']; ok: boolean; reason?: string }> {
  const { channel } = config;
  try {
    const file = config.envFile ? secureEnv(config.envFile) : {};
    const value = (key?: string) => key ? env[key] || file[key] : undefined;
    const endpoint = new URL(value(config.urlEnv) || '');
    if (endpoint.username || endpoint.password ||
        (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(endpoint.hostname)))) {
      throw new Error('Unsupported webhook URL');
    }
    const secret = value(config.secretEnv);
    if (config.secretEnv && !secret) throw new Error('Missing signing secret');
    const text = message.slice(0, 1800);
    let body: object;
    switch (channel) {
      case 'feishu': {
        const timestamp = String(Math.floor(now() / 1000));
        const sign = secret ? createHmac('sha256', timestamp + '\n' + secret).digest('base64') : undefined;
        body = { msg_type: 'text', content: { text }, ...(sign && { timestamp, sign }) };
        break;
      }
      case 'dingtalk': {
        if (secret) {
          const timestamp = String(now());
          endpoint.searchParams.set('timestamp', timestamp);
          endpoint.searchParams.set('sign', createHmac('sha256', secret).update(timestamp + '\n' + secret).digest('base64'));
        }
        body = { msgtype: 'text', text: { content: text } };
        break;
      }
      case 'wecom': body = { msgtype: 'text', text: { content: text } }; break;
      case 'slack': body = { text, mrkdwn: false }; break;
      case 'discord': body = { content: text, allowed_mentions: { parse: [] } }; break;
      case 'telegram': {
        const chat_id = value(config.chatIdEnv);
        if (!chat_id) throw new Error('Missing Telegram chat id');
        body = { chat_id, text, link_preview_options: { is_disabled: true } };
        break;
      }
    }
    const response = await request(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (!response.ok) { await response.body?.cancel(); return { channel, ok: false, reason: 'Webhook rejected the request' }; }
    // Discord and Slack may return an empty or plain text success receipt.
    if (['dingtalk','wecom','telegram','feishu'].includes(channel)) {
      const receipt = parseJson(await response.text());
      const code = get(receipt,'code') ?? get(receipt,'errcode') ?? get(receipt,'StatusCode');
      if (channel === 'telegram' ? get(receipt,'ok') !== true : code !== 0)
        return { channel, ok: false, reason: 'Webhook rejected the message' };
    } else await response.body?.cancel();
    return { channel, ok: true };
  } catch { return { channel, ok: false, reason: 'Webhook configuration or delivery failed' }; }
}
