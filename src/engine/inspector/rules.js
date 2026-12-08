/**
 * Deterministic design rules. Pure functions over the measurement model.
 * No model, no network, no randomness: the same page yields the same findings.
 */

export const RULESET_VERSION = 'de-1.0.0';

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const med = (arr) => {
  const a = arr.filter((v) => Number.isFinite(v)).sort((x, y) => x - y);
  if (!a.length) return 0;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};

export const DEFAULT_THRESHOLDS = {
  body_px_min: 14,
  line_height_body: [1.35, 1.7],
  line_fill_min: 0.72,
  line_length_em: [22, 45],
  tap_target_px: 44,
  contrast_body: 4.5,
  contrast_large: 3,
  section_gap_tolerance_pct: 25,
  heading_style_tolerance_px: 1,
  card_anatomy_tolerance: { pad: 2, ratio: 0.15, title: 0.5 },
};

export function thresholdsOf(brand) {
  return { ...DEFAULT_THRESHOLDS, ...(brand?.thresholds || {}) };
}

function finding({ rule, cls, severity, route, viewport, locale, selector, reason, measured, expected, blocking = false, confidence = 'measured' }) {
  return { rule, class: cls, severity, route, viewport, locale, selector: selector || '', reason, measured: measured || {}, expected: expected || {}, blocking, confidence };
}

/* ---------------- objective defects ---------------- */

export function ruleOverflow(m, ctx) {
  if (!m.pageOverflow) return [];
  const out = [finding({
    rule: 'D1', cls: 'defect', severity: 'blocker', ...ctx,
    selector: 'html',
    reason: `Горизонтальное переполнение страницы: документ ${m.doc.scrollWidth}px при окне ${m.doc.clientWidth}px`,
    measured: { scrollWidth: m.doc.scrollWidth, clientWidth: m.doc.clientWidth, elements: m.overflow.slice(0, 5) },
    expected: { scrollWidth: '<= clientWidth' },
    blocking: true,
  })];
  for (const el of m.overflow.slice(0, 5)) {
    out.push(finding({
      rule: 'D1', cls: 'defect', severity: 'major', ...ctx,
      selector: el.selector,
      reason: `Элемент выходит за окно: right ${el.right}px при ширине ${m.doc.clientWidth}px`,
      measured: el, expected: { right: '<= viewport' }, blocking: true,
    }));
  }
  return out;
}

export function ruleClippedHeadings(m, ctx) {
  return m.headings.filter((h) => h.clipped).map((h) => finding({
    rule: 'D2', cls: 'defect', severity: 'major', ...ctx,
    selector: h.selector,
    reason: `Заголовок обрезан: «${h.text.slice(0, 60)}»`,
    measured: { level: h.level, width: h.width, fontPx: h.fontPx },
    expected: { clipped: false }, blocking: true,
  }));
}

export function ruleBrokenImages(m, ctx) {
  return m.images
    .filter((i) => i.src && i.naturalWidth === 0)
    // A lazy image that never started loading is not a broken image.
    .filter((i) => i.loading !== 'lazy')
    .filter((i) => !/^data:/.test(i.src))
    .map((i) => finding({
      rule: 'D3', cls: 'defect', severity: 'major', ...ctx,
      selector: i.selector,
      reason: 'Изображение не загрузилось',
      measured: { src: i.src, width: i.width, height: i.height },
      expected: { naturalWidth: '> 0' }, blocking: true,
    }));
}

export function ruleTapTargets(m, ctx, thresholds) {
  const min = num(thresholds.tap_target_px) || 44;
  return m.targets.filter((t) => t.width < min || t.height < min).slice(0, 20).map((t) => finding({
    rule: 'D4', cls: 'defect', severity: 'major', ...ctx,
    selector: t.selector,
    reason: `Тап-таргет ${Math.round(t.width)}×${Math.round(t.height)}px меньше ${min}px («${t.label || t.tag}»)`,
    measured: t, expected: { minSize: min },
  }));
}

export function ruleContrast(m, ctx, thresholds) {
  return m.contrast.map((c) => finding({
    rule: 'D5', cls: 'defect', severity: 'major', ...ctx,
    selector: c.selector,
    reason: `Контраст ${c.ratio}:1 ниже ${c.required}:1 («${c.text}»)`,
    measured: c, expected: { minRatio: c.required },
  }));
}

/* ---------------- internal consistency ---------------- */

// Color legitimately differs between light and dark sections; role differs between flow and card.
const headingSignature = (h) => `${h.fontPx}|${h.weight}|${h.letterSpacing}|${h.transform}`;

export function ruleHeadingConsistency(m, ctx, thresholds) {
  const tol = num(thresholds.heading_style_tolerance_px) || 1;
  const widthByLevel = new Map();
  for (const h of m.headings) {
    if (!widthByLevel.has(h.level)) widthByLevel.set(h.level, []);
    widthByLevel.get(h.level).push(h.width);
  }
  const medianWidth = new Map([...widthByLevel].map(([lvl, arr]) => [lvl, med(arr)]));
  const byLevel = new Map();
  for (const h of m.headings) {
    // A narrow heading is a card/compact role, not a page-level heading.
    const compact = h.inCard || (medianWidth.get(h.level) && h.width < medianWidth.get(h.level) * 0.6);
    const key = `${h.level}|${compact ? 'compact' : 'flow'}`;
    if (!byLevel.has(key)) byLevel.set(key, []);
    byLevel.get(key).push(h);
  }
  const out = [];
  for (const [groupKey, list] of byLevel) {
    const level = groupKey.split('|')[0];
    if (list.length < 3) continue;
    const counts = new Map();
    for (const h of list) {
      const key = headingSignature(h);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    if (ranked.length < 2) continue;
    const [topKey, topCount] = ranked[0];
    if (topCount < 2) continue;
    const majority = list.find((h) => headingSignature(h) === topKey);
    if (!majority) continue;
    for (const h of list) {
      if (headingSignature(h) === topKey) continue;
      const sizeDelta = Math.abs(h.fontPx - majority.fontPx);
      const weightDelta = Math.abs(Number(h.weight) - Number(majority.weight));
      const spacingDelta = Math.abs(parseFloat(h.letterSpacing) - parseFloat(majority.letterSpacing));
      if (sizeDelta <= tol && weightDelta === 0 && spacingDelta <= 0.2 && h.transform === majority.transform) continue;
      out.push(finding({
        rule: 'C1', cls: 'deviation', severity: 'major', ...ctx,
        selector: h.selector,
        reason: `H${level} оформлен иначе, чем остальные H${level}: ${h.fontPx}px/${h.weight}, ожидается ${majority.fontPx}px/${majority.weight}`,
        measured: { fontPx: h.fontPx, weight: h.weight, letterSpacing: h.letterSpacing, color: h.color, siblings: topCount },
        expected: { fontPx: majority.fontPx, weight: majority.weight, letterSpacing: majority.letterSpacing, color: majority.color, source: 'большинство однотипных заголовков' },
      }));
    }
  }
  return out;
}

export function ruleSectionBoundaries(m, ctx) {
  const sections = m.sections.filter((s) => s.contentWidth > 200 && s.headings.length + s.paragraphs.length > 1);
  if (sections.length < 3) return [];
  const lefts = sections.map((s) => s.contentLeft);
  const rights = sections.map((s) => s.contentRight);
  const baseLeft = med(lefts);
  const baseRight = med(rights);
  const baseWidth = med(sections.map((s) => s.contentWidth));
  const out = [];
  for (const s of sections) {
    const dl = Math.abs(s.contentLeft - baseLeft);
    // Narrower measure is a design intent (hero, lead), not a boundary defect:
    // compare the right edge only when the content width is comparable to the page norm.
    const comparableWidth = Math.abs(s.contentWidth - baseWidth) <= baseWidth * 0.15;
    // Right edge varies with content type (card borders, media); 24px tolerance.
    const dr = comparableWidth ? Math.abs(s.contentRight - baseRight) : 0;
    if (dl <= 4 && dr <= 24) continue;
    if (dl > 80) continue; // full-bleed section, different intent
    out.push(finding({
      rule: 'C2', cls: 'deviation', severity: 'major', ...ctx,
      selector: s.selector,
      reason: `Границы контента секции не совпадают с остальными: left ${s.contentLeft}${dr ? ` / right ${s.contentRight}` : ''}, типично ${baseLeft}${dr ? ` / ${baseRight}` : ''}`,
      measured: { left: s.contentLeft, right: s.contentRight, othersLeft: baseLeft, othersRight: baseRight, deltaLeft: Math.round(dl), deltaRight: Math.round(dr), comparableWidth },
      expected: { deltaLeft: '<= 4px', deltaRight: '<= 24px' },
    }));
  }
  return out;
}

export function ruleTextAlignment(m, ctx) {
  const out = [];
  for (const s of m.sections) {
    const blocks = [...s.headings.map((h) => ({ ...h, kind: 'h' })), ...s.paragraphs.map((p) => ({ ...p, kind: 'p' }))]
      .sort((a, b) => a.top - b.top || a.left - b.left);
    for (let i = 0; i < blocks.length; i++) {
      for (let j = i + 1; j < blocks.length; j++) {
        const a = blocks[i]; const b = blocks[j];
        const overlapY = Math.min(a.top + (a.height || 40), b.top + (b.height || 40)) - Math.max(a.top, b.top);
        const sideBySide = (a.left + a.width < b.left + 4) || (b.left + b.width < a.left + 4);
        if (!sideBySide) continue;
        if (overlapY < 40) continue;
        const delta = Math.abs(a.top - b.top);
        if (delta <= 8) continue;
        out.push(finding({
          rule: 'C3', cls: 'deviation', severity: 'minor', ...ctx,
          selector: a.selector,
          reason: `Соседние текстовые блоки не выровнены по верхней границе: расхождение ${Math.round(delta)}px`,
          measured: { first: { selector: a.selector, top: a.top }, second: { selector: b.selector, top: b.top }, delta: Math.round(delta) },
          expected: { delta: '<= 8px' },
        }));
      }
    }
  }
  return out;
}

export function ruleNarrowText(m, ctx) {
  const out = [];
  for (const s of m.sections) {
    const paras = s.paragraphs.filter((p) => p.chars >= 180 && p.lineCount >= 2);
    if (paras.length < 2) continue;
    const widest = Math.max(...paras.map((p) => p.contentWidth));
    for (const p of paras) {
      if (p.contentWidth > widest * 0.75) continue;
      if (p.fill < 0.8) continue;
      if (widest - p.contentWidth < 120) continue;
      // inside a narrow column the parent is narrow too: not an artificial constraint
      if (p.parentWidth && p.parentWidth < widest * 0.9) continue;
      out.push(finding({
        rule: 'C4', cls: 'deviation', severity: 'minor', ...ctx,
        selector: p.selector,
        reason: `Текст искусственно сужен: блок ${Math.round(p.contentWidth)}px при доступных ${Math.round(widest)}px, строк ${p.lineCount}`,
        measured: { contentWidth: p.contentWidth, availableWidth: widest, lineCount: p.lineCount, fill: p.fill },
        expected: { contentWidth: `>= ${Math.round(widest * 0.75)}px или объявленный узкий формат` },
      }));
    }
  }
  return out;
}

/**
 * Section padding is a design decision, so it is not flagged.
 * Only a large hole between two text blocks inside one column is reported, as a
 * recommendation for the owner to judge.
 */
export function ruleEmptySpace(m, ctx) {
  const out = [];
  for (const s of m.sections) {
    if (s.height < 320) continue;
    for (const band of s.bands || []) {
      if (band.gap < 260 || band.gap > 900) continue;
      const before = s.paragraphs.find((p) => p.selector === band.after) || s.headings.find((h) => h.selector === band.after);
      const after = s.paragraphs.find((p) => p.selector === band.before) || s.headings.find((h) => h.selector === band.before);
      if (!before || !after) continue;
      out.push(finding({
        rule: 'C5', cls: 'recommendation', severity: 'minor', ...ctx,
        selector: band.after,
        reason: `Пустая полоса ${Math.round(band.gap)}px между текстовыми блоками внутри секции`,
        measured: band, expected: { maxBand: 260, note: 'проверить, разделитель это или дефект' },
        confidence: 'heuristic',
      }));
    }
  }
  return out;
}

export function ruleLineBreaks(m, ctx, thresholds) {
  const fillMin = num(thresholds.line_fill_min) || 0.72;
  const out = [];
  for (const p of m.paragraphs) {
    if (p.lineCount < 2) continue;
    if (p.chars < 80) continue;
    if (p.lastRatio > 0 && p.lastRatio < 0.18 && p.lineCount >= 3) {
      out.push(finding({
        rule: 'C6', cls: 'deviation', severity: 'minor', ...ctx,
        selector: p.selector,
        reason: `Строка-сирота: последняя строка занимает ${Math.round(p.lastRatio * 100)}% ширины блока`,
        measured: { lineCount: p.lineCount, lastRatio: p.lastRatio, lastWords: p.lastWords },
        expected: { lastRatio: '>= 0.18' },
      }));
    } else if (p.lastWords === 1 && p.lineCount >= 2) {
      out.push(finding({
        rule: 'C6', cls: 'deviation', severity: 'minor', ...ctx,
        selector: p.selector,
        reason: 'Последняя строка состоит из одного слова',
        measured: { lineCount: p.lineCount, lastWords: p.lastWords },
        expected: { lastWords: '>= 2' },
      }));
    } else if (p.fill < fillMin && p.contentWidth > 420 && /[а-яё]/i.test(p.text)) {
      const lastWord = p.lines?.[p.lines.length - 1]?.last || '';
      if (lastWord.length >= 8) {
        out.push(finding({
          rule: 'C6', cls: 'deviation', severity: 'minor', ...ctx,
          selector: p.selector,
          reason: `Неудачный перенос: строка заполнена на ${Math.round(p.fill * 100)}%, последнее слово «${lastWord}»`,
          measured: { fill: p.fill, lineCount: p.lineCount, lastWord },
          expected: { fill: `>= ${fillMin}` },
        }));
      }
    }
  }
  return out;
}

export function ruleCardAnatomy(m, ctx, thresholds) {
  const tol = { ...DEFAULT_THRESHOLDS.card_anatomy_tolerance, ...(thresholds.card_anatomy_tolerance || {}) };
  const out = [];
  for (const s of m.sections) {
    if (s.cards.length < 2) continue;
    const rows = new Map();
    for (const c of s.cards) {
      const key = Math.round(c.top / 10);
      if (!rows.has(key)) rows.set(key, []);
      rows.get(key).push(c);
    }
    for (const row of rows.values()) {
      if (row.length < 2) continue;
      const ref = row[0];
      if (!ref.titlePx) continue;
      for (const c of row.slice(1)) {
        if (!c.titlePx) continue;
        // different widths mean different roles, not inconsistent anatomy
        if (Math.abs(c.width - ref.width) > Math.max(24, ref.width * 0.2)) continue;
        // a bordered row and a rounded card are different surface languages
        if ((parseFloat(ref.radius) > 0) !== (parseFloat(c.radius) > 0)) continue;
        if (ref.padTop < 8 || c.padTop < 8) continue;
        const diffs = [];
        if (Math.abs(c.padTop - ref.padTop) > tol.pad) diffs.push(`padding ${c.padTop}≠${ref.padTop}`);
        if (c.radius !== ref.radius) diffs.push(`radius ${c.radius}≠${ref.radius}`);
        if (ref.imgRatio && c.imgRatio && Math.abs(c.imgRatio - ref.imgRatio) > tol.ratio) diffs.push(`media ${c.imgRatio.toFixed(2)}≠${ref.imgRatio.toFixed(2)}`);
        if (ref.titlePx && c.titlePx && Math.abs(c.titlePx - ref.titlePx) > tol.title) diffs.push(`title ${c.titlePx}≠${ref.titlePx}`);
        if (c.hasCta !== ref.hasCta) diffs.push('действие есть только в части карточек');
        if (!diffs.length) continue;
        out.push(finding({
          rule: 'C7', cls: 'deviation', severity: 'major', ...ctx,
          selector: c.selector,
          reason: `Карточка в ряду отличается от соседней: ${diffs.join(', ')}`,
          measured: { card: c, reference: ref },
          expected: { anatomy: 'одинаковая для карточек одного ряда' },
        }));
      }
    }
  }
  return out;
}

export function ruleSectionRhythm(m, ctx) {
  const s = m.sections;
  if (s.length < 3) return [];
  const visualGaps = [];
  for (let i = 1; i < s.length; i++) {
    visualGaps.push({ from: s[i - 1].selector, to: s[i].selector, gap: Math.round(s[i - 1].gapBottom + s[i].gapTop) });
  }
  const base = med(visualGaps.map((g) => g.gap));
  if (!base) return [];
  return visualGaps.filter((g) => g.gap > base * 2.2 && g.gap > 160).map((g) => finding({
    rule: 'C8', cls: 'deviation', severity: 'minor', ...ctx,
    selector: g.to,
    reason: `Межсекционный разрыв ${g.gap}px при типичном ${Math.round(base)}px`,
    measured: g, expected: { gap: `~${Math.round(base)}px` },
  }));
}

/* ---------------- recommendations ---------------- */

export function ruleLineLength(m, ctx, thresholds) {
  const [minEm, maxEm] = thresholds.line_length_em || DEFAULT_THRESHOLDS.line_length_em;
  const out = [];
  for (const p of m.paragraphs) {
    if (!p.lineCount || p.fontPx <= 0 || p.chars < 60) continue;
    const em = p.maxLine / p.fontPx;
    if (em <= maxEm && em >= minEm) continue;
    if (em > maxEm) {
      out.push(finding({
        rule: 'R1', cls: 'recommendation', severity: 'minor', ...ctx,
        selector: p.selector,
        reason: `Длина строки ${em.toFixed(1)}em при коридоре ${minEm}–${maxEm}em (${Math.round(p.maxLine)}px при ${p.fontPx}px)`,
        measured: { lineEm: Number(em.toFixed(1)), maxLine: p.maxLine, fontPx: p.fontPx, lineCount: p.lineCount },
        expected: { lineEm: `${minEm}–${maxEm}` },
      }));
    }
  }
  return out;
}

export function ruleLineFill(m, ctx, thresholds) {
  const min = num(thresholds.line_fill_min) || 0.72;
  return m.paragraphs
    .filter((p) => p.chars >= 120 && p.lineCount >= 3 && p.contentWidth > 500 && p.fill > 0 && p.fill < min - 0.08)
    .slice(0, 12)
    .map((p) => finding({
      rule: 'R2', cls: 'recommendation', severity: 'minor', ...ctx,
      selector: p.selector,
      reason: `Строка заполнена на ${Math.round(p.fill * 100)}%: контейнер шире, чем нужно тексту`,
      measured: { fill: p.fill, contentWidth: p.contentWidth, lineCount: p.lineCount },
      expected: { fill: `>= ${min}` },
    }));
}

export function ruleDensityBalance(m, ctx) {
  const s = m.sections;
  const out = [];
  for (let i = 1; i < s.length; i++) {
    const a = s[i - 1]; const b = s[i];
    if (a.height < 300 || b.height < 300) continue;
    if (a.density < 0.2 && b.density > 0.5) {
      out.push(finding({
        rule: 'R3', cls: 'recommendation', severity: 'info', ...ctx,
        selector: a.selector,
        reason: `Плотность соседних секций различается: ${Math.round(a.density * 100)}% против ${Math.round(b.density * 100)}%`,
        measured: { previous: a.density, next: b.density },
        expected: { note: 'проверить, оправдан ли разрыв' },
      }));
    }
  }
  return out;
}

export function ruleTypeScale(m, ctx, thresholds, brand) {
  const scale = brand?.tokens?.fontScale;
  const sizes = m.fontSizes.filter((s) => s.count >= 3);
  if (Array.isArray(scale) && scale.length) {
    const allowed = new Set(scale.map((v) => Math.round(v)));
    return sizes.filter((s) => ![...allowed].some((a) => Math.abs(a - s.size) <= 1)).map((s) => finding({
      rule: 'R4', cls: 'recommendation', severity: 'minor', ...ctx,
      selector: '',
      reason: `Размер ${s.size}px вне типошкалы бренда (${scale.join(', ')})`,
      measured: { fontPx: s.size, usage: s.count }, expected: { scale },
    }));
  }
  if (sizes.length <= 8) return [];
  return [finding({
    rule: 'R4', cls: 'recommendation', severity: 'minor', ...ctx,
    selector: '',
    reason: `На странице ${sizes.length} различных размеров шрифта — шкала не нормализована`,
    measured: { sizes: sizes.slice(0, 12) }, expected: { distinctSizes: '<= 8' },
  })];
}

/**
 * @param {object} metrics page model from collectPage
 * @param {object} opts {brand, route, viewport, locale}
 */
export function evaluateRules(metrics, opts = {}) {
  const thresholds = thresholdsOf(opts.brand);
  const ctx = {
    route: opts.route || new URL(metrics.url).pathname,
    viewport: opts.viewport || metrics.viewport,
    locale: opts.locale || metrics.locale,
  };
  const findings = [
    ...ruleOverflow(metrics, ctx),
    ...ruleClippedHeadings(metrics, ctx),
    ...ruleBrokenImages(metrics, ctx),
    ...ruleTapTargets(metrics, ctx, thresholds),
    ...ruleContrast(metrics, ctx, thresholds),
    ...ruleHeadingConsistency(metrics, ctx, thresholds),
    ...ruleSectionBoundaries(metrics, ctx),
    ...ruleTextAlignment(metrics, ctx),
    ...ruleNarrowText(metrics, ctx),
    ...ruleEmptySpace(metrics, ctx, thresholds),
    ...ruleLineBreaks(metrics, ctx, thresholds),
    ...ruleCardAnatomy(metrics, ctx, thresholds),
    ...ruleSectionRhythm(metrics, ctx),
    ...ruleLineLength(metrics, ctx, thresholds),
    ...ruleLineFill(metrics, ctx, thresholds),
    ...ruleDensityBalance(metrics, ctx),
    ...ruleTypeScale(metrics, ctx, thresholds, opts.brand),
  ];
  return findings;
}
