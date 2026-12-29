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

const VALID_STATUS = new Set(['todo', 'doing', 'done']);
const VALID_PRIORITY = new Set(['low', 'medium', 'high']);

export async function GET(request) {
  try {
    const auth = await requireAuthenticatedRead(request);
    if (auth.error) return auth.error;
    const tasks = await listCollection(auth.session.userId, 'tasks');
    const rank = { high: 0, medium: 1, low: 2 };
    tasks.sort((a, b) => {
      if (a.status === 'done' && b.status !== 'done') return 1;
      if (a.status !== 'done' && b.status === 'done') return -1;
      const pDiff = (rank[a.priority] ?? 1) - (rank[b.priority] ?? 1);
      if (pDiff !== 0) return pDiff;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
    return jsonResponse({ tasks }, 200);
  } catch (err) {
    console.error('Tasks GET error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse({ error: 'Unable to load tasks.' }, 500);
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
    const id = body.id ? String(body.id) : generateItemId('tsk');
    if (!isValidItemId(id, 'tsk')) {
      return jsonResponse({ error: 'Invalid task ID.' }, 400);
    }

    const existing = await getCollectionItem(auth.session.userId, 'tasks', id);
    const title = typeof body.title === 'string'
      ? body.title.trim().slice(0, 180)
      : (existing?.title || '');

    if (!title) {
      return jsonResponse({ error: 'Task title is required.' }, 400);
    }

    const status = VALID_STATUS.has(body.status) ? body.status : (existing?.status || 'todo');
    const priority = VALID_PRIORITY.has(body.priority) ? body.priority : (existing?.priority || 'medium');
    const dueDate = typeof body.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.dueDate)
      ? body.dueDate
      : (body.dueDate === '' ? '' : (existing?.dueDate || ''));
    const tag = typeof body.tag === 'string' ? body.tag.trim().slice(0, 32) : (existing?.tag || 'Personal');

    const task = {
      id,
      title,
      status,
      priority,
      dueDate,
      tag: tag || 'Personal',
      createdAt: existing?.createdAt || now,
      updatedAt: now
    };

    const result = await putCollectionItem(auth.session.userId, 'tasks', id, task, WS_LIMITS.tasks);
    if (!result.ok) {
      return jsonResponse({ error: result.error }, result.status);
    }
    return jsonResponse({ task }, existing ? 200 : 201);
  } catch (err) {
    console.error('Tasks POST error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse({ error: 'Unable to save task.' }, 500);
  }
}

export async function DELETE(request) {
  try {
    const auth = await requireAuthenticatedMutation(request);
    if (auth.error) return auth.error;

    const idRes = await readDeleteId(request, 'tsk');
    if (idRes.error) return idRes.error;

    const removed = await deleteCollectionItem(auth.session.userId, 'tasks', idRes.id);
    if (!removed) return jsonResponse({ error: 'Task not found.' }, 404);
    return jsonResponse({ deleted: true, id: idRes.id }, 200);
  } catch (err) {
    console.error('Tasks DELETE error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse({ error: 'Unable to delete task.' }, 500);
  }
}
