import {
  getPepper,
  hashPassword,
  isSameOriginRequest,
  isWeakPassword,
  jsonResponse,
  verifyPassword
} from './_lib/security.mjs';
import {
  appendAuditEvent,
  getSessionFromRequest,
  getUserByUsername,
  revokeOtherSessions,
  saveUser,
  verifyCsrfHeader
} from './_lib/sessions.mjs';

export async function POST(request) {
  try {
    const pepper = getPepper();
    if (!pepper) {
      return jsonResponse({ error: 'Authentication service is not configured.' }, 503);
    }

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

    const currentPassword = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : '';

    if (!currentPassword || !newPassword) {
      return jsonResponse({ error: 'Current and new passwords are required.' }, 400);
    }
    if (newPassword.length > 256 || isWeakPassword(newPassword)) {
      return jsonResponse(
        { error: 'Use at least 10 characters and avoid numbers-only passwords.' },
        400
      );
    }
    if (currentPassword === newPassword) {
      return jsonResponse({ error: 'New password must be different from your current password.' }, 400);
    }

    const user = await getUserByUsername(current.session.username);
    if (!user || user.disabled) {
      return jsonResponse({ error: 'Account unavailable.' }, 401);
    }

    const valid = await verifyPassword(currentPassword, user.passwordHash, pepper);
    if (!valid) {
      await appendAuditEvent(user.userId, {
        type: 'password_change_failed',
        sid: current.session.sid,
        maskedIp: current.session.ip,
        device: current.session.device
      });
      return jsonResponse({ error: 'Current password is incorrect.' }, 401);
    }

    const now = Date.now();
    user.passwordHash = await hashPassword(newPassword, pepper);
    user.passwordChangedAt = now;
    user.updatedAt = now;
    user.weakPassword = false;
    await saveUser(user);

    const revokedOthers = await revokeOtherSessions(user.userId, current.session.sid);
    await appendAuditEvent(user.userId, {
      type: 'password_changed',
      sid: current.session.sid,
      maskedIp: current.session.ip,
      device: current.session.device
    });

    return jsonResponse({ updated: true, revokedOthers, weakPassword: false }, 200);
  } catch (err) {
    console.error('Password change error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse({ error: 'Unable to update password.' }, 500);
  }
}
