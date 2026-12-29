import { clearSessionCookie, isSameOriginRequest, jsonResponse } from '../_lib/security.mjs';
import { appendAuditEvent, getSessionFromRequest, revokeSessionBySid, verifyCsrfHeader } from '../_lib/sessions.mjs';

const SID_PATTERN = /^ses_[0-9a-f]{16}$/;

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

    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: 'Invalid JSON payload.' }, 400);
    }

    const sid = typeof body?.sid === 'string' ? body.sid.trim() : '';
    if (!SID_PATTERN.test(sid)) {
      return jsonResponse({ error: 'Invalid session ID.' }, 400);
    }

    const revoked = await revokeSessionBySid(current.session.userId, sid);
    if (!revoked) {
      return jsonResponse({ error: 'Session not found.' }, 404);
    }

    await appendAuditEvent(current.session.userId, {
      type: 'session_revoked',
      sid,
      maskedIp: current.session.ip,
      device: current.session.device
    });

    const signedOut = sid === current.session.sid;
    const headers = signedOut ? { 'Set-Cookie': clearSessionCookie() } : {};
    return jsonResponse({ revoked: true, sid, signedOut }, 200, headers);
  } catch (err) {
    console.error('Revoke session error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse({ error: 'Unable to revoke session.' }, 500);
  }
}
