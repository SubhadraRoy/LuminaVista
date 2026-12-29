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

const VALID_SURFACES = new Set(['dark', 'paper', 'dot', 'grid']);

function sanitizePoint(pt) {
  if (!pt || typeof pt !== 'object') return null;
  const x = Number(pt.x);
  const y = Number(pt.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const p = Number(pt.p);
  return {
    x: Math.round(x * 10) / 10,
    y: Math.round(y * 10) / 10,
    ...(Number.isFinite(p) ? { p: Math.max(0.2, Math.min(2, Math.round(p * 100) / 100)) } : {})
  };
}

function sanitizeStroke(stroke) {
  if (!stroke || typeof stroke !== 'object') return null;
  const tool = ['pen', 'highlighter', 'eraser', 'line', 'rect', 'ellipse', 'arrow', 'text'].includes(stroke.tool)
    ? stroke.tool
    : 'pen';
  const color = typeof stroke.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(stroke.color)
    ? stroke.color
    : '#f5f5f7';
  const size = Math.max(1, Math.min(40, Number(stroke.size) || 3));

  if (tool === 'text') {
    const pt = sanitizePoint(stroke.start);
    const text = typeof stroke.text === 'string' ? stroke.text.slice(0, 240) : '';
    if (!pt || !text) return null;
    return { tool, color, size, start: pt, text };
  }

  if (['line', 'rect', 'ellipse', 'arrow'].includes(tool)) {
    const start = sanitizePoint(stroke.start);
    const end = sanitizePoint(stroke.end);
    if (!start || !end) return null;
    return { tool, color, size, start, end };
  }

  if (!Array.isArray(stroke.points)) return null;
  const points = stroke.points.slice(0, 1500).map(sanitizePoint).filter(Boolean);
  if (points.length === 0) return null;
  return { tool, color, size, points };
}

export async function GET(request) {
  try {
    const auth = await requireAuthenticatedRead(request);
    if (auth.error) return auth.error;

    const url = new URL(request.url);
    const singleId = url.searchParams.get('id');
    if (singleId) {
      if (!isValidItemId(singleId, 'brd')) {
        return jsonResponse({ error: 'Invalid board ID.' }, 400);
      }
      const board = await getCollectionItem(auth.session.userId, 'boards', singleId);
      if (!board) return jsonResponse({ error: 'Board not found.' }, 404);
      return jsonResponse({ board }, 200);
    }

    const boards = await listCollection(auth.session.userId, 'boards');
    boards.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const summaries = boards.map((b) => ({
      id: b.id,
      title: b.title,
      surface: b.surface,
      strokeCount: Array.isArray(b.strokes) ? b.strokes.length : 0,
      createdAt: b.createdAt,
      updatedAt: b.updatedAt
    }));
    return jsonResponse({ boards: summaries }, 200);
  } catch (err) {
    console.error('Boards GET error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse({ error: 'Unable to load drawing boards.' }, 500);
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
    const id = body.id ? String(body.id) : generateItemId('brd');
    if (!isValidItemId(id, 'brd')) {
      return jsonResponse({ error: 'Invalid board ID.' }, 400);
    }

    const existing = await getCollectionItem(auth.session.userId, 'boards', id);
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 100) : 'Untitled board';
    const surface = VALID_SURFACES.has(body.surface) ? body.surface : 'dot';
    const strokes = Array.isArray(body.strokes)
      ? body.strokes.slice(0, 400).map(sanitizeStroke).filter(Boolean)
      : (existing?.strokes || []);

    const board = {
      id,
      title: title || 'Untitled board',
      surface,
      width: 1400,
      height: 820,
      strokes,
      createdAt: existing?.createdAt || now,
      updatedAt: now
    };

    const result = await putCollectionItem(auth.session.userId, 'boards', id, board, WS_LIMITS.boards);
    if (!result.ok) {
      return jsonResponse({ error: result.error }, result.status);
    }

    return jsonResponse(
      {
        board: {
          id: board.id,
          title: board.title,
          surface: board.surface,
          strokeCount: board.strokes.length,
          createdAt: board.createdAt,
          updatedAt: board.updatedAt
        }
      },
      existing ? 200 : 201
    );
  } catch (err) {
    console.error('Boards POST error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse({ error: 'Unable to save drawing board.' }, 500);
  }
}

export async function DELETE(request) {
  try {
    const auth = await requireAuthenticatedMutation(request);
    if (auth.error) return auth.error;

    const idRes = await readDeleteId(request, 'brd');
    if (idRes.error) return idRes.error;

    const removed = await deleteCollectionItem(auth.session.userId, 'boards', idRes.id);
    if (!removed) return jsonResponse({ error: 'Board not found.' }, 404);
    return jsonResponse({ deleted: true, id: idRes.id }, 200);
  } catch (err) {
    console.error('Boards DELETE error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse({ error: 'Unable to delete board.' }, 500);
  }
}
