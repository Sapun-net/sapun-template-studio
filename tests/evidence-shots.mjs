import { chromium } from 'playwright-core';

const PID = 'prj_25badf7a4c610622';
const OUT = '/Users/oleg/Developer/sapun-template-studio/docs/screenshots/';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });

await page.goto(`http://127.0.0.1:4123/#/p/${PID}/brief`, { waitUntil: 'networkidle' });
await page.waitForTimeout(1000);
await page.screenshot({ path: OUT + '09-search-sources.png', fullPage: true });

await page.goto(`http://127.0.0.1:4123/#/p/${PID}/templates`, { waitUntil: 'networkidle' });
await page.waitForTimeout(900);
await page.locator('.tcard', { hasText: 'Zay Shop' }).first().locator('h3').click();
await page.waitForTimeout(700);
await page.click('#open-approve');
await page.waitForTimeout(500);
await page.screenshot({ path: OUT + '10-approve.png', fullPage: false });
console.log('ok');
await browser.close();
