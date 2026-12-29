import { isSameOriginRequest, jsonResponse } from '../_lib/security.mjs';
import { appendAuditEvent, getSessionFromRequest, revokeOtherSessions, verifyCsrfHeader } from '../_lib/sessions.mjs';

export async function POST(request) {
  try {
    if (!isSameOriginRequest(request)) {
      return jsonResponse({ error: 'Cross-origin request denied.' }, 403);
    }

    const current = await getSessionFromRequest(request);
    if (!current) {
      return jsonResponse({ error: 'Authentication required.' }, 401);
    }
    if (!verifyCsrfHeader(request, current.session)) {
      return jsonResponse({ error: 'Invalid CSRF token.' }, 403);
    }

    const revokedCount = await revokeOtherSessions(current.session.userId, current.session.sid);
    await appendAuditEvent(current.session.userId, {
      type: 'sessions_revoked_others',
      sid: current.session.sid,
      maskedIp: current.session.ip,
      device: `${revokedCount} session(s) revoked`
    });

    return jsonResponse({ revokedCount }, 200);
  } catch (err) {
    console.error('Revoke other sessions error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse({ error: 'Unable to revoke other sessions.' }, 500);
  }
}
