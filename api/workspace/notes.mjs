import { jsonResponse } from '../_lib/security.mjs';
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
    const notes = await listCollection(auth.session.userId, 'notes');
    notes.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || (b.updatedAt || 0) - (a.updatedAt || 0));
    return jsonResponse({ notes }, 200);
  } catch (err) {
    console.error('Notes GET error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse({ error: 'Unable to load notes.' }, 500);
  }
}

export async function POST(request) {
  try {
    const auth = await requireAuthenticatedMutation(request);
    if (auth.error) return auth.error;

    const parsed = await parseJsonBody(request);
    if (parsed.error) return parsed.error;
    const body = parsed.data || {};

    const now = Date.now();
    const id = body.id ? String(body.id) : generateItemId('note');
    if (!isValidItemId(id, 'note')) {
      return jsonResponse({ error: 'Invalid note ID.' }, 400);
    }

    const existing = await getCollectionItem(auth.session.userId, 'notes', id);
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 140) : 'Untitled note';
    const content = typeof body.body === 'string' ? body.body : '';
    const folder = typeof body.folder === 'string' ? body.folder.trim().slice(0, 40) : 'General';
    const tags = Array.isArray(body.tags)
      ? body.tags.map((t) => String(t).trim().slice(0, 24)).filter(Boolean).slice(0, 8)
      : [];

    const note = {
      id,
      title: title || 'Untitled note',
      body: content,
      folder: folder || 'General',
      tags,
      pinned: Boolean(body.pinned),
      createdAt: existing?.createdAt || now,
      updatedAt: now
    };

    const result = await putCollectionItem(auth.session.userId, 'notes', id, note, WS_LIMITS.notes);
    if (!result.ok) {
      return jsonResponse({ error: result.error }, result.status);
    }
    return jsonResponse({ note }, existing ? 200 : 201);
  } catch (err) {
    console.error('Notes POST error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse({ error: 'Unable to save note.' }, 500);
  }
}

export async function DELETE(request) {
  try {
    const auth = await requireAuthenticatedMutation(request);
    if (auth.error) return auth.error;

    const idRes = await readDeleteId(request, 'note');
    if (idRes.error) return idRes.error;

    const removed = await deleteCollectionItem(auth.session.userId, 'notes', idRes.id);
    if (!removed) {
      return jsonResponse({ error: 'Note not found.' }, 404);
    }
    return jsonResponse({ deleted: true, id: idRes.id }, 200);
  } catch (err) {
    console.error('Notes DELETE error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse({ error: 'Unable to delete note.' }, 500);
  }
}
