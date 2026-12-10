import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { renderBatch } from '../tools/visual-renderer/index.mjs';
import { evaluate } from '../tools/rule-gate/index.mjs';
import { inspectFile, auditRelease } from '../scripts/release/audit-oss.mjs';

function workspace(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(),'acc-oss-tools-'));
  t.after(() => rmSync(dir,{ recursive:true,force:true }));
  return dir;
}
function pngHeader(width: number,height: number) {
  const bytes = Buffer.alloc(33);
  Buffer.from('89504e470d0a1a0a','hex').copy(bytes);
  bytes.writeUInt32BE(13,8);
  bytes.write('IHDR',12);
  bytes.writeUInt32BE(width,16); bytes.writeUInt32BE(height,20);
  return bytes;
}

test('rule gate tests expected text, file dimensions and digest, and rejects traversal', async t => {
  const dir = workspace(t);
  writeFileSync(path.join(dir,'note.md'),'Review is ready');
  writeFileSync(path.join(dir,'art.png'),pngHeader(256,128));
  const result = await evaluate(dir,{ texts:[{ file:'note.md',required:['Review'],forbidden:['TODO'] }], images:[{ file:'art.png',width:256,height:128 }] });
  assert.equal(result.ok,true);
  assert.match(result.artifacts[0]?.sha256 ?? '',/^[a-f0-9]{64}$/);
  const failed = await evaluate(dir,{ texts:[{ file:'note.md',forbidden:['Review'] }],images:[{ file:'art.png',width:256,height:256,sha256:'0'.repeat(64) }] });
  assert.deepEqual(failed.issues.map(x => x.rule),['forbidden','dimensions','sha256']);
  await assert.rejects(evaluate(dir,{ texts:[{ file:'../missing.md' }] }));
});

test('renderer isolates profile per concurrent job, checks dimensions and removes scratch output', async t => {
  const dir = workspace(t), input = path.join(dir,'index.html'), output = path.join(dir,'out');
  writeFileSync(input,'<p>Example</p>');
  const jobs = [{ input,name:'a.png',width:200,height:128 },{ input,name:'b.png',width:200,height:128 }];
  const profiles = new Set();
  await renderBatch(jobs,{ out:output,chromium:'mock-chromium',runBrowser:async (_bin: string,args: string[]) => {
    profiles.add(args.find(arg => arg.startsWith('--user-data-dir=')));
    assert.ok(args.includes('--force-color-profile=srgb'));
    const file = args.find(arg => arg.startsWith('--screenshot='))?.slice('--screenshot='.length);
    assert.ok(file);
    writeFileSync(file,pngHeader(200,128));
  } });
  assert.equal(profiles.size,2);
  assert.deepEqual(readdirSync(output).sort(),['a.png','b.png']);
  assert.equal(readFileSync(path.join(output,'a.png')).readUInt32BE(16),200);
  await assert.rejects(renderBatch([{ ...jobs[0]!,name:'../outside.png' }],{ out:output,chromium:'mock-chromium' }),/Invalid/);
});

test('release hard gate blocks credentials, personal paths, public IPs, CDN tags, and arbitrary binary', () => {
  const sample = (file: string,value: string) => inspectFile(file,Buffer.from(value));
  assert.ok(sample('docs/a.md','/' + 'Users' + '/individual/file').includes('personal-path'));
  assert.ok(sample('docs/a.md','https://' + 'desk' + '.ssl' + 'ip.io/').includes('private-domain'));
  assert.ok(sample('docs/a.md','https://' + '73' + '.48.12.4/').includes('unexpected-ip'));
  assert.ok(sample('docs/a.md','s' + 'k-' + 'S'.repeat(36)).includes('credential-like-content'));
  assert.ok(sample('src/client/fake.html','<script src="https://' + 'cdn.example/app.js"></script>').includes('external-frontend-asset'));
  assert.ok(inspectFile('docs/capture.png',pngHeader(20,20)).includes('unexpected-extension'));
  assert.ok(inspectFile('docs/a.md',Buffer.from([0,2,1])).includes('unexpected-binary'));
  assert.ok(inspectFile('docs/a.md',Buffer.from('fixture-only'),['fixture-only']).includes('private-term'));
  const result = auditRelease({ env:{} });
  assert.deepEqual(result.issues,[]);
  assert.ok(result.files.some(file => file.name === 'bin/acc.mjs'));
  assert.ok(result.files.some(file => file.name === 'bin/capdeck.mjs'));
  assert.ok(result.files.some(file => file.name === 'skills/capdeck/SKILL.md'));
  assert.ok(!result.files.some(file => file.name.startsWith('integrations/')));
});
