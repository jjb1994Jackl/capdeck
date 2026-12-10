import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';
import { requireCleanAudit, skillFiles } from './audit-oss.mjs';

const fullName = 'capdeck-full';
const skillName = 'capdeck-skill';

function archive(prefix, files) {
  const local = [], directory = [];
  let offset = 0;
  for (const { name, bytes, executable } of files) {
    const filename = Buffer.from(prefix + '/' + name);
    const compressed = deflateRawSync(bytes,{ level:9 });
    const crc = crc32(bytes);
    const header = Buffer.alloc(30), record = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20,4);
    header.writeUInt16LE(0x800,6);
    header.writeUInt16LE(8,8);
    header.writeUInt16LE(33,12); // DOS date, 1980-01-01.
    header.writeUInt32LE(crc,14);
    header.writeUInt32LE(compressed.length,18);
    header.writeUInt32LE(bytes.length,22);
    header.writeUInt16LE(filename.length,26);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(0x314,4); // Unix mode bits.
    header.copy(record,6,4,28);
    record.writeUInt32LE(((executable ? 0o100755 : 0o100644) << 16) >>> 0,38);
    record.writeUInt32LE(offset,42);
    local.push(header,filename,compressed);
    directory.push(record,filename);
    offset += header.length + filename.length + compressed.length;
  }
  const length = directory.reduce((sum,bytes) => sum + bytes.length,0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length,8);
  end.writeUInt16LE(files.length,10);
  end.writeUInt32LE(length,12);
  end.writeUInt32LE(offset,16);
  return Buffer.concat([...local,...directory,end]);
}
export function buildRelease(output, { legacy = false } = {}) {
  const files = requireCleanAudit();
  const packs = legacy ? [['agent-control-center-mac-preview',files]] : [[fullName,files], [skillName,files.filter(file => skillFiles(file.name))]];
  const out = path.resolve(output);
  const packages = packs.map(([name, members]) => ({ name:name + '.zip', files:members.length, zip:archive(name,members) }));
  mkdirSync(out,{ mode:0o700 });
  try {
    const checksums = packages.map(({name,zip,files}) => {
      const sha256 = createHash('sha256').update(zip).digest('hex');
      writeFileSync(path.join(out,name),zip,{ flag:'wx' });
      return { name,sha256,files,bytes:zip.length };
    });
    writeFileSync(path.join(out,'SHA256SUMS.txt'), checksums.map(({ name,sha256 }) => sha256 + '  ' + name).join('\n') + '\n',{ flag:'wx' });
    writeFileSync(path.join(out,'public-files.txt'), files.map(file => file.name).join('\n') + '\n',{ flag:'wx' });
    return checksums;
  } catch (error) { rmSync(out,{ recursive:true,force:true }); throw error; }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  try {
    if (!process.argv[2] || process.argv.length !== 3) throw new Error('Usage: node scripts/release/build-release.mjs new-output-directory');
    console.log(JSON.stringify(buildRelease(process.argv[2]),null,2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
