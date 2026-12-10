import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function within(root, file) {
  const relative = path.relative(root,file);
  return !!relative && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}
async function load(root, file, limit) {
  if (typeof file !== 'string' || path.isAbsolute(file)) throw new Error('Expected relative file');
  const target = await realpath(path.resolve(root,file));
  if (!within(root,target)) throw new Error('File escaped the input directory');
  const info = await stat(target);
  if (!info.isFile() || info.size > limit) throw new Error('Invalid input file size');
  return readFile(target);
}
function stringRules(value = []) {
  if (!Array.isArray(value) || value.length > 100 || !value.every(item => typeof item === 'string' && !!item && item.length <= 512))
    throw new Error('Invalid text rules');
  return value;
}
export async function evaluate(directory, rules) {
  const root = await realpath(directory);
  const issues = [], artifacts = [];
  const texts = rules.texts ?? [];
  const images = rules.images ?? [];
  if (![texts,images].every(items => Array.isArray(items) && items.length <= 100)) throw new Error('Rule lists must contain at most 100 files');
  for (const { file, required, forbidden } of texts) {
    const text = new TextDecoder('utf-8',{ fatal:true }).decode(await load(root,file,1024*1024));
    stringRules(required).forEach((value,index) => { if (!text.includes(value)) issues.push({ file, rule:'required', index }); });
    stringRules(forbidden).forEach((value,index) => { if (text.includes(value)) issues.push({ file, rule:'forbidden', index }); });
  }
  for (const { file, width, height, sha256 } of images) {
    if (![width,height].every(n => Number.isInteger(n) && n > 0) || (sha256 !== undefined && !/^[a-f0-9]{64}$/.test(sha256))) throw new Error('Invalid image rule');
    const bytes = await load(root,file,32*1024*1024);
    if (bytes.length < 33 || bytes.subarray(0,8).toString('hex') !== '89504e470d0a1a0a' ||
        bytes.readUInt32BE(8) !== 13 || bytes.subarray(12,16).toString() !== 'IHDR') { issues.push({ file, rule:'png' }); continue; }
    const w = bytes.readUInt32BE(16), h = bytes.readUInt32BE(20), hash = createHash('sha256').update(bytes).digest('hex');
    artifacts.push({ file, width:w, height:h, sha256:hash });
    if (w !== width || h !== height) issues.push({ file, rule:'dimensions' });
    if (sha256 && hash !== sha256) issues.push({ file, rule:'sha256' });
  }
  return { ok: issues.length === 0, issues, artifacts };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [file, dir = '.'] = process.argv.slice(2);
  try {
    if (!file) throw new Error('Usage: node tools/rule-gate/index.mjs rules.json input-directory');
    const result = await evaluate(dir, JSON.parse(await readFile(file,'utf8')));
    console.log(JSON.stringify(result,null,2));
    if (!result.ok) process.exitCode = 1;
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
