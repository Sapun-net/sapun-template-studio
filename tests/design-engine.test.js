import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { evaluateRules, thresholdsOf } from '../src/engine/inspector/rules.js';
import { evaluateFit } from '../src/engine/layout/engine.js';
import { renderSection } from '../src/engine/layout/render.js';
import { diffPng } from '../src/engine/pixel.js';

const brand = {
  tokens: { fontScale: [13, 14, 16, 18, 22, 28, 32] },
  thresholds: { line_length_em: [22, 38], line_fill_min: 0.72, tap_target_px: 44 },
  intent: {},
};

const heading = (over = {}) => ({
  selector: 'h2', level: 2, text: 'Заголовок', fontPx: 32, weight: '600',
  letterSpacing: '0px', color: 'rgb(17,17,17)', transform: 'none',
  width: 900, lineCount: 1, maxLine: 500, lastLine: 500, clipped: false, top: 0, left: 0,
  ...over,
});

const emptyMetrics = (over = {}) => ({
  url: 'https://example.test/', viewport: 1440, locale: 'ru',
  doc: { scrollWidth: 1440, clientWidth: 1440, scrollHeight: 3000 },
  pageOverflow: false, overflow: [], sections: [], headings: [], paragraphs: [],
  images: [], targets: [], contrast: [], fontSizes: [],
  ...over,
});

test('C1 flags a heading that differs from its role group', () => {
  const m = emptyMetrics({
    headings: [
      heading({ selector: 'a', fontPx: 32 }),
      heading({ selector: 'b', fontPx: 32 }),
      heading({ selector: 'c', fontPx: 32 }),
      heading({ selector: 'd', fontPx: 22 }),
    ],
  });
  const out = evaluateRules(m, { brand, route: '/', viewport: 1440, locale: 'ru' });
  const c1 = out.filter((f) => f.rule === 'C1');
  assert.equal(c1.length, 1);
  assert.equal(c1[0].selector, 'd');
  assert.equal(c1[0].class, 'deviation');
});

test('C1 does not flag a colour difference between light and dark sections', () => {
  const m = emptyMetrics({
    headings: [
      heading({ selector: 'a' }),
      heading({ selector: 'b' }),
      heading({ selector: 'c' }),
      heading({ selector: 'd', color: 'rgb(255,255,255)' }),
    ],
  });
  const out = evaluateRules(m, { brand, route: '/', viewport: 1440, locale: 'ru' });
  assert.equal(out.filter((f) => f.rule === 'C1').length, 0);
});

test('C2 flags a broken left rail and keeps an intentionally narrow measure', () => {
  const section = (over) => ({
    index: 0, selector: 's', top: 0, height: 400, width: 1440, bg: '', padTop: 0, padBottom: 0,
    borderTop: 0, borderBottom: 0, contentLeft: 100, contentRight: 1340, contentWidth: 1240,
    gapTop: 0, gapBottom: 0, bands: [], headings: [heading()], paragraphs: [{ selector: 'p' }], cards: [], density: 0.4,
    ...over,
  });
  const m = emptyMetrics({
    sections: [
      section({ selector: 'a' }),
      section({ selector: 'b' }),
      section({ selector: 'c' }),
      section({ selector: 'narrow', contentLeft: 100, contentRight: 940, contentWidth: 840 }),
      section({ selector: 'shifted', contentLeft: 160, contentRight: 1340, contentWidth: 1180 }),
    ],
  });
  const out = evaluateRules(m, { brand, route: '/', viewport: 1440, locale: 'ru' }).filter((f) => f.rule === 'C2');
  assert.deepEqual(out.map((f) => f.selector), ['shifted']);
});

test('R1 measures line length in em, not characters', () => {
  const para = {
    selector: 'p', text: 'x', chars: 400, words: 60, fontPx: 16, lineHeight: 26,
    width: 1200, contentWidth: 1200, lineCount: 3, maxLine: 1100, lastLine: 400,
    lastRatio: 0.36, lastWords: 3, fill: 0.95, lines: [],
  };
  const m = emptyMetrics({ paragraphs: [para] });
  const out = evaluateRules(m, { brand, route: '/', viewport: 1440, locale: 'ru' }).filter((f) => f.rule === 'R1');
  assert.equal(out.length, 1);
  assert.equal(out[0].measured.lineEm, 68.8); // 1100 / 16
  assert.equal(out[0].class, 'recommendation');
});

test('D1 overflow is a blocking defect', () => {
  const m = emptyMetrics({ pageOverflow: true, doc: { scrollWidth: 1500, clientWidth: 1440, scrollHeight: 2000 } });
  const out = evaluateRules(m, { brand, route: '/', viewport: 1440, locale: 'ru' }).filter((f) => f.rule === 'D1');
  assert.ok(out.length >= 1);
  assert.equal(out[0].class, 'defect');
  assert.equal(out[0].blocking, true);
});

test('thresholds are per brand, not global constants', () => {
  const t = thresholdsOf({ thresholds: { line_length_em: [20, 30], tap_target_px: 48 } });
  assert.deepEqual(t.line_length_em, [20, 30]);
  assert.equal(t.tap_target_px, 48);
  assert.equal(t.contrast_body, 4.5); // default preserved
});

test('evaluateFit rejects a pattern when measured lines exceed the contract', () => {
  const manifest = { slots: { heading: { required: true, max_lines: 2 }, body: { required: true, max_lines: 3 } } };
  const block = {
    overflowX: false,
    slots: {
      heading: { lines: 3, empty: false, count: 0 },
      body: { lines: 2, empty: false, count: 0 },
    },
  };
  const fit = evaluateFit(block, manifest, 'design');
  assert.equal(fit.ok, false);
  assert.match(fit.reasons.join(' '), /heading.*3 строк > 2/);
});

test('evaluateFit passes a pattern that the browser measured as fitting', () => {
  const manifest = { slots: { heading: { required: true, max_lines: 2 }, body: { required: true, max_lines: 3 } } };
  const fit = evaluateFit({ overflowX: false, slots: { heading: { lines: 2, empty: false }, body: { lines: 2, empty: false } } }, manifest, 'design');
  assert.equal(fit.ok, true);
});

test('optional slots disappear from the rendered section when content is absent', () => {
  const pattern = {
    html: '<section>{{#eyebrow}}<p data-slot="eyebrow">{{eyebrow}}</p>{{/eyebrow}}<h2>{{heading}}</h2></section>',
  };
  const without = renderSection(pattern, { heading: 'Текст' }, 'left');
  const withEyebrow = renderSection(pattern, { heading: 'Текст', eyebrow: 'Услуги' }, 'left');
  assert.equal(without.includes('data-slot="eyebrow"'), false);
  assert.equal(withEyebrow.includes('Услуги'), true);
  assert.equal(withEyebrow.includes('{{'), false);
});

test('pixel diff is zero for identical screenshots and detects a changed tile', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'de-pixel-'));
  const make = (file, fill) => {
    const png = new PNG({ width: 48, height: 48 });
    for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
      const i = (y * 48 + x) * 4;
      png.data[i] = fill; png.data[i + 1] = fill; png.data[i + 2] = fill; png.data[i + 3] = 255;
    }
    fs.writeFileSync(file, PNG.sync.write(png));
  };
  const a = path.join(dir, 'a.png');
  const b = path.join(dir, 'b.png');
  const c = path.join(dir, 'c.png');
  make(a, 255); make(b, 255); make(c, 0);
  assert.equal(diffPng(a, b).changed_tiles_pct, 0);
  assert.ok(diffPng(a, c).changed_tiles_pct > 50);
});

/* --- composition acceptance gating --- */

import { evaluateComposition } from '../src/engine/layout/engine.js';

const okSection = { pattern: 'text-block', overflowX: false, fit: { ok: true, reasons: [] } };
const okVerification = { 1440: { docOverflowX: false, sections: [okSection] }, 390: { docOverflowX: false, sections: [okSection] } };
const okShots = { 1440: 'a.png', 390: 'b.png' };
const base = { decisions: [{}, {}], expectedSections: 2, shots: okShots, shotsExist: () => true };

test('composition is PASS only when every mandatory check passes', () => {
  assert.deepEqual(evaluateComposition({ ...base, verification: okVerification }), []);
});

test('overflow at any width makes the composition FAIL', () => {
  const f = evaluateComposition({ ...base, verification: { ...okVerification, 768: { docOverflowX: true, sections: [okSection] } } });
  assert.ok(f.some((x) => /768px.*переполнение/.test(x)));
});

test('a section that violates its contract makes the composition FAIL', () => {
  const broken = { ...okVerification, 1440: { docOverflowX: false, sections: [{ ...okSection, fit: { ok: false, reasons: ['«heading»: 3 строк > 2'] } }] } };
  const f = evaluateComposition({ ...base, verification: broken });
  assert.ok(f.some((x) => /heading/.test(x)));
});

test('missing screenshots or missing sections make the composition FAIL', () => {
  const f = evaluateComposition({ ...base, verification: okVerification, decisions: [{}], shots: { 1440: 'a.png' }, shotsExist: (file) => Boolean(file) });
  assert.ok(f.some((x) => /1 из 2/.test(x)));
  assert.ok(f.some((x) => /снимок 390px/.test(x)));
});
