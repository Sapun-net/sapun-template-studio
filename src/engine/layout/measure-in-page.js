/**
 * Layout-side measurement. Runs in the browser over an assembled composition.
 * Measures real line boxes, not character counts.
 */
export function measureComposition(cfg = {}) {
  const px = (n) => Math.round(n * 10) / 10;
  const selector = cfg.selector || '[data-pattern]';

  function cssPath(el) {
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
        words.push({ top: r.top + window.scrollY, left: r.left, right: r.right, t: m[0] });
      }
    }
    if (!words.length) return [];
    words.sort((a, b) => a.top - b.top || a.left - b.left);
    const lines = [];
    for (const w of words) {
      let line = lines.find((l) => Math.abs(l.top - w.top) <= 3);
      if (!line) { line = { top: w.top, left: w.left, right: w.right, words: [] }; lines.push(line); }
      line.left = Math.min(line.left, w.left);
      line.right = Math.max(line.right, w.right);
      line.words.push(w.t);
    }
    lines.sort((a, b) => a.top - b.top);
    return lines.map((l) => ({ width: px(l.right - l.left), words: l.words.length, last: l.words[l.words.length - 1] || '' }));
  }

  function measureSlot(el, name) {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    const lines = lineBoxes(el);
    const widths = lines.map((l) => l.width);
    const maxLine = widths.length ? Math.max(...widths) : 0;
    const lastLine = widths.length ? widths[widths.length - 1] : 0;
    const inner = Math.max(1, r.width - padX);
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();

    let count = 0;
    let itemMaxLines = 0;
    let aspect = 0;
    if (name === 'items') {
      const items = [...el.querySelectorAll('.de-card')];
      count = items.length;
      for (const item of items) {
        const l = lineBoxes(item).length;
        if (l > itemMaxLines) itemMaxLines = l;
      }
    } else if (name === 'bullets' || name === 'steps') {
      count = el.querySelectorAll('li').length;
    } else if (name === 'stats') {
      count = el.querySelectorAll('.de-stat').length;
    } else if (name === 'actions') {
      count = el.querySelectorAll('a,button').length;
    }
    if (name === 'media') {
      const box = el.querySelector('svg,img') || el;
      const br = box.getBoundingClientRect();
      aspect = br.height > 0 ? px(br.width / br.height) : 0;
    }

    return {
      name,
      selector: cssPath(el),
      empty: text.length === 0 && count === 0 && !aspect,
      width: px(r.width),
      innerWidth: px(inner),
      fontPx: px(parseFloat(cs.fontSize)),
      lineHeight: cs.lineHeight === 'normal' ? 0 : px(parseFloat(cs.lineHeight)),
      lines: lines.length,
      maxLine: px(maxLine),
      lastLine: px(lastLine),
      lastRatio: maxLine ? px(lastLine / maxLine) : 0,
      fill: maxLine ? px(Math.min(1, maxLine / inner)) : 0,
      chars: text.length,
      count,
      itemMaxLines,
      aspect,
    };
  }

  const blocks = [];
  for (const el of document.querySelectorAll(selector)) {
    const r = el.getBoundingClientRect();
    const slots = {};
    for (const slotEl of el.querySelectorAll('[data-slot]')) {
      const name = slotEl.getAttribute('data-slot');
      slots[name] = measureSlot(slotEl, name);
    }
    blocks.push({
      candidate: el.getAttribute('data-candidate') || '',
      pattern: el.getAttribute('data-pattern') || '',
      variant: el.getAttribute('data-variant') || '',
      selector: cssPath(el),
      width: px(r.width),
      height: px(r.height),
      overflowX: el.scrollWidth > el.clientWidth + 2 || r.right > document.documentElement.clientWidth + 2,
      slots,
    });
  }

  return {
    viewport: window.innerWidth,
    docOverflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    pageHeight: document.documentElement.scrollHeight,
    blocks,
  };
}
