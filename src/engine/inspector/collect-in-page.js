/**
 * Page-side collector. Runs inside the browser via page.evaluate(collectPage, cfg).
 * Must stay self-contained: no imports, no references to Node scope.
 * Returns a JSON-serializable measurement model; rules are evaluated in Node.
 */
export function collectPage(cfg = {}) {
  const px = (n) => Math.round(n * 10) / 10;
  const abs = (r) => ({ top: px(r.top + window.scrollY), left: px(r.left), right: px(r.right), width: px(r.width), height: px(r.height) });

  const visible = (el) => {
    if (!el || el.nodeType !== 1) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };

  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  function cssPath(el) {
    if (!el || el.nodeType !== 1) return '';
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur !== document.documentElement) {
      let part = cur.tagName.toLowerCase();
      const parent = cur.parentElement;
      if (parent) {
        const same = [...parent.children].filter((c) => c.tagName === cur.tagName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(cur) + 1})`;
      }
      parts.unshift(part);
      if (cur === document.body) break;
      cur = parent;
    }
    return parts.join(' > ');
  }

  /** Word-level line boxes: the only reliable way to get real line geometry. */
  function lineBoxes(el) {
    const words = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.nodeValue && n.nodeValue.trim().length ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
    });
    let node;
    while ((node = walker.nextNode())) {
      const value = node.nodeValue;
      const re = /\S+/g;
      let m;
      while ((m = re.exec(value))) {
        const range = document.createRange();
        try { range.setStart(node, m.index); range.setEnd(node, m.index + m[0].length); } catch { continue; }
        const r = range.getBoundingClientRect();
        if (r.width < 0.5 || r.height < 1) continue;
        words.push({ top: r.top + window.scrollY, left: r.left, right: r.right, w: r.width, t: m[0] });
      }
    }
    if (!words.length) return [];
    words.sort((a, b) => a.top - b.top || a.left - b.left);
    const lines = [];
    for (const w of words) {
      let line = null;
      for (const l of lines) if (Math.abs(l.top - w.top) <= 3) { line = l; break; }
      if (!line) { line = { top: w.top, left: w.left, right: w.right, words: [] }; lines.push(line); }
      line.left = Math.min(line.left, w.left);
      line.right = Math.max(line.right, w.right);
      line.words.push(w.t);
    }
    lines.sort((a, b) => a.top - b.top);
    return lines.map((l) => ({ top: px(l.top), width: px(l.right - l.left), words: l.words.length, last: l.words.slice(-1)[0] || '' }));
  }

  function textBlock(el, index) {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const lines = lineBoxes(el);
    const contentWidth = Math.max(1, r.width - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0));
    const widths = lines.map((l) => l.width);
    const maxLine = widths.length ? Math.max(...widths) : 0;
    const lastLine = widths.length ? widths[widths.length - 1] : 0;
    const text = clean(el.textContent);
    const longestWord = text.split(' ').reduce((a, b) => (b.length > a.length ? b : a), '');
    return {
      selector: cssPath(el),
      index,
      text: text.slice(0, 120),
      chars: text.length,
      words: text ? text.split(' ').length : 0,
      longestWord: longestWord.length,
      fontPx: px(parseFloat(cs.fontSize)),
      weight: cs.fontWeight,
      lineHeight: cs.lineHeight === 'normal' ? px(parseFloat(cs.fontSize) * 1.2) : px(parseFloat(cs.lineHeight)),
      letterSpacing: cs.letterSpacing === 'normal' ? '0px' : cs.letterSpacing,
      color: cs.color,
      align: cs.textAlign,
      width: px(r.width),
      parentWidth: px(el.parentElement ? el.parentElement.getBoundingClientRect().width : r.width),
      contentWidth: px(contentWidth),
      lineCount: lines.length,
      maxLine: px(maxLine),
      lastLine: px(lastLine),
      lastWords: lines.length ? lines[lines.length - 1].words : 0,
      fill: maxLine ? px(Math.min(1, maxLine / Math.max(1, contentWidth))) : 0,
      lastRatio: maxLine ? px(lastLine / maxLine) : 0,
      lines: lines.slice(0, 12),
      top: px(r.top + window.scrollY),
      left: px(r.left),
    };
  }

  const BLOCK_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'P', 'LI', 'BLOCKQUOTE', 'FIGCAPTION', 'DT', 'DD']);
  const isTextBlock = (el) => {
    if (!BLOCK_TAGS.has(el.tagName)) return false;
    const t = clean(el.textContent);
    return t.length >= 2;
  };

  /* ---------- page-level ---------- */

  const doc = {
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    scrollHeight: document.documentElement.scrollHeight,
    bodyFont: getComputedStyle(document.body).fontFamily.split(',')[0].replace(/["']/g, '').trim(),
    bodyFontPx: px(parseFloat(getComputedStyle(document.body).fontSize)),
  };
  const pageOverflow = doc.scrollWidth > doc.clientWidth + 1;

  const overflow = [];
  if (pageOverflow) {
    for (const el of document.querySelectorAll('body *')) {
      if (!visible(el)) continue;
      const cs = getComputedStyle(el);
      if (cs.position === 'fixed') continue;
      const r = el.getBoundingClientRect();
      if (r.right <= doc.clientWidth + 2 && r.left >= -2) continue;
      let p = el.parentElement;
      let clipped = false;
      while (p && p !== document.body) {
        if (getComputedStyle(p).overflowX !== 'visible') { clipped = true; break; }
        p = p.parentElement;
      }
      if (clipped) continue;
      overflow.push({ selector: cssPath(el), left: px(r.left), right: px(r.right), text: clean(el.textContent).slice(0, 60) });
    }
  }

  /* ---------- sections ---------- */

  const main = document.querySelector('main') || document.body;
  let sectionEls = [...main.children].filter((el) => el.tagName === 'SECTION' && visible(el));
  if (sectionEls.length < 2) {
    sectionEls = [...main.children].filter((el) => visible(el) && el.getBoundingClientRect().height > 120);
  }
  // nested <section> cards are not page sections
  sectionEls = sectionEls.filter((el) => !sectionEls.some((other) => other !== el && other.contains(el)));

  const sections = sectionEls.map((section, si) => {
    const sr = section.getBoundingClientRect();
    const cs = getComputedStyle(section);

    const headings = [...section.querySelectorAll('h1,h2,h3,h4')]
      .filter((h) => visible(h) && clean(h.textContent).length > 0)
      .map((h) => {
        const hr = h.getBoundingClientRect();
        const hcs = getComputedStyle(h);
        const lines = lineBoxes(h);
        return {
          selector: cssPath(h), level: Number(h.tagName.slice(1)), text: clean(h.textContent).slice(0, 120),
          fontPx: px(parseFloat(hcs.fontSize)), weight: hcs.fontWeight,
          letterSpacing: hcs.letterSpacing === 'normal' ? '0px' : hcs.letterSpacing,
          lineHeight: hcs.lineHeight === 'normal' ? 0 : px(parseFloat(hcs.lineHeight)),
          color: hcs.color, transform: hcs.textTransform,
          top: px(hr.top + window.scrollY), left: px(hr.left), width: px(hr.width),
          inCard: (() => {
            let cur = h.parentElement;
            let depth = 0;
            while (cur && cur !== section && depth < 6) {
              const c = getComputedStyle(cur);
              if (c.backgroundColor !== 'rgba(0, 0, 0, 0)' || parseFloat(c.borderTopWidth) > 0) return true;
              cur = cur.parentElement;
              depth += 1;
            }
            return false;
          })(),
          lineCount: lines.length, maxLine: lines.length ? px(Math.max(...lines.map((l) => l.width))) : 0,
          lastLine: lines.length ? px(lines[lines.length - 1].width) : 0,
          clipped: h.scrollWidth > h.clientWidth + 2 && ['hidden', 'clip'].includes(hcs.overflowX),
        };
      });

    const paragraphs = [...section.querySelectorAll('p,li,blockquote,figcaption')]
      .filter((el) => visible(el) && clean(el.textContent).length >= 40)
      .filter((el) => !el.querySelector('p,li'))
      .map((el, i) => textBlock(el, i));

    // content boundaries: text blocks and media, not full-bleed wrappers
    const contentEls = [...section.querySelectorAll('h1,h2,h3,h4,p,li,img,figure')]
      .filter((el) => {
        if (!visible(el)) return false;
        const r = el.getBoundingClientRect();
        return r.width > 60 && r.height > 12;
      });
    const lefts = contentEls.map((el) => el.getBoundingClientRect().left).sort((a, b) => a - b);
    const rights = contentEls.map((el) => el.getBoundingClientRect().right).sort((a, b) => a - b);
    const q = (arr, p) => (arr.length ? arr[Math.min(arr.length - 1, Math.max(0, Math.floor(arr.length * p)))] : 0);
    const contentLeft = px(q(lefts, 0.05));
    const contentRight = px(q(rights, 0.95));

    // content bands for empty-space analysis
    const candidates = [...section.querySelectorAll('*')]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        if (!visible(el)) return false;
        if (['SECTION', 'MAIN', 'BODY', 'HTML'].includes(el.tagName)) return false;
        if (el.closest('details:not([open])')) return false;
        return r.height > 24 && r.width > 80 && (isTextBlock(el) || el.tagName === 'IMG' || el.tagName === 'BUTTON' || el.tagName === 'A');
      });
    const picked = [];
    for (const el of candidates.sort((a, b) => {
      const ra = a.getBoundingClientRect(); const rb = b.getBoundingClientRect();
      return rb.width * rb.height - ra.width * ra.height;
    })) {
      const r = el.getBoundingClientRect();
      const box = { top: r.top + window.scrollY, left: r.left, right: r.right, bottom: r.bottom + window.scrollY };
      const inside = picked.some((p) => box.top >= p.top - 2 && box.bottom <= p.bottom + 2 && box.left >= p.left - 2 && box.right <= p.right + 2);
      if (!inside) picked.push({ ...box, tag: el.tagName, selector: cssPath(el) });
    }
    picked.sort((a, b) => a.top - b.top);
    const bands = [];
    for (let i = 1; i < picked.length; i++) {
      const gap = picked[i].top - picked[i - 1].bottom;
      if (gap > 0) bands.push({ after: picked[i - 1].selector, before: picked[i].selector, gap: px(gap), top: px(picked[i - 1].bottom) });
    }

    // cards
    const rawCards = [...section.querySelectorAll('*')].filter((el) => {
      if (!visible(el) || ['SECTION', 'MAIN', 'BODY', 'HTML'].includes(el.tagName)) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 180 || r.width > 720 || r.height < 90 || r.height > 1100) return false;
      const c = getComputedStyle(el);
      const hasSurface = c.backgroundColor !== 'rgba(0, 0, 0, 0)' || parseFloat(c.borderTopWidth) > 0 || c.boxShadow !== 'none';
      if (!hasSurface) return false;
      return Boolean(el.querySelector('h2,h3,h4,img,button,a[href]'));
    });
    const cards = rawCards.filter((el) => {
      const r = el.getBoundingClientRect();
      // keep the innermost surface of a nested pair
      return !rawCards.some((other) => other !== el && el.contains(other) &&
        Math.abs(other.getBoundingClientRect().top - r.top) < 3 &&
        Math.abs(other.getBoundingClientRect().width - r.width) < 3);
    }).map((el) => {
      const r = el.getBoundingClientRect();
      const c = getComputedStyle(el);
      const img = el.querySelector('img');
      const ir = img ? img.getBoundingClientRect() : null;
      const title = el.querySelector('h2,h3,h4');
      const cs2 = title ? getComputedStyle(title) : null;
      return {
        selector: cssPath(el),
        top: px(r.top + window.scrollY), left: px(r.left), width: px(r.width), height: px(r.height),
        padTop: px(parseFloat(c.paddingTop)), padLeft: px(parseFloat(c.paddingLeft)),
        radius: c.borderTopLeftRadius, border: px(parseFloat(c.borderTopWidth)),
        bg: c.backgroundColor,
        imgRatio: ir && ir.height > 0 ? px(ir.width / ir.height) : 0,
        titlePx: cs2 ? px(parseFloat(cs2.fontSize)) : 0,
        titleWeight: cs2 ? cs2.fontWeight : '',
        hasCta: Boolean(el.querySelector('button,a[href]')),
        textChars: clean(el.textContent).length,
      };
    });

    const firstBand = picked[0];
    const lastBand = picked[picked.length - 1];
    return {
      index: si,
      selector: cssPath(section),
      top: px(sr.top + window.scrollY),
      height: px(sr.height),
      width: px(sr.width),
      bg: cs.backgroundColor,
      padTop: px(parseFloat(cs.paddingTop)),
      padBottom: px(parseFloat(cs.paddingBottom)),
      borderTop: px(parseFloat(cs.borderTopWidth)),
      borderBottom: px(parseFloat(cs.borderBottomWidth)),
      contentLeft, contentRight, contentWidth: px(contentRight - contentLeft),
      gapTop: firstBand ? px(firstBand.top - (sr.top + window.scrollY)) : 0,
      gapBottom: lastBand ? px((sr.top + sr.height + window.scrollY) - lastBand.bottom) : 0,
      bands: bands.filter((b) => b.gap > 40),
      headings, paragraphs, cards,
      density: sr.height > 0 ? px(Math.min(1, picked.reduce((sum, b) => sum + (b.bottom - b.top) * (b.right - b.left), 0) / (sr.width * sr.height))) : 0,
    };
  });

  /* ---------- contrast ---------- */

  const parseColor = (value) => {
    const m = String(value).match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const parts = m[1].split(',').map((v) => parseFloat(v));
    return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
  };
  const lum = ({ r, g, b }) => {
    const f = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (a, b) => {
    const l1 = lum(a); const l2 = lum(b);
    return px((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05));
  };
  const bgOf = (el) => {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const cs = getComputedStyle(cur);
      if (cs.backgroundImage && cs.backgroundImage !== 'none') return null;
      const c = parseColor(cs.backgroundColor);
      if (c && c.a >= 0.9) return c;
      cur = cur.parentElement;
    }
    return { r: 255, g: 255, b: 255, a: 1 };
  };

  const contrast = [];
  const contrastSeen = new Set();
  for (const el of document.querySelectorAll('h1,h2,h3,h4,p,li,span,a,button,label')) {
    if (!visible(el)) continue;
    if (el.children.length > 0) continue;
    const t = clean(el.textContent);
    if (t.length < 8) continue;
    const cs = getComputedStyle(el);
    const fg = parseColor(cs.color);
    const bg = bgOf(el);
    if (!fg || !bg) continue;
    const size = parseFloat(cs.fontSize);
    const bold = Number(cs.fontWeight) >= 700;
    const large = size >= 24 || (size >= 18.66 && bold);
    const key = `${t.slice(0, 60)}|${ratio(fg, bg)}`;
    if (contrastSeen.has(key)) continue;
    contrastSeen.add(key);
    contrast.push({
      selector: cssPath(el), text: t.slice(0, 50), fontPx: px(size),
      ratio: ratio(fg, bg), required: large ? 3 : 4.5, large,
    });
  }

  /* ---------- tap targets ---------- */

  const targets = [];
  for (const el of document.querySelectorAll('a[href],button,[role="button"],input,select,summary')) {
    if (!visible(el)) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'inline') continue;
    if (el.tagName === 'A') {
      // a plain text link is not a button-like target; only visually styled controls are measured
      const alphaOf = (value) => {
        const m = String(value).match(/rgba?\(([^)]+)\)/);
        if (!m) return 1;
        const parts = m[1].split(',').map((v) => parseFloat(v));
        return parts.length > 3 ? parts[3] : 1;
      };
      const hasBg = alphaOf(cs.backgroundColor) > 0.05;
      const hasBorder = parseFloat(cs.borderTopWidth) > 0 && alphaOf(cs.borderTopColor) > 0.05;
      if (!hasBg && !hasBorder) continue;
    }
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    targets.push({ selector: cssPath(el), width: px(r.width), height: px(r.height), tag: el.tagName, label: clean(el.textContent || el.getAttribute('aria-label')).slice(0, 40) });
  }

  /* ---------- media ---------- */

  const images = [];
  for (const img of document.images) {
    if (!visible(img)) continue;
    const r = img.getBoundingClientRect();
    images.push({
      selector: cssPath(img), src: (img.currentSrc || img.src || '').slice(-120),
      naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight,
      width: px(r.width), height: px(r.height),
      ratio: r.height > 0 ? px(r.width / r.height) : 0,
      alt: img.getAttribute('alt') || '',
      loading: img.loading || '',
      objectFit: getComputedStyle(img).objectFit,
    });
  }

  /* ---------- type scale ---------- */

  const sizeCount = {};
  for (const el of document.querySelectorAll('h1,h2,h3,h4,p,li,span,a,button,label')) {
    if (!visible(el)) continue;
    if (el.children.length > 0) continue;
    if (clean(el.textContent).length < 4) continue;
    const s = px(parseFloat(getComputedStyle(el).fontSize));
    sizeCount[s] = (sizeCount[s] || 0) + 1;
  }

  const headings = sections.flatMap((s) => s.headings.map((h) => ({ ...h, sectionIndex: s.index, sectionSelector: s.selector })));
  const paragraphs = sections.flatMap((s) => s.paragraphs.map((p, i) => ({ ...p, sectionIndex: s.index, sectionSelector: s.selector })));

  return {
    url: location.href,
    title: document.title,
    viewport: window.innerWidth,
    locale: cfg.locale || document.documentElement.lang || '',
    doc,
    pageOverflow,
    overflow: overflow.slice(0, 10),
    sections,
    headings,
    paragraphs,
    images,
    targets,
    contrast: contrast.filter((c) => c.ratio < c.required).slice(0, 40),
    fontSizes: Object.entries(sizeCount).map(([size, count]) => ({ size: Number(size), count })).sort((a, b) => b.count - a.count),
    generatedAt: new Date().toISOString(),
  };
}
