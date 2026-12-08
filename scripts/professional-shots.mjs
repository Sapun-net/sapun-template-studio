// Capture desktop and mobile screenshots for every professional composition.
// Usage: node scripts/professional-shots.mjs [baseUrl]
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const BASE = process.argv[2] || 'http://127.0.0.1:4199';
const OUT = path.resolve('data/media/professional');
fs.mkdirSync(OUT, { recursive: true });

const list = await (await fetch(`${BASE}/api/engine/professional`)).json();
const ids = list.categories.flatMap((c) => c.variants.map((v) => v.id));
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ deviceScaleFactor: 1 });

for (const id of ids) {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.goto(`${BASE}/api/engine/professional/${id}/view`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(200);
    // Tight crop: measure the real content box so tall bodies with min-height do
    // not leave dead space under the composition.
    const height = await page.evaluate(() => {
      let bottom = 0;
      for (const el of document.body.querySelectorAll('*')) {
        const r = el.getBoundingClientRect();
        if (r.height > 0 && r.width > 0) bottom = Math.max(bottom, r.bottom + window.scrollY);
      }
      return Math.ceil(Math.max(bottom, document.body.scrollHeight ? 240 : 240));
    });
    const h = Math.max(240, Math.min(height + 8, 4000));
    await page.setViewportSize({ width, height: h });
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(OUT, `${id}-${width}.png`) });
  }
  process.stdout.write(`${id} `);
}
await browser.close();
console.log(`\n${ids.length} variants captured`);
