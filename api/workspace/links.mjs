import { jsonResponse } from '../_lib/security.mjs';
import {
  WS_LIMITS,
  deleteCollectionItem,
  generateItemId,
  isSafeHttpUrl,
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
    const links = await listCollection(auth.session.userId, 'links');
    links.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    return jsonResponse({ links }, 200);
  } catch (err) {
    console.error('Links GET error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse({ error: 'Unable to load bookmarks.' }, 500);
  }
}

export async function POST(request) {
  try {
    const auth = await requireAuthenticatedMutation(request);
    if (auth.error) return auth.error;

    const parsed = await parseJsonBody(request);
    if (parsed.error) return parsed.error;
    const body = parsed.data || {};

    const url = typeof body.url === 'string' ? body.url.trim().slice(0, 1000) : '';
    if (!isSafeHttpUrl(url)) {
      return jsonResponse({ error: 'Enter a valid http:// or https:// URL.' }, 400);
    }

    const id = body.id ? String(body.id) : generateItemId('lnk');
    if (!isValidItemId(id, 'lnk')) {
      return jsonResponse({ error: 'Invalid bookmark ID.' }, 400);
    }

    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 140) : '';
    const folder = typeof body.folder === 'string' ? body.folder.trim().slice(0, 40) : 'General';
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 280) : '';

    let fallbackTitle = url;
    try {
      fallbackTitle = new URL(url).hostname;
    } catch {
      fallbackTitle = url;
    }

    const link = {
      id,
      title: title || fallbackTitle,
      url,
      folder: folder || 'General',
      note,
      createdAt: Date.now()
    };

    const result = await putCollectionItem(auth.session.userId, 'links', id, link, WS_LIMITS.links);
    if (!result.ok) {
      return jsonResponse({ error: result.error }, result.status);
    }
    return jsonResponse({ link }, 201);
  } catch (err) {
    console.error('Links POST error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse({ error: 'Unable to save bookmark.' }, 500);
  }
}

export async function DELETE(request) {
  try {
    const auth = await requireAuthenticatedMutation(request);
    if (auth.error) return auth.error;

    const idRes = await readDeleteId(request, 'lnk');
    if (idRes.error) return idRes.error;

    const removed = await deleteCollectionItem(auth.session.userId, 'links', idRes.id);
    if (!removed) return jsonResponse({ error: 'Bookmark not found.' }, 404);
    return jsonResponse({ deleted: true, id: idRes.id }, 200);
  } catch (err) {
    console.error('Links DELETE error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse({ error: 'Unable to delete bookmark.' }, 500);
  }
}
