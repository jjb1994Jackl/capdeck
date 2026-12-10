import assert from 'node:assert/strict';
import test from 'node:test';
import { createHmac } from 'node:crypto';
import { notify } from '../src/server/services/notifier.js';
import { channels } from '../src/server/services/profile-config.js';
import { get } from '../src/shared/guards.js';

test('all six notifiers emit vendor payloads with clocked signatures and safe mentions', async () => {
  const now = () => 1_700_000_000_123;
  const env = { TEST_URL:'https://hooks.example/notify', TEST_SECRET:'demo-secret', TEST_CHAT:'-42' };
  for (const channel of channels) {
    let url = new URL(env.TEST_URL), captured: unknown;
    const request: typeof fetch = async (input,init) => {
      url = new URL(String(input));
      assert.equal(init?.redirect,'error');
      assert.equal(init?.method,'POST');
      captured = JSON.parse(String(init?.body));
      return Response.json({ ok:true, errcode:0 });
    };
    const result = await notify({ channel, urlEnv:'TEST_URL', secretEnv:'TEST_SECRET', chatIdEnv:'TEST_CHAT' },'Ready',{ env, now, request });
    assert.deepEqual(result,{ channel,ok:true });
    if (channel === 'feishu') {
      const sign = createHmac('sha256','1700000000\ndemo-secret').digest('base64');
      assert.deepEqual(captured,{ msg_type:'text',content:{ text:'Ready' },timestamp:'1700000000',sign });
    } else if (channel === 'dingtalk') {
      assert.equal(url.searchParams.get('timestamp'),String(now()));
      assert.equal(url.searchParams.get('sign'),createHmac('sha256','demo-secret').update(now() + '\ndemo-secret').digest('base64'));
      assert.deepEqual(captured,{ msgtype:'text',text:{ content:'Ready' } });
    } else if (channel === 'wecom') assert.deepEqual(captured,{ msgtype:'text',text:{ content:'Ready' } });
    else if (channel === 'slack') assert.deepEqual(captured,{ text:'Ready',mrkdwn:false });
    else if (channel === 'discord') assert.deepEqual(captured,{ content:'Ready',allowed_mentions:{ parse:[] } });
    else assert.equal(get(captured,'chat_id'),'-42');
  }
});

test('notifier rejects a vendor error and avoids exposing response or webhook credentials', async () => {
  const config = { channel:'feishu' as const,urlEnv:'TEST_URL' };
  const env = { TEST_URL:'https://hooks.example/private-hook-fixture' };
  const result = await notify(config,'Ready',{ env,request:async () => Response.json({ code:1,msg:'private-hook-fixture' }) });
  assert.equal(result.ok,false);
  assert.doesNotMatch(JSON.stringify(result),/private-hook-fixture/);
  assert.equal((await notify(config,'Ready',{ env,request:async () => { throw new Error('private-hook-fixture'); } })).ok,false);
});
