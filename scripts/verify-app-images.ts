// Real packaged-app HTTP verification; no provider credentials or persistent user data.
// pnpm app:verify-images [desktop/dist/mac-arm64/EduAgent.app]
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright-core';
import { allCourses } from '../src/data/courses';
import { courseThumbUrl, FULL_IMAGE_WIDTH, THUMB_WIDTH } from '../src/lib/image-thumb';

function imageUrls(value: unknown): string[] {
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, child]) =>
    key === 'imageUrl' && typeof child === 'string' ? [child] : imageUrls(child));
}

async function main() {
  const courses = allCourses.map((course) => ({ id: course.id, imageUrls: imageUrls(course) }));
  const urls = Array.from(new Set(courses.flatMap((course) => course.imageUrls)));
  assert(urls.length > 0, 'No course images found');
  const userData = mkdtempSync(join(tmpdir(), 'eduagent-images-'));
  const appPath = resolve(process.argv[2] || 'desktop/dist/mac-arm64/EduAgent.app');
  const evidence = resolve('desktop/dist/evidence');
  mkdirSync(evidence, { recursive: true });
  let app;
  try {
    app = await electron.launch({
      executablePath: join(appPath, 'Contents/MacOS/EduAgent'),
      env: { ...process.env, EDUAGENT_TEST: '1', EDUAGENT_TEST_MIC_STATUS: 'granted', EDUAGENT_USER_DATA: userData, VOICE_MOCK: 'true' },
      timeout: 60000,
    });
    const page = await app.firstWindow();
    await page.waitForURL(/http:\/\/127\.0\.0\.1:\d+\//, { timeout: 60000 });
    const origin = new URL(page.url()).origin;
    const results: { url: string; status: number; contentType: string; bytes: number }[] = [];
    const thumbResults: { url: string; status: number; contentType: string; bytes: number }[] = [];
    const thumbUrls: string[] = [];
    for (const url of urls) {
      assert(url.startsWith('/images/') && url.endsWith('.png'), `Unexpected course image path: ${url}`);
      const response = await page.request.get(origin + url);
      const contentType = response.headers()['content-type']?.split(';')[0];
      assert.equal(response.status(), 200, `${url}: HTTP status`);
      assert.equal(contentType, 'image/webp', `${url}: content type`);
      const body = await response.body();
      assert.equal(body.toString('ascii', 0, 4), 'RIFF', `${url}: WebP RIFF header`);
      assert.equal(body.toString('ascii', 8, 12), 'WEBP', `${url}: WebP signature`);
      results.push({ url, status: response.status(), contentType, bytes: body.length });

      const thumbUrl = courseThumbUrl(url);
      assert(thumbUrl, `Missing thumbnail URL for ${url}`);
      thumbUrls.push(thumbUrl);
      const thumbRes = await page.request.get(origin + thumbUrl);
      const thumbType = thumbRes.headers()['content-type']?.split(';')[0];
      assert.equal(thumbRes.status(), 200, `${thumbUrl}: HTTP status`);
      assert.equal(thumbType, 'image/webp', `${thumbUrl}: content type`);
      const thumbBody = await thumbRes.body();
      assert.equal(thumbBody.toString('ascii', 0, 4), 'RIFF', `${thumbUrl}: WebP RIFF header`);
      assert.equal(thumbBody.toString('ascii', 8, 12), 'WEBP', `${thumbUrl}: WebP signature`);
      thumbResults.push({ url: thumbUrl, status: thumbRes.status(), contentType: thumbType, bytes: thumbBody.length });
    }
    // Check Chromium decoding, including intrinsic dimensions, for both full 512px art and 256px thumbnails.
    await page.evaluate(async ({ fullPaths, thumbs, fullSize, thumbSize }) => {
      // Inline loop on purpose: tsx/esbuild wraps named functions declared here in a __name()
      // helper that does not exist in the page, so page.evaluate would throw ReferenceError.
      for (const [paths, expected] of [[fullPaths, fullSize], [thumbs, thumbSize]] as [string[], number][]) {
        for (const path of paths) {
          const image = new Image();
          image.src = path;
          await image.decode();
          if (image.naturalWidth !== expected || image.naturalHeight !== expected) {
            throw new Error(`Unexpected dimensions for ${path}: ${image.naturalWidth}x${image.naturalHeight} (expected ${expected}x${expected})`);
          }
        }
      }
    }, { fullPaths: urls, thumbs: thumbUrls, fullSize: FULL_IMAGE_WIDTH, thumbSize: THUMB_WIDTH });
    writeFileSync(join(evidence, 'webp-verification.json'), JSON.stringify({
      appPath, courses, references: courses.reduce((n, course) => n + course.imageUrls.length, 0),
      uniqueImages: urls.length, results, thumbResults, browserDecoded: urls.length, thumbsDecoded: thumbUrls.length,
    }, null, 2) + '\n');
    console.log(`[images] PASS: ${courses.length} courses, ${courses.reduce((n, course) => n + course.imageUrls.length, 0)} references, ${urls.length} unique images (512px) + ${thumbUrls.length} thumbnails (256px): HTTP 200 + image/webp + WebP signature + Chromium decode`);
  } finally {
    try { if (app) await app.close(); }
    finally { rmSync(userData, { recursive: true, force: true }); }
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
