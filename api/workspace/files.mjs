import { jsonResponse } from '../_lib/security.mjs';
import { deleteS3Object, getS3Config, presignS3Url, sanitizeFilename } from '../_lib/s3.mjs';
import {
  WS_LIMITS,
  deleteCollectionItem,
  generateItemId,
  getCollectionItem,
  isValidItemId,
  listCollection,
  parseJsonBody,
  putCollectionItem,
  readDeleteId,
  requireAuthenticatedMutation,
  requireAuthenticatedRead
} from '../_lib/workspace.mjs';

export async function GET(request) {
  try {
    const auth = await requireAuthenticatedRead(request);
    if (auth.error) return auth.error;

    const cfg = getS3Config();
    if (!cfg) {
      return jsonResponse({
        mode: 'local',
        configured: false,
        quotaBytes: null,
        usedBytes: 0,
        files: [],
        requiredEnvVars: [
          'STORAGE_S3_ENDPOINT',
          'STORAGE_S3_BUCKET',
          'STORAGE_S3_ACCESS_KEY_ID',
          'STORAGE_S3_SECRET_ACCESS_KEY'
        ]
      }, 200);
    }

    const url = new URL(request.url);
    const downloadId = url.searchParams.get('download');
    if (downloadId) {
      if (!isValidItemId(downloadId, 'fil')) {
        return jsonResponse({ error: 'Invalid file ID.' }, 400);
      }
      const record = await getCollectionItem(auth.session.userId, 'files', downloadId);
      if (!record) return jsonResponse({ error: 'File not found.' }, 404);
      const inline = url.searchParams.get('inline') === '1';
      const disp = inline ? 'inline' : `attachment; filename="${sanitizeFilename(record.name).replace(/"/g, '')}"`;
      const downloadUrl = presignS3Url(cfg, {
        method: 'GET',
        key: record.key,
        expiresSeconds: 600,
        queryParams: { 'response-content-disposition': disp }
      });
      return jsonResponse({ url: downloadUrl, file: record }, 200);
    }

    const files = await listCollection(auth.session.userId, 'files');
    files.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const usedBytes = files.reduce((sum, f) => sum + Math.max(0, Number(f.size) || 0), 0);

    return jsonResponse({
      mode: 's3',
      configured: true,
      quotaBytes: cfg.quotaBytes,
      usedBytes,
      files
    }, 200);
  } catch (err) {
    console.error('Files GET error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse({ error: 'Unable to load file vault.' }, 500);
  }
}

export async function POST(request) {
  try {
    const auth = await requireAuthenticatedMutation(request);
    if (auth.error) return auth.error;

    const cfg = getS3Config();
    if (!cfg) {
      return jsonResponse({
        mode: 'local',
        error: 'Cloud bucket is not configured. Use Local Device Vault or add S3-compatible env vars.'
      }, 503);
    }

    const parsed = await parseJsonBody(request);
    if (parsed.error) return parsed.error;
    const body = parsed.data || {};
    const action = String(body.action || 'presign');

    if (action === 'confirm') {
      const id = String(body.id || '');
      if (!isValidItemId(id, 'fil')) {
        return jsonResponse({ error: 'Invalid file ID.' }, 400);
      }
      const existing = await getCollectionItem(auth.session.userId, 'files', id);
      if (!existing) return jsonResponse({ error: 'Upload record not found.' }, 404);
      existing.status = 'ready';
      existing.confirmedAt = Date.now();
      const saveRes = await putCollectionItem(auth.session.userId, 'files', id, existing, WS_LIMITS.files);
      if (!saveRes.ok) return jsonResponse({ error: saveRes.error }, saveRes.status);
      return jsonResponse({ file: existing }, 200);
    }

    const name = sanitizeFilename(body.name);
    const folder = typeof body.folder === 'string' ? body.folder.trim().slice(0, 40) : 'General';
    const mime = typeof body.mime === 'string' ? body.mime.trim().slice(0, 120) : 'application/octet-stream';
    const size = Math.floor(Number(body.size));

    if (!Number.isFinite(size) || size <= 0) {
      return jsonResponse({ error: 'File size must be greater than zero.' }, 400);
    }
    const maxSingleBytes = 5 * 1024 * 1024 * 1024; // 5 GB S3 single PUT limit
    if (size > maxSingleBytes) {
      return jsonResponse({ error: 'Maximum single file size is 5 GB.' }, 413);
    }

    const existingFiles = await listCollection(auth.session.userId, 'files');
    const usedBytes = existingFiles.reduce((sum, f) => sum + Math.max(0, Number(f.size) || 0), 0);
    if (usedBytes + size > cfg.quotaBytes) {
      return jsonResponse({ error: 'Cloud storage quota exceeded.' }, 507);
    }

    const id = generateItemId('fil');
    const key = `lv/${auth.session.userId}/${id}-${name}`;
    const file = {
      id,
      name,
      folder: folder || 'General',
      mime,
      size,
      key,
      status: 'pending',
      createdAt: Date.now()
    };

    const saveRes = await putCollectionItem(auth.session.userId, 'files', id, file, WS_LIMITS.files);
    if (!saveRes.ok) return jsonResponse({ error: saveRes.error }, saveRes.status);

    const uploadUrl = presignS3Url(cfg, {
      method: 'PUT',
      key,
      expiresSeconds: 900
    });

    return jsonResponse({ uploadUrl, file }, 201);
  } catch (err) {
    console.error('Files POST error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse({ error: 'Unable to prepare cloud upload.' }, 500);
  }
}

export async function DELETE(request) {
  try {
    const auth = await requireAuthenticatedMutation(request);
    if (auth.error) return auth.error;

    const cfg = getS3Config();
    if (!cfg) {
      return jsonResponse({ mode: 'local', error: 'Cloud bucket is not configured.' }, 503);
    }

    const idRes = await readDeleteId(request, 'fil');
    if (idRes.error) return idRes.error;

    const record = await getCollectionItem(auth.session.userId, 'files', idRes.id);
    if (!record) return jsonResponse({ error: 'File not found.' }, 404);

    await deleteS3Object(cfg, record.key);
    await deleteCollectionItem(auth.session.userId, 'files', idRes.id);
    return jsonResponse({ deleted: true, id: idRes.id }, 200);
  } catch (err) {
    console.error('Files DELETE error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse({ error: 'Unable to delete file.' }, 500);
  }
}
