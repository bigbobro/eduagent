// Generates 256x256 q82 WebP thumbnails for public/images/**/*.png into public/images-thumb (or --out <dir>).
// Output is gitignored; run by predev/prebuild/prestart (gracefully skipped if cwebp is unavailable) and
// by desktop/scripts/stage.mjs (required). Idempotent and mtime-incremental.
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const THUMB_WIDTH = 256;
export const THUMB_QUALITY = 82;

function listPngs(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    return entry.isDirectory() ? listPngs(full) : entry.name.endsWith('.png') ? [full] : [];
  });
}

function listOutputs(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return listOutputs(full);
    return entry.name.endsWith('.webp') || entry.name.includes('.webp.tmp-') ? [full] : [];
  });
}

export function hasCwebp() {
  try {
    execFileSync('cwebp', ['-version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

export async function generateImageThumbs({
  sourceDir,
  outDir,
  width = THUMB_WIDTH,
  quality = THUMB_QUALITY,
  required = false,
}) {
  if (!hasCwebp()) {
    if (required) {
      throw new Error('[thumbs] cwebp not found or not runnable. Install WebP tools (brew install webp), then retry.');
    }
    console.log('[thumbs] cwebp not found; skipping thumbnail generation (dev will fall back to full PNGs)');
    return { generated: 0, skipped: 0, total: 0, bytes: 0, available: false };
  }

  const sources = listPngs(sourceDir);
  mkdirSync(outDir, { recursive: true });

  const expected = new Set();
  const todo = [];
  for (const src of sources) {
    const rel = relative(sourceDir, src).replace(/\.png$/, '.webp');
    const dest = join(outDir, rel);
    expected.add(dest);
    const destStat = existsSync(dest) ? statSync(dest) : null;
    if (destStat && destStat.size > 0 && destStat.mtimeMs >= statSync(src).mtimeMs) continue;
    todo.push({ src, dest });
  }

  // Remove stale thumbnails and any leftover temp files from an interrupted run.
  for (const existing of listOutputs(outDir)) {
    if (!expected.has(existing)) rmSync(existing, { force: true });
  }

  const concurrency = Math.max(1, Math.min(8, availableParallelism()));
  let cursor = 0;
  async function worker() {
    while (cursor < todo.length) {
      const item = todo[cursor++];
      mkdirSync(dirname(item.dest), { recursive: true });
      const tmp = `${item.dest}.tmp-${process.pid}`;
      try {
        await execFileAsync('cwebp', [
          '-quiet',
          '-q', String(quality),
          '-resize', String(width), String(width),
          item.src,
          '-o', tmp,
        ]);
        renameSync(tmp, item.dest);
      } catch (err) {
        rmSync(tmp, { force: true });
        throw err;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, () => worker()));

  let bytes = 0;
  for (const dest of expected) bytes += statSync(dest).size;

  const skipped = sources.length - todo.length;
  console.log(`[thumbs] ${sources.length} WebP thumbnails (${width}px q${quality}) in ${outDir}: ${todo.length} generated, ${skipped} up-to-date (${bytes} bytes)`);
  return { generated: todo.length, skipped, total: sources.length, bytes, available: true };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out');
  const outDir = outIdx >= 0 && args[outIdx + 1] ? resolve(args[outIdx + 1]) : join(root, 'public/images-thumb');
  const required = args.includes('--required');
  generateImageThumbs({ sourceDir: join(root, 'public/images'), outDir, required }).catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
