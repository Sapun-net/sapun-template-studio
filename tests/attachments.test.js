import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sapun-attachments-test-'));
process.env.STUDIO_DATA_DIR = tmp;
const attachments = await import('../src/attachments.js');

// A real 1x1 PNG; the server validates magic bytes, not the extension.
const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nWQAAAAASUVORK5CYII=';

function task() {
  return { id: 'tsk_attachment_test', attachments: [] };
}

test('attachments: uploads, comments, serves and removes a real image', async () => {
  const t = task();
  const added = await attachments.addTaskAttachment({
    projectId: 'prj_test', taskId: t.id, task: t,
    fileName: '../../Скриншот.png', mimeType: 'image/png', dataBase64: PNG_1X1,
    comment: '  замечание  ',
  });
  t.attachments = added.attachments;
  assert.equal(added.attachments.length, 1);
  assert.equal(added.attachment.name, 'Скриншот.png');
  assert.equal(added.attachment.comment, 'замечание');
  assert.match(added.attachment.sha256, /^[a-f0-9]{64}$/);

  const read = await attachments.readTaskAttachment({ projectId: 'prj_test', taskId: t.id, task: t, attachmentId: added.attachment.id });
  assert.equal(fs.readFileSync(read.file).toString('base64'), PNG_1X1);
  assert.equal(read.size, Buffer.from(PNG_1X1, 'base64').length);

  const commented = await attachments.updateTaskAttachmentComment({ task: t, attachmentId: added.attachment.id, comment: 'новый комментарий' });
  t.attachments = commented.attachments;
  assert.equal(commented.attachment.comment, 'новый комментарий');

  const exported = await attachments.exportTaskAttachments({ projectId: 'prj_test', taskId: t.id, task: t });
  assert.equal(exported[0].data_base64, PNG_1X1);

  const removed = await attachments.removeTaskAttachment({ projectId: 'prj_test', taskId: t.id, task: t, attachmentId: added.attachment.id });
  assert.equal(removed.attachments.length, 0);
  await assert.rejects(
    () => attachments.readTaskAttachment({ projectId: 'prj_test', taskId: t.id, task: t, attachmentId: added.attachment.id }),
    /не найдено/i,
  );
});

test('attachments: rejects non-images, mismatched MIME, HEIC and the 10-file limit', async () => {
  const t = task();
  await assert.rejects(
    () => attachments.addTaskAttachment({ projectId: 'prj_test', taskId: t.id, task: t, fileName: 'note.png', mimeType: 'image/png', dataBase64: Buffer.from('not an image').toString('base64') }),
    /PNG, JPEG и WebP|байты/i,
  );
  await assert.rejects(
    () => attachments.addTaskAttachment({ projectId: 'prj_test', taskId: t.id, task: t, fileName: 'shot.png', mimeType: 'image/jpeg', dataBase64: PNG_1X1 }),
    /не совпадает/i,
  );
  await assert.rejects(
    () => attachments.addTaskAttachment({ projectId: 'prj_test', taskId: t.id, task: t, fileName: 'shot.heic', mimeType: '', dataBase64: PNG_1X1 }),
    /HEIC|HEIF/i,
  );

  for (let i = 0; i < attachments.MAX_ATTACHMENTS; i += 1) {
    const added = await attachments.addTaskAttachment({
      projectId: 'prj_limit', taskId: t.id, task: t, fileName: `shot-${i}.png`, mimeType: 'image/png', dataBase64: PNG_1X1,
    });
    t.attachments = added.attachments;
  }
  await assert.rejects(
    () => attachments.addTaskAttachment({ projectId: 'prj_limit', taskId: t.id, task: t, fileName: 'too-many.png', mimeType: 'image/png', dataBase64: PNG_1X1 }),
    /не больше 10/,
  );
});

test('attachments: a missing file is reported as missing, not passed to vision', async () => {
  const t = task();
  const added = await attachments.addTaskAttachment({
    projectId: 'prj_missing', taskId: t.id, task: t, fileName: 'missing.png', mimeType: 'image/png', dataBase64: PNG_1X1,
  });
  t.attachments = added.attachments;
  const read = await attachments.readTaskAttachment({ projectId: 'prj_missing', taskId: t.id, task: t, attachmentId: added.attachment.id });
  fs.unlinkSync(read.file);

  const resolved = await attachments.resolveVisionAttachments({ projectId: 'prj_missing', taskId: t.id, task: t });
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].path, '');
  assert.equal(resolved[0].missing, true);
});
