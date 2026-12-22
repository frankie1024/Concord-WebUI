import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const targetDir = path.resolve(process.argv[2] || 'dist');
const COMPRESSIBLE_EXT = new Set(['.js', '.css', '.html', '.svg', '.json', '.txt']);

function walk(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walk(full));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

if (!fs.existsSync(targetDir)) {
  console.error(`[precompress] Directory not found: ${targetDir}`);
  process.exit(1);
}

let rawTotal = 0;
let brTotal = 0;
let gzTotal = 0;
let count = 0;

for (const filePath of walk(targetDir)) {
  const ext = path.extname(filePath).toLowerCase();
  if (!COMPRESSIBLE_EXT.has(ext)) continue;
  const raw = fs.readFileSync(filePath);
  if (raw.length < 512) continue;

  const br = zlib.brotliCompressSync(raw, {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
    },
  });
  const gz = zlib.gzipSync(raw, { level: 9 });

  if (br.length < raw.length) {
    fs.writeFileSync(`${filePath}.br`, br);
  }
  if (gz.length < raw.length) {
    fs.writeFileSync(`${filePath}.gz`, gz);
  }

  rawTotal += raw.length;
  brTotal += br.length;
  gzTotal += gz.length;
  count += 1;
}

console.log(
  `[precompress] ${targetDir}: ${count} files | raw ${(rawTotal / 1024).toFixed(1)} KB -> br ${(brTotal / 1024).toFixed(1)} KB (${(rawTotal / Math.max(1, brTotal)).toFixed(2)}x) | gz ${(gzTotal / 1024).toFixed(1)} KB (${(rawTotal / Math.max(1, gzTotal)).toFixed(2)}x)`
);
