import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR, assertInside, ensureDir, nowIso } from './util.js';

export const MAX_ATTACHMENTS = 10;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENT_COMMENT = 4000;
export const ATTACHMENT_ROOT = path.join(DATA_DIR, 'attachments');
export const ALLOWED_MIME = new Set(['image/png', 'image/jpeg', 'image/webp']);
const EXT_BY_MIME = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp' };
const MIME_BY_EXT = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
const SAFE_ID = /^[A-Za-z0-9_-]{1,120}$/;

function fail(message, code = 'ATTACHMENT_ERROR') {
  const err = new Error(message);
  err.code = code;
  return err;
}

function safeSegment(value, label) {
  const text = String(value || '');
  if (!SAFE_ID.test(text)) throw fail(`Некорректный ${label}`, 'ATTACHMENT_PATH');
  return text;
}

function cleanComment(value) {
  return String(value ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
    .slice(0, MAX_ATTACHMENT_COMMENT);
}

function cleanFileName(value, ext) {
  let name = path.basename(String(value || '').normalize('NFKC'))
    .replace(/[\\/]/g, '-')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  if (!name) name = `screenshot${ext}`;
  const currentExt = path.extname(name).toLowerCase();
  const stem = path.basename(name, currentExt).trim().slice(0, 120) || 'screenshot';
  return `${stem}${ext}`;
}

function detectImage(buffer) {
  if (!buffer.length) throw fail('Пустой файл', 'ATTACHMENT_EMPTY');
  if (buffer.length > MAX_ATTACHMENT_BYTES) throw fail(`Файл больше ${MAX_ATTACHMENT_BYTES / 1024 / 1024} МиБ`, 'ATTACHMENT_TOO_LARGE');
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { mime: 'image/png', ext: '.png' };
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', ext: '.jpg' };
  }
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { mime: 'image/webp', ext: '.webp' };
  }
  const head = buffer.subarray(0, 32).toString('ascii').toLowerCase();
  if (head.includes('ftypheic') || head.includes('ftypheix') || head.includes('ftypmif1') || head.includes('ftypmsf1')) {
    throw fail('HEIC/HEIF пока не поддерживается. Сохраните снимок как PNG, JPEG или WebP.', 'ATTACHMENT_HEIC');
  }
  throw fail('Поддерживаются только PNG, JPEG и WebP (проверены реальные байты файла).', 'ATTACHMENT_TYPE');
}

function decodeBase64(value) {
  let text = String(value || '').trim();
  if (!text) throw fail('Файл не передан', 'ATTACHMENT_EMPTY');
  if (/^data:/i.test(text)) {
    const comma = text.indexOf(',');
    if (comma < 0 || !/;base64/i.test(text.slice(0, comma))) throw fail('Ожидается base64 data URL', 'ATTACHMENT_BASE64');
    text = text.slice(comma + 1);
  }
  text = text.replace(/\s+/g, '');
  if (!text || !/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 !== 0) {
    throw fail('Некорректный base64 файла', 'ATTACHMENT_BASE64');
  }
  const buffer = Buffer.from(text, 'base64');
  if (!buffer.length) throw fail('Пустой файл', 'ATTACHMENT_EMPTY');
  if (buffer.length > MAX_ATTACHMENT_BYTES) throw fail(`Файл больше ${MAX_ATTACHMENT_BYTES / 1024 / 1024} МиБ`, 'ATTACHMENT_TOO_LARGE');
  return buffer;
}

function normalizeManifest(input) {
  if (!Array.isArray(input)) return [];
  return input
    .filter((item) => item && SAFE_ID.test(String(item.id || '')))
    .map((item, index) => {
      const mime = String(item.mime || '').toLowerCase();
      const ext = EXT_BY_MIME[mime];
      if (!ext) return null;
      const size = Number(item.size);
      if (!Number.isFinite(size) || size < 1 || size > MAX_ATTACHMENT_BYTES) return null;
      return {
        id: String(item.id),
        name: cleanFileName(item.name, ext),
        mime,
        size,
        sha256: String(item.sha256 || ''),
        comment: cleanComment(item.comment),
        order: Number.isFinite(Number(item.order)) && Number(item.order) > 0 ? Number(item.order) : index + 1,
        created_at: String(item.created_at || ''),
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.order - b.order || a.created_at.localeCompare(b.created_at));
}

export function taskAttachments(task) {
  return normalizeManifest(task?.attachments);
}

export function attachmentApiUrl(projectId, taskId, attachmentId) {
  return `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/attachments/${encodeURIComponent(attachmentId)}`;
}

export function attachmentPublic(attachment) {
  if (!attachment) return null;
  return {
    id: attachment.id,
    name: attachment.name,
    mime: attachment.mime,
    size: attachment.size,
    sha256: attachment.sha256,
    comment: attachment.comment,
    order: attachment.order,
    created_at: attachment.created_at,
  };
}

async function ensureAttachmentRoot() {
  ensureDir(ATTACHMENT_ROOT);
  const root = path.resolve(ATTACHMENT_ROOT);
  const st = await fsp.lstat(root);
  if (!st.isDirectory() || st.isSymbolicLink()) throw fail('Небезопасный каталог вложений', 'ATTACHMENT_PATH');
  return root;
}

async function taskDirectory(projectId, taskId) {
  const project = safeSegment(projectId, 'project id');
  const task = safeSegment(taskId, 'task id');
  const root = await ensureAttachmentRoot();
  const dir = path.join(root, project, task);
  assertInside(root, dir);
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  const st = await fsp.lstat(dir);
  if (!st.isDirectory() || st.isSymbolicLink()) throw fail('Небезопасный каталог задачи', 'ATTACHMENT_PATH');
  return dir;
}

function attachmentPath(dir, attachment) {
  const ext = EXT_BY_MIME[attachment.mime];
  if (!ext) throw fail('Неподдерживаемый тип вложения', 'ATTACHMENT_TYPE');
  const file = path.join(dir, `${safeSegment(attachment.id, 'attachment id')}${ext}`);
  assertInside(path.dirname(dir), file);
  return file;
}

async function assertRegularFile(file) {
  const st = await fsp.lstat(file).catch(() => null);
  if (!st || !st.isFile() || st.isSymbolicLink()) throw fail('Вложение не найдено или небезопасно', 'ATTACHMENT_NOT_FOUND');
  return st;
}

export async function addTaskAttachment({ projectId, taskId, task, fileName, mimeType, dataBase64, comment = '' }) {
  const current = taskAttachments(task);
  if (current.length >= MAX_ATTACHMENTS) {
    throw fail(`Можно прикрепить не больше ${MAX_ATTACHMENTS} снимков к одной задаче`, 'ATTACHMENT_LIMIT');
  }
  const buffer = decodeBase64(dataBase64);
  const detected = detectImage(buffer);
  const declared = String(mimeType || '').trim().toLowerCase();
  if (declared && declared !== 'image/jpg' && declared !== detected.mime) {
    throw fail(`Тип файла не совпадает с реальным содержимым (${declared} → ${detected.mime})`, 'ATTACHMENT_MIME');
  }
  if (String(fileName || '').toLowerCase().match(/\.(heic|heif|avif)$/)) {
    throw fail('HEIC/HEIF/AVIF пока не поддерживается. Сохраните снимок как PNG, JPEG или WebP.', 'ATTACHMENT_TYPE');
  }
  const dir = await taskDirectory(projectId, taskId);
  const id = `att_${crypto.randomUUID().replace(/-/g, '')}`;
  const attachment = {
    id,
    name: cleanFileName(fileName, detected.ext),
    mime: detected.mime,
    size: buffer.length,
    sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
    comment: cleanComment(comment),
    order: current.reduce((max, item) => Math.max(max, item.order || 0), 0) + 1,
    created_at: nowIso(),
  };
  const file = attachmentPath(dir, attachment);
  let handle;
  try {
    handle = await fsp.open(file, 'wx', 0o600);
    await handle.writeFile(buffer);
    await handle.sync();
  } catch (err) {
    if (handle) await handle.close().catch(() => {});
    handle = null;
    await fsp.rm(file, { force: true }).catch(() => {});
    throw err;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
  try {
    const st = await assertRegularFile(file);
    if (st.size !== buffer.length) throw fail('Файл записан не полностью', 'ATTACHMENT_WRITE');
  } catch (err) {
    await fsp.rm(file, { force: true }).catch(() => {});
    throw err;
  }
  return { attachment: attachmentPublic(attachment), attachments: current.concat(attachment) };
}

export async function updateTaskAttachmentComment({ task, attachmentId, comment }) {
  const current = taskAttachments(task);
  const idx = current.findIndex((item) => item.id === attachmentId);
  if (idx < 0) throw fail('Вложение не найдено', 'ATTACHMENT_NOT_FOUND');
  const next = current.slice();
  next[idx] = { ...next[idx], comment: cleanComment(comment) };
  return { attachment: attachmentPublic(next[idx]), attachments: next };
}

export async function removeTaskAttachment({ projectId, taskId, task, attachmentId }) {
  const current = taskAttachments(task);
  const idx = current.findIndex((item) => item.id === attachmentId);
  if (idx < 0) throw fail('Вложение не найдено', 'ATTACHMENT_NOT_FOUND');
  const dir = await taskDirectory(projectId, taskId);
  const file = attachmentPath(dir, current[idx]);
  await assertRegularFile(file);
  await fsp.unlink(file);
  return { attachments: current.filter((_, i) => i !== idx), removed: attachmentPublic(current[idx]) };
}

export async function readTaskAttachment({ projectId, taskId, task, attachmentId }) {
  const current = taskAttachments(task);
  const attachment = current.find((item) => item.id === attachmentId);
  if (!attachment) throw fail('Вложение не найдено', 'ATTACHMENT_NOT_FOUND');
  const dir = await taskDirectory(projectId, taskId);
  const file = attachmentPath(dir, attachment);
  const st = await assertRegularFile(file);
  return { attachment, file, size: st.size };
}

export async function resolveVisionAttachments({ projectId, taskId, task, limit = MAX_ATTACHMENTS }) {
  const result = [];
  for (const attachment of taskAttachments(task).slice(0, limit)) {
    try {
      const { file } = await readTaskAttachment({ projectId, taskId, task, attachmentId: attachment.id });
      result.push({ ...attachment, path: file });
    } catch {
      // A missing attachment must be shown to the operator, not silently treated as vision input.
      result.push({ ...attachment, path: '', missing: true });
    }
  }
  return result;
}

export function attachmentExtForMime(mime) {
  return EXT_BY_MIME[String(mime || '').toLowerCase()] || '';
}

export function attachmentMimeForExt(ext) {
  return MIME_BY_EXT[String(ext || '').toLowerCase()] || '';
}

export async function exportTaskAttachments({ projectId, taskId, task }) {
  const out = [];
  for (const attachment of taskAttachments(task)) {
    const item = { ...attachment };
    try {
      const { file } = await readTaskAttachment({ projectId, taskId, task, attachmentId: attachment.id });
      const data = await fsp.readFile(file);
      item.data_base64 = data.toString('base64');
    } catch (err) {
      item.missing = true;
      item.error = err.message;
    }
    out.push(item);
  }
  return out;
}

export function exportTaskAttachmentsSync({ projectId, taskId, task }) {
  const out = [];
  try {
    const root = path.resolve(ATTACHMENT_ROOT);
    const dir = path.join(root, safeSegment(projectId, 'project id'), safeSegment(taskId, 'task id'));
    assertInside(root, dir);
    for (const attachment of taskAttachments(task)) {
      const item = { ...attachment };
      try {
        const file = attachmentPath(dir, attachment);
        const st = fs.lstatSync(file);
        if (!st.isFile() || st.isSymbolicLink()) throw new Error('Вложение небезопасно');
        item.data_base64 = fs.readFileSync(file).toString('base64');
      } catch (err) {
        item.missing = true;
        item.error = err.message;
      }
      out.push(item);
    }
  } catch (err) {
    for (const attachment of taskAttachments(task)) {
      out.push({ ...attachment, missing: true, error: err.message });
    }
  }
  return out;
}

export function validateAttachmentManifest(input) {
  return normalizeManifest(input);
}
