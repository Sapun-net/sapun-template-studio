import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = process.env.STUDIO_DATA_DIR ? path.resolve(process.env.STUDIO_DATA_DIR) : path.join(ROOT, 'data');
export const MEDIA_DIR = path.join(DATA_DIR, 'media');
export const WORKSPACE_DIR = path.join(DATA_DIR, 'workspaces');
export const DOWNLOAD_DIR = path.join(DATA_DIR, 'downloads');
export const PUBLIC_DIR = path.join(ROOT, 'public');

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function id(prefix = '') {
  const raw = crypto.randomBytes(8).toString('hex');
  return prefix ? `${prefix}_${raw}` : raw;
}

export function slugify(text, fallback = 'project') {
  const map = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
  const latin = String(text || '').toLowerCase().split('').map((ch) => map[ch] ?? ch).join('');
  const slug = latin.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return slug || fallback;
}

export function nowIso() {
  return new Date().toISOString();
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function stripTags(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function fetchText(url, { timeout = 25000, headers = {}, method = 'GET' } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, {
      method,
      redirect: 'follow',
      signal: ctrl.signal,
      headers: {
        'user-agent': 'SAPUN-Site-Studio/0.1 (+local research tool; contact: sapun.net)',
        accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        'accept-language': 'en,ru;q=0.8',
        ...headers,
      },
    });
    const text = await res.text();
    return { ok: res.ok, status: res.status, url: res.url, text, headers: res.headers };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchJson(url, { timeout = 25000, headers = {}, retries = 1 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(url, {
        redirect: 'follow',
        signal: ctrl.signal,
        headers: {
          accept: 'application/vnd.github+json',
          'user-agent': 'SAPUN-Site-Studio/0.1',
          'x-github-api-version': '2022-11-28',
          ...headers,
        },
      });
      const text = await res.text();
      let data = null;
      try { data = JSON.parse(text); } catch { /* non-json */ }
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} for ${url}${data?.message ? `: ${data.message}` : ''}`);
        err.status = res.status;
        err.data = data;
        throw err;
      }
      return { data, headers: res.headers, url: res.url };
    } catch (err) {
      lastErr = err;
      if (attempt < retries && (err.name === 'AbortError' || err.status >= 500 || err.status === 0)) {
        await new Promise((r) => setTimeout(r, 900 * (attempt + 1)));
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

export async function downloadFile(url, dest, { timeout = 90000 } = {}) {
  ensureDir(path.dirname(dest));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: { 'user-agent': 'SAPUN-Site-Studio/0.1' },
    });
    if (!res.ok) throw new Error(`Download failed: HTTP ${res.status} ${url}`);
    const buf = Buffer.from(await res.arrayBuffer());
    await fsp.writeFile(dest, buf);
    return { path: dest, bytes: buf.length, sha256: sha256(buf), contentType: res.headers.get('content-type') };
  } finally {
    clearTimeout(timer);
  }
}

export function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export async function sha256File(file) {
  const buf = await fsp.readFile(file);
  return sha256(buf);
}

export function execFileP(command, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { maxBuffer: 20 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

export function assertInside(base, target) {
  const rel = path.relative(path.resolve(base), path.resolve(target));
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Unsafe path outside ${base}: ${target}`);
  }
  return target;
}

export function median(nums) {
  const arr = nums.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!arr.length) return 0;
  const mid = Math.floor(arr.length / 2);
  return arr.length % 2 ? arr[mid] : Math.round((arr[mid - 1] + arr[mid]) / 2);
}

export function pctDelta(a, b) {
  if (!Number.isFinite(a) || !Number.isFinite(b) || a === 0) return null;
  return Math.abs(a - b) / a;
}

export function hostOf(url) {
  try { return new URL(url).host.replace(/^www\./, ''); } catch { return ''; }
}

export function normalizeUrl(url) {
  if (!url) return '';
  try {
    const u = new URL(url);
    u.hash = '';
    return u.toString().replace(/\/$/, '');
  } catch { return String(url || '').trim(); }
}

export function logStep(log, step, message, detail) {
  const entry = { at: nowIso(), step, message, ...(detail ? { detail } : {}) };
  log.push(entry);
  return entry;
}
