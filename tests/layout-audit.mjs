import { chromium } from 'playwright-core';

const PID = process.argv[2];
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const bad = [];
page.on('pageerror', (e) => bad.push('PAGEERROR ' + e.message));
page.on('response', (r) => { if (r.status() >= 400) bad.push(`${r.status()} ${r.url()}`); });

const routes = ['', 'brief', 'templates', 'compare', 'lock', 'build', 'review'];
for (const width of [1440, 390]) {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
  for (const r of routes) {
    await page.goto(`http://127.0.0.1:4123/#/p/${PID}/${r}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    const audit = await page.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      const over = [...document.querySelectorAll('body *')].filter((el) => {
        const b = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        if (cs.position === 'fixed' || cs.display === 'none' || cs.visibility === 'hidden') return false;
        return b.width > 0 && (b.right > vw + 2 || b.left < -2) && el.scrollWidth <= el.clientWidth + 2;
      }).slice(0, 6).map((el) => `${el.tagName}.${String(el.className).slice(0, 30)} right=${Math.round(el.getBoundingClientRect().right)}`);
      const brokenImgs = [...document.images].filter((i) => i.complete && i.naturalWidth === 0).map((i) => i.src).slice(0, 5);
      const emptyButtons = [...document.querySelectorAll('button')].filter((b) => b.offsetWidth === 0 || b.offsetHeight === 0).length;
      return { vw, scrollW: document.documentElement.scrollWidth, over, brokenImgs, emptyButtons, title: document.querySelector('h1')?.textContent?.slice(0, 40) };
    });
    console.log(width, r || 'root', JSON.stringify(audit));
  }
}
// modal at mobile
await page.setViewportSize({ width: 390, height: 844 });
await page.goto(`http://127.0.0.1:4123/#/p/${PID}/templates`, { waitUntil: 'networkidle' });
await page.waitForTimeout(900);
await page.locator('.tcard h3').first().click();
await page.waitForTimeout(600);
console.log('modal mobile', await page.evaluate(() => ({ scrollW: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth, modalW: document.querySelector('.modal')?.getBoundingClientRect().width })));
await page.screenshot({ path: '/Users/oleg/.hermes/cache/scratch/studio-e2e/12-detail-mobile-viewport.png' });
console.log('errors', bad.filter((b) => !/favicon/.test(b)).slice(0, 10));
await browser.close();
