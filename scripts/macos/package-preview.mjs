import { buildRelease } from '../release/build-release.mjs';
try {
  if (!process.argv[2] || process.argv.length !== 3) throw new Error('Usage: node scripts/macos/package-preview.mjs new-output-directory');
  console.log(JSON.stringify(buildRelease(process.argv[2], { legacy:true }),null,2));
} catch (error) { console.error(error.message); process.exitCode = 1; }
