import { jsonResponse } from './_lib/security.mjs';
import * as notes from './_lib/workspace-handlers/notes.mjs';
import * as boards from './_lib/workspace-handlers/boards.mjs';
import * as tasks from './_lib/workspace-handlers/tasks.mjs';
import * as links from './_lib/workspace-handlers/links.mjs';
import * as files from './_lib/workspace-handlers/files.mjs';

const HANDLERS = { notes, boards, tasks, links, files };

function resolveHandler(request) {
  const url = new URL(request.url);
  const fromQuery = url.searchParams.get('resource')?.trim()?.toLowerCase();
  if (fromQuery && Object.hasOwn(HANDLERS, fromQuery)) {
    return HANDLERS[fromQuery];
  }
  const match = url.pathname.match(/^\/api\/workspace\/([a-z]+)\/?$/i);
  const fromPath = match?.[1]?.toLowerCase();
  if (fromPath && Object.hasOwn(HANDLERS, fromPath)) {
    return HANDLERS[fromPath];
  }
  return null;
}

export async function GET(request) {
  const handler = resolveHandler(request);
  if (!handler?.GET) return jsonResponse({ error: 'Workspace resource not found.' }, 404);
  return handler.GET(request);
}

export async function POST(request) {
  const handler = resolveHandler(request);
  if (!handler?.POST) return jsonResponse({ error: 'Workspace resource not found.' }, 404);
  return handler.POST(request);
}

export async function DELETE(request) {
  const handler = resolveHandler(request);
  if (!handler?.DELETE) return jsonResponse({ error: 'Workspace resource not found.' }, 404);
  return handler.DELETE(request);
}
