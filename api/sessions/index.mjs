import { jsonResponse } from '../_lib/security.mjs';
import { getAuditEvents, getSessionFromRequest, listUserSessions } from '../_lib/sessions.mjs';

export async function GET(request) {
  try {
    const current = await getSessionFromRequest(request);
    if (!current) {
      return jsonResponse({ error: 'Authentication required.' }, 401);
    }

    const [sessions, audit] = await Promise.all([
      listUserSessions(current.session.userId, current.session.sid),
      getAuditEvents(current.session.userId, 15)
    ]);

    return jsonResponse({ sessions, audit }, 200);
  } catch (err) {
    console.error('List sessions error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse({ error: 'Unable to load active sessions.' }, 500);
  }
}
