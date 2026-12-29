import { clearSessionCookie, isSameOriginRequest, jsonResponse } from './_lib/security.mjs';
import { appendAuditEvent, getSessionFromRequest, revokeSessionByTokenHash, verifyCsrfHeader } from './_lib/sessions.mjs';

export async function POST(request) {
  try {
    if (!isSameOriginRequest(request)) {
      return jsonResponse({ error: 'Cross-origin request denied.' }, 403);
    }

    const current = await getSessionFromRequest(request);
    if (current) {
      if (!verifyCsrfHeader(request, current.session)) {
        return jsonResponse({ error: 'Invalid CSRF token.' }, 403);
      }
      await revokeSessionByTokenHash(current.tokenHash, current.session);
      await appendAuditEvent(current.session.userId, {
        type: 'logout',
        sid: current.session.sid,
        maskedIp: current.session.ip,
        device: current.session.device
      });
    }

    return jsonResponse(
      { authenticated: false },
      200,
      { 'Set-Cookie': clearSessionCookie() }
    );
  } catch (err) {
    console.error('Logout error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse({ error: 'Failed to sign out.' }, 500);
  }
}
