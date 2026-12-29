import { randomBytes } from 'node:crypto';
import { redisPipeline } from './redis.mjs';
import { isSameOriginRequest, jsonResponse } from './security.mjs';
import { getSessionFromRequest, verifyCsrfHeader } from './sessions.mjs';

export const WS_LIMITS = {
  notes: { maxCount: 150, maxBytes: 100 * 1024 },
  boards: { maxCount: 40, maxBytes: 300 * 1024 },
  tasks: { maxCount: 300, maxBytes: 8 * 1024 },
  links: { maxCount: 300, maxBytes: 8 * 1024 },
  files: { maxCount: 500, maxBytes: 8 * 1024 }
};

export function wsHashKey(userId, collection) {
  return `lv:ws:${userId}:${collection}`;
}

export function generateItemId(prefix) {
  return `${prefix}_${randomBytes(8).toString('hex')}`;
}

export function isValidItemId(id, prefix) {
  return typeof id === 'string' && new RegExp(`^${prefix}_[0-9a-f]{16}$`).test(id);
}

export function isSafeHttpUrl(raw) {
  if (typeof raw !== 'string') return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export async function requireAuthenticatedRead(request) {
  const current = await getSessionFromRequest(request);
  if (!current) {
    return { error: jsonResponse({ error: 'Authentication required.' }, 401) };
  }
  return { session: current.session };
}

export async function requireAuthenticatedMutation(request) {
  if (!isSameOriginRequest(request)) {
    return { error: jsonResponse({ error: 'Cross-origin request denied.' }, 403) };
  }
  const current = await getSessionFromRequest(request);
  if (!current) {
    return { error: jsonResponse({ error: 'Authentication required.' }, 401) };
  }
  if (!verifyCsrfHeader(request, current.session)) {
    return { error: jsonResponse({ error: 'Invalid CSRF token.' }, 403) };
  }
  return { session: current.session };
}

function parseHashValues(rawArr) {
  if (!Array.isArray(rawArr)) return [];
  const out = [];
  for (let i = 0; i < rawArr.length; i += 2) {
    const raw = rawArr[i + 1];
    if (typeof raw !== 'string') continue;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') out.push(parsed);
    } catch {
      // Skip malformed entries
    }
  }
  return out;
}

export async function listCollection(userId, collection) {
  const [raw] = await redisPipeline([['HGETALL', wsHashKey(userId, collection)]]);
  return parseHashValues(raw);
}

export async function getCollectionItem(userId, collection, id) {
  const [raw] = await redisPipeline([['HGET', wsHashKey(userId, collection), id]]);
  if (typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export async function putCollectionItem(userId, collection, id, record, { maxCount, maxBytes }) {
  const serialized = JSON.stringify(record);
  if (Buffer.byteLength(serialized, 'utf8') > maxBytes) {
    return { ok: false, status: 413, error: `Item exceeds maximum size (${Math.round(maxBytes / 1024)} KB).` };
  }

  const key = wsHashKey(userId, collection);
  const [exists, count] = await redisPipeline([
    ['HEXISTS', key, id],
    ['HLEN', key]
  ]);

  if (!exists && Number(count || 0) >= maxCount) {
    return { ok: false, status: 409, error: `Maximum limit reached (${maxCount} items). Delete an older item first.` };
  }

  await redisPipeline([['HSET', key, id, serialized]]);
  return { ok: true, item: record };
}

export async function deleteCollectionItem(userId, collection, id) {
  const [removed] = await redisPipeline([['HDEL', wsHashKey(userId, collection), id]]);
  return Number(removed || 0) > 0;
}

export async function parseJsonBody(request) {
  try {
    return { data: await request.json() };
  } catch {
    return { error: jsonResponse({ error: 'Invalid JSON payload.' }, 400) };
  }
}

export async function readDeleteId(request, prefix) {
  const url = new URL(request.url);
  let id = url.searchParams.get('id') || '';
  if (!id) {
    const body = await request.json().catch(() => null);
    id = typeof body?.id === 'string' ? body.id.trim() : '';
  }
  if (!isValidItemId(id, prefix)) {
    return { error: jsonResponse({ error: 'Invalid item ID.' }, 400) };
  }
  return { id };
}
