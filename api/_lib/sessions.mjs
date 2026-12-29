import { redisPipeline } from './redis.mjs';
import {
  ABS_TTL_SECONDS,
  IDLE_TTL_SECONDS,
  SESSION_COOKIE_NAME,
  describeUserAgent,
  generateOpaqueToken,
  generateSessionId,
  hmacHex,
  maskIp,
  parseCookie,
  safeEqualStr,
  sha256Hex
} from './security.mjs';

const MAX_SESSIONS_PER_USER = 20;
const AUDIT_LOG_MAX = 50;
const RL_WINDOW_SECONDS = 15 * 60; // 15 minutes
const RL_IP_LIMIT = 20;
const RL_USER_IP_LIMIT = 5;
const TOUCH_INTERVAL_MS = 60 * 1000;

const keyUser = (username) => `lv:user:${username}`;
const keySess = (tokenHash) => `lv:sess:${tokenHash}`;
const keySid = (sid) => `lv:sid:${sid}`;
const keyUserSessions = (userId) => `lv:usess:${userId}`;
const keyAudit = (userId) => `lv:audit:${userId}`;
const keyRlIp = (ipHash) => `lv:rl:ip:${ipHash}`;
const keyRlUserIp = (username, ipHash) => `lv:rl:ui:${username}:${ipHash}`;

function safeParseJson(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export async function getUserByUsername(username) {
  const [raw] = await redisPipeline([['GET', keyUser(username)]]);
  return safeParseJson(raw);
}

export async function saveUser(userRecord) {
  await redisPipeline([['SET', keyUser(userRecord.username), JSON.stringify(userRecord)]]);
}

export async function checkLoginRateLimit(username, ip, pepper) {
  const ipHash = hmacHex(pepper, ip).slice(0, 24);
  const commands = [['GET', keyRlIp(ipHash)], ['TTL', keyRlIp(ipHash)]];
  if (username) {
    commands.push(['GET', keyRlUserIp(username, ipHash)], ['TTL', keyRlUserIp(username, ipHash)]);
  }
  const res = await redisPipeline(commands);
  const ipCount = Number(res[0] || 0);
  const ipTtl = Math.max(1, Number(res[1] || RL_WINDOW_SECONDS));
  if (ipCount >= RL_IP_LIMIT) {
    return { allowed: false, retryAfter: ipTtl, scope: 'ip', ipHash };
  }
  if (username) {
    const uiCount = Number(res[2] || 0);
    const uiTtl = Math.max(1, Number(res[3] || RL_WINDOW_SECONDS));
    if (uiCount >= RL_USER_IP_LIMIT) {
      return { allowed: false, retryAfter: uiTtl, scope: 'account', ipHash };
    }
  }
  return { allowed: true, retryAfter: 0, ipHash };
}

export async function recordLoginFailure(username, ipHash) {
  const cmds = [
    ['INCR', keyRlIp(ipHash)],
    ['EXPIRE', keyRlIp(ipHash), RL_WINDOW_SECONDS, 'NX']
  ];
  if (username) {
    cmds.push(
      ['INCR', keyRlUserIp(username, ipHash)],
      ['EXPIRE', keyRlUserIp(username, ipHash), RL_WINDOW_SECONDS, 'NX']
    );
  }
  await redisPipeline(cmds);
}

export async function clearLoginFailures(username, ipHash) {
  if (!username) return;
  await redisPipeline([['DEL', keyRlUserIp(username, ipHash)]]);
}

export async function appendAuditEvent(userId, event) {
  if (!userId) return;
  const entry = {
    ts: Date.now(),
    type: event.type,
    sid: event.sid || null,
    ip: event.maskedIp || 'unknown',
    device: event.device || 'Unknown client'
  };
  await redisPipeline([
    ['LPUSH', keyAudit(userId), JSON.stringify(entry)],
    ['LTRIM', keyAudit(userId), 0, AUDIT_LOG_MAX - 1]
  ]);
}

export async function getAuditEvents(userId, limit = 15) {
  const [rawList] = await redisPipeline([['LRANGE', keyAudit(userId), 0, Math.max(0, limit - 1)]]);
  if (!Array.isArray(rawList)) return [];
  return rawList.map(safeParseJson).filter(Boolean);
}

export async function createSession({ user, ip, userAgent }) {
  const now = Date.now();
  const rawToken = generateOpaqueToken();
  const tokenHash = sha256Hex(rawToken);
  const sid = generateSessionId();
  const csrfToken = generateOpaqueToken();
  const tokenFp = sha256Hex(tokenHash).slice(0, 12);
  const maskedIp = maskIp(ip);
  const device = describeUserAgent(userAgent);

  const session = {
    sid,
    tokenFp,
    csrfToken,
    userId: user.userId,
    username: user.username,
    role: user.role || 'member',
    createdAt: now,
    lastSeenAt: now,
    idleExp: now + IDLE_TTL_SECONDS * 1000,
    absExp: now + ABS_TTL_SECONDS * 1000,
    ip: maskedIp,
    device,
    authMethod: 'scrypt-v1'
  };

  await redisPipeline([
    ['SET', keySess(tokenHash), JSON.stringify(session), 'EX', IDLE_TTL_SECONDS],
    ['SET', keySid(sid), tokenHash, 'EX', IDLE_TTL_SECONDS],
    ['SADD', keyUserSessions(user.userId), sid],
    ['EXPIRE', keyUserSessions(user.userId), ABS_TTL_SECONDS + 3600]
  ]);

  // Keep per-user concurrent sessions bounded (evict oldest active sessions beyond limit)
  await enforceSessionCap(user.userId);

  await appendAuditEvent(user.userId, {
    type: 'login_success',
    sid,
    maskedIp,
    device
  });

  return { rawToken, session };
}

async function enforceSessionCap(userId) {
  const [sids] = await redisPipeline([['SMEMBERS', keyUserSessions(userId)]]);
  if (!Array.isArray(sids) || sids.length <= MAX_SESSIONS_PER_USER) return;

  const hashRes = await redisPipeline(sids.map((id) => ['GET', keySid(id)]));
  const live = [];
  const staleSids = [];
  const sessCmds = [];
  const liveIdxToSid = [];

  hashRes.forEach((h, i) => {
    if (!h) staleSids.push(sids[i]);
    else {
      liveIdxToSid.push({ sid: sids[i], tokenHash: h });
      sessCmds.push(['GET', keySess(h)]);
    }
  });

  if (sessCmds.length > 0) {
    const sessRes = await redisPipeline(sessCmds);
    sessRes.forEach((raw, i) => {
      const parsed = safeParseJson(raw);
      if (!parsed) staleSids.push(liveIdxToSid[i].sid);
      else live.push({ ...liveIdxToSid[i], lastSeenAt: parsed.lastSeenAt || parsed.createdAt || 0 });
    });
  }

  const cleanup = [];
  for (const sid of staleSids) {
    cleanup.push(['SREM', keyUserSessions(userId), sid]);
  }

  if (live.length > MAX_SESSIONS_PER_USER) {
    live.sort((a, b) => a.lastSeenAt - b.lastSeenAt);
    const excess = live.slice(0, live.length - MAX_SESSIONS_PER_USER);
    for (const item of excess) {
      cleanup.push(['DEL', keySess(item.tokenHash)]);
      cleanup.push(['DEL', keySid(item.sid)]);
      cleanup.push(['SREM', keyUserSessions(userId), item.sid]);
    }
  }

  if (cleanup.length > 0) {
    await redisPipeline(cleanup);
  }
}

export async function getSessionFromRequest(request) {
  const rawToken = parseCookie(request.headers.get('cookie'), SESSION_COOKIE_NAME);
  if (!rawToken || rawToken.length < 32 || rawToken.length > 128) {
    return null;
  }

  const tokenHash = sha256Hex(rawToken);
  const [rawSession] = await redisPipeline([['GET', keySess(tokenHash)]]);
  const session = safeParseJson(rawSession);
  if (!session) return null;

  const now = Date.now();
  if (now >= session.absExp || now >= session.idleExp) {
    await redisPipeline([
      ['DEL', keySess(tokenHash)],
      ['DEL', keySid(session.sid)],
      ['SREM', keyUserSessions(session.userId), session.sid]
    ]);
    return null;
  }

  // Sliding idle refresh throttled to avoid unnecessary Redis writes
  if (now - (session.lastSeenAt || 0) >= TOUCH_INTERVAL_MS) {
    const remainingAbsSec = Math.max(1, Math.floor((session.absExp - now) / 1000));
    const nextTtlSec = Math.min(IDLE_TTL_SECONDS, remainingAbsSec);
    session.lastSeenAt = now;
    session.idleExp = now + nextTtlSec * 1000;
    await redisPipeline([
      ['SET', keySess(tokenHash), JSON.stringify(session), 'EX', nextTtlSec],
      ['EXPIRE', keySid(session.sid), nextTtlSec]
    ]);
  }

  return { tokenHash, session };
}

export function verifyCsrfHeader(request, session) {
  const headerToken = request.headers.get('x-csrf-token') || '';
  if (!headerToken || !session?.csrfToken) return false;
  return safeEqualStr(headerToken, session.csrfToken);
}

export async function revokeSessionByTokenHash(tokenHash, session) {
  const cmds = [['DEL', keySess(tokenHash)]];
  if (session?.sid) cmds.push(['DEL', keySid(session.sid)]);
  if (session?.userId && session?.sid) cmds.push(['SREM', keyUserSessions(session.userId), session.sid]);
  await redisPipeline(cmds);
}

export async function revokeSessionBySid(userId, targetSid) {
  const [isMember, tokenHash] = await redisPipeline([
    ['SISMEMBER', keyUserSessions(userId), targetSid],
    ['GET', keySid(targetSid)]
  ]);
  if (!isMember) return false;

  const cmds = [
    ['DEL', keySid(targetSid)],
    ['SREM', keyUserSessions(userId), targetSid]
  ];
  if (tokenHash) {
    cmds.push(['DEL', keySess(tokenHash)]);
  }
  await redisPipeline(cmds);
  return true;
}

export async function listUserSessions(userId, currentSid) {
  const [sids] = await redisPipeline([['SMEMBERS', keyUserSessions(userId)]]);
  if (!Array.isArray(sids) || sids.length === 0) return [];

  const hashRes = await redisPipeline(sids.map((id) => ['GET', keySid(id)]));
  const stale = [];
  const candidates = [];

  hashRes.forEach((tokenHash, i) => {
    if (!tokenHash) stale.push(sids[i]);
    else candidates.push({ sid: sids[i], tokenHash });
  });

  const active = [];
  if (candidates.length > 0) {
    const sessRes = await redisPipeline(candidates.map((c) => ['GET', keySess(c.tokenHash)]));
    const now = Date.now();
    sessRes.forEach((raw, i) => {
      const s = safeParseJson(raw);
      if (!s || now >= s.absExp || now >= s.idleExp || s.userId !== userId) {
        stale.push(candidates[i].sid);
      } else {
        active.push({
          sid: s.sid,
          tokenFp: s.tokenFp,
          device: s.device,
          ip: s.ip,
          authMethod: s.authMethod,
          createdAt: s.createdAt,
          lastSeenAt: s.lastSeenAt,
          idleExp: s.idleExp,
          absExp: s.absExp,
          isCurrent: s.sid === currentSid
        });
      }
    });
  }

  if (stale.length > 0) {
    await redisPipeline(stale.map((sid) => ['SREM', keyUserSessions(userId), sid]));
  }

  active.sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent) || b.lastSeenAt - a.lastSeenAt);
  return active;
}

export async function revokeOtherSessions(userId, keepSid) {
  const [sids] = await redisPipeline([['SMEMBERS', keyUserSessions(userId)]]);
  if (!Array.isArray(sids) || sids.length === 0) return 0;

  const others = sids.filter((id) => id !== keepSid);
  if (others.length === 0) return 0;

  const hashRes = await redisPipeline(others.map((id) => ['GET', keySid(id)]));
  const cmds = [];
  let revokedCount = 0;

  hashRes.forEach((tokenHash, i) => {
    const sid = others[i];
    cmds.push(['DEL', keySid(sid)]);
    cmds.push(['SREM', keyUserSessions(userId), sid]);
    if (tokenHash) {
      cmds.push(['DEL', keySess(tokenHash)]);
      revokedCount += 1;
    }
  });

  if (cmds.length > 0) {
    await redisPipeline(cmds);
  }
  return revokedCount;
}

export function publicSessionPayload(session, user = null) {
  return {
    sid: session.sid,
    tokenFp: session.tokenFp,
    csrfToken: session.csrfToken,
    username: session.username,
    role: session.role,
    device: session.device,
    ip: session.ip,
    authMethod: session.authMethod,
    createdAt: session.createdAt,
    lastSeenAt: session.lastSeenAt,
    idleExp: session.idleExp,
    absExp: session.absExp,
    weakPassword: Boolean(user?.weakPassword)
  };
}
