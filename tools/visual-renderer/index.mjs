import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
/**
 * @param {{input: string, name: string, width: number, height: number}[]} jobs
 * @param {{chromium: string, out: string, concurrency?: number, runBrowser?: (file: string, args: string[], options: import('node:child_process').ExecFileOptions) => Promise<unknown>}} options
 */
export async function renderBatch(jobs, { chromium, out, concurrency = 2, runBrowser = run }) {
  if (!chromium || !out || !Array.isArray(jobs) || !jobs.length || jobs.length > 100 ||
      !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) throw new Error('Invalid render batch');
  const names = new Set();
  for (const { input, name, width, height } of jobs) {
    if (typeof input !== 'string' || !/\.html?$/i.test(input) || !/^[a-z0-9_-]+\.png$/i.test(name) ||
        names.has(name.toLowerCase()) || ![width,height].every(n => Number.isInteger(n) && n >= 128 && n <= 8192)) throw new Error('Invalid render job');
    names.add(name.toLowerCase());
    if (!(await stat(input)).isFile()) throw new Error('Render input must be an HTML file');
  }
  await mkdir(out, { recursive: true, mode: 0o700 });
  const working = await mkdtemp(path.join(out,'.acc-render-'));
  let cursor = 0;
  const worker = async () => {
    for (;;) {
      const index = cursor++, job = jobs[index];
      if (!job) return;
      const target = path.resolve(working,job.name);
      await runBrowser(chromium, ['--headless=new','--disable-gpu','--disable-background-networking','--no-first-run',
        '--hide-scrollbars','--disable-extensions','--disable-sync','--force-device-scale-factor=1','--force-color-profile=srgb',
        '--host-resolver-rules=MAP * ~NOTFOUND','--virtual-time-budget=1000',
        '--user-data-dir=' + path.resolve(working,'profile-' + index), '--screenshot=' + target,
        `--window-size=${job.width},${job.height}`, pathToFileURL(path.resolve(job.input)).href],
      { cwd: tmpdir(), timeout: 30_000, maxBuffer: 1024 * 1024 });
      const bytes = await readFile(target);
      if (bytes.length < 24 || bytes.subarray(0,8).toString('hex') !== '89504e470d0a1a0a' ||
          bytes.subarray(12,16).toString() !== 'IHDR' || bytes.readUInt32BE(16) !== job.width || bytes.readUInt32BE(20) !== job.height) throw new Error('Browser returned an unexpected PNG size');
    }
  };
  try {
    const results = await Promise.allSettled(Array.from({ length: Math.min(concurrency,jobs.length) }, worker));
    if (results.some(result => result.status === 'rejected')) throw new Error('One or more render jobs failed');
    for (const job of jobs) await rename(path.join(working,job.name),path.join(out,job.name));
    return jobs.map(job => ({ file: job.name, width: job.width, height: job.height }));
  } finally { await rm(working,{ recursive:true,force:true }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [manifest, out, chromium = process.env.CHROMIUM_BIN] = process.argv.slice(2);
  try {
    if (!manifest || !out || !chromium) throw new Error('Usage: node tools/visual-renderer/index.mjs manifest.json out chromium');
    const jobs = JSON.parse(await readFile(manifest,'utf8')).map(job => ({ ...job, input: path.resolve(path.dirname(manifest),job.input) }));
    console.log(JSON.stringify(await renderBatch(jobs,{ out, chromium }),null,2));
  } catch (err) { console.error(err.message); process.exitCode = 1; }
}
